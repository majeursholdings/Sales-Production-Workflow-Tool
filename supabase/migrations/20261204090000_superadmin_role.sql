-- ============================================================================
-- MD and GM become one role: superadmin
--
-- Access comes from the role. Which superadmin someone is (Managing Director
-- or General Manager) is kept as their job title, so screens and emails still
-- say MD or GM. The old md and gm role values are removed.
-- ============================================================================

-- Job title (display only) -------------------------------------------------
alter table public.profiles
	add column job_title text check (job_title in ('md', 'gm'));

comment on column public.profiles.job_title is
	'For superadmins: md (Managing Director) or gm (General Manager). Display only; access comes from user_roles.';

update public.profiles p
set job_title = r.role::text
from public.user_roles r
where r.user_id = p.id and r.role::text in ('md', 'gm');

-- Things tied to the old role type, recreated below -----------------------
drop policy if exists "Active users can read company settings" on public.company_settings;
drop policy if exists "Active authenticated users can read pricing rules" on public.pricing_rules;
drop policy if exists "MD or GM can delete maintenance" on public.machine_maintenance;

-- MD and GM had the same permissions: keep one set.
delete from public.role_permissions where role::text = 'gm';

-- The role type, with superadmin in place of md and gm ---------------------
alter type public.app_role rename to app_role_old;

create type public.app_role as enum (
	'superadmin',
	'accounting',
	'procurement',
	'production',
	'sales',
	'customer_care'
);

alter table public.user_roles
	alter column role type public.app_role
	using (case when role::text in ('md', 'gm') then 'superadmin' else role::text end)::public.app_role;

alter table public.role_permissions
	alter column role type public.app_role
	using (case when role::text in ('md', 'gm') then 'superadmin' else role::text end)::public.app_role;

drop function private.current_user_role();

create function private.current_user_role()
returns public.app_role
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
	v_uid uuid := (select auth.uid());
	v_active boolean;
	v_role public.app_role;
begin
	if v_uid is null then
		return null;
	end if;

	select p.is_active, r.role
	into v_active, v_role
	from public.profiles p
	left join public.user_roles r on r.user_id = p.id
	where p.id = v_uid;

	if coalesce(v_active, false) = false then
		return null;
	end if;

	return v_role;
end;
$$;

revoke all on function private.current_user_role() from public, anon;
grant execute on function private.current_user_role() to authenticated, service_role;

drop type public.app_role_old;

-- Role stored on the auth account (used only when no user_roles row exists)
update auth.users
set raw_app_meta_data = jsonb_set(raw_app_meta_data, '{role}', '"superadmin"')
where raw_app_meta_data ->> 'role' in ('md', 'gm');

-- Policies ----------------------------------------------------------------
create policy "Active users can read company settings"
	on public.company_settings
	for select
	to authenticated
	using ((select private.current_user_role()) is not null);

create policy "Active authenticated users can read pricing rules"
	on public.pricing_rules
	for select
	to authenticated
	using ((select private.current_user_role()) is not null);

create policy "Superadmins can delete maintenance"
	on public.machine_maintenance
	for delete
	to authenticated
	using ((select private.current_user_role()) = 'superadmin');

-- Functions that named md and gm ------------------------------------------
create or replace function private.email_is_owner(p_email text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
	select exists (
		select 1
		from auth.users u
		join public.user_roles r on r.user_id = u.id
		where lower(u.email) = lower(trim(p_email))
			and r.role = 'superadmin'
	);
$function$;

create or replace function private.guard_purchase_order_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
	if current_user <> 'authenticated' then
		return new;
	end if;

	if tg_op = 'INSERT' then
		if new.status <> 'draft' then
			raise exception 'Purchase orders start as drafts.' using errcode = '42501';
		end if;
		new.approved_by := null;
		return new;
	end if;

	if new.status is distinct from old.status then
		if old.status = 'approval' and new.status = 'sent' then
			if (select private.current_user_role()) <> 'superadmin' then
				raise exception 'Only a superadmin (MD or GM) can approve a purchase order.'
					using errcode = '42501';
			end if;
			new.approved_by := (select auth.uid());
			return new;
		end if;
		if new.status in ('approval', 'sent', 'part', 'received') then
			raise exception 'Purchase orders are sent and received through their own steps.'
				using errcode = '42501';
		end if;
	end if;

	if new.approved_by is distinct from old.approved_by then
		raise exception 'A purchase order''s approver can''t be changed.' using errcode = '42501';
	end if;
	return new;
end;
$function$;

create or replace function private.guard_last_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
	v_user uuid;
	v_losing boolean := false;
begin
	if coalesce(auth.role(), '') <> 'authenticated' then
		return coalesce(new, old);
	end if;

	if tg_table_name = 'user_roles' then
		v_user := old.user_id;
		v_losing := old.role = 'superadmin'
			and (tg_op = 'DELETE' or new.role <> 'superadmin' or new.user_id <> old.user_id);
	else
		v_user := old.id;
		v_losing := old.is_active and not new.is_active
			and exists (select 1 from public.user_roles where user_id = old.id and role = 'superadmin');
	end if;

	if v_losing then
		-- One change at a time; each then sees the other's committed result.
		perform pg_advisory_xact_lock(hashtext('active_owners'));
		if not exists (
			select 1
			from public.user_roles r
			join public.profiles p on p.id = r.user_id
			where r.role = 'superadmin'
				and p.is_active
				and r.user_id <> v_user
		) then
			raise exception 'At least one active superadmin (MD or GM) must remain.'
				using errcode = '22023';
		end if;
	end if;
	return coalesce(new, old);
end;
$function$;

create or replace function private.can_read_project_media(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
	select case (storage.foldername(p_name))[1]
		when 'avatars' then
			(select private.current_user_role()) is not null
		when 'furniture' then
			(select private.current_user_role()) is not null
		when 'parts' then
			-- Part photos also appear on furniture types (templates.view) and POs.
			(select private.authorize('materials.view'::public.app_permission))
			or (select private.authorize('templates.view'::public.app_permission))
			or (select private.authorize('purchase_orders.view'::public.app_permission))
		when 'machines' then
			(select private.current_user_role()) in ('superadmin', 'procurement', 'production')
		when 'job-cards' then
			(select private.current_user_role()) in ('superadmin', 'procurement', 'production')
		when 'cost-requests' then
			-- Reviewers (MD, GM, Procurement). Uploaders: see the policy below.
			(select private.authorize('materials.edit'::public.app_permission))
		else false
	end;
$function$;

-- Job titles are changed by superadmins only (users.manage) ----------------
create or replace function private.guard_profile_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
	-- Requests from signed-in people (PostgREST with a user JWT). The server's
	-- secret-key client runs as service_role and isn't restricted here.
	if coalesce(auth.role(), '') = 'authenticated' then
		if new.two_step_email is distinct from old.two_step_email then
			raise exception 'Two-step verification by email can only be changed from Security settings';
		end if;
		if not private.authorize('users.manage') then
			if new.is_active is distinct from old.is_active then
				raise exception 'Only MD or GM can change account active status';
			end if;
			if new.email is distinct from old.email then
				raise exception 'Email can only be changed through authentication settings';
			end if;
			if new.job_title is distinct from old.job_title then
				raise exception 'Only a superadmin can change job titles';
			end if;
		end if;
	end if;
	return new;
end;
$function$;

-- session_state also returns the job title ---------------------------------
create or replace function public.session_state(p_device_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
	v_uid uuid := auth.uid();
	v_sid uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
	v_active boolean;
	v_two_step_email boolean;
	v_full_name text;
	v_email text;
	v_phone text;
	v_avatar_url text;
	v_role public.app_role;
	v_job_title text;
	v_unread integer := 0;
	v_require_two_step boolean := false;
begin
	if v_uid is null or v_sid is null then
		return jsonb_build_object('live', false);
	end if;

	select p.is_active, p.two_step_email, p.full_name, p.email, p.phone, p.avatar_url, p.job_title, r.role
	into v_active, v_two_step_email, v_full_name, v_email, v_phone, v_avatar_url, v_job_title, v_role
	from public.profiles p
	left join public.user_roles r on r.user_id = p.id
	where p.id = v_uid;

	select count(*)::integer into v_unread
	from public.notifications n
	where n.user_id = v_uid and n.read_at is null;

	select coalesce(bool_or(c.require_two_step), false) into v_require_two_step
	from public.company_settings c;

	return jsonb_build_object(
		'live', exists (
			select 1 from auth.sessions s
			where s.id = v_sid
				and s.user_id = v_uid
				and (s.not_after is null or s.not_after > now())
		),
		'active', coalesce(v_active, false),
		'hasApp', exists (
			select 1 from auth.mfa_factors f
			where f.user_id = v_uid and f.factor_type = 'totp' and f.status = 'verified'
		),
		'twoStepEmail', coalesce(v_two_step_email, false),
		'requireTwoStep', v_require_two_step,
		'emailPassed', exists (
			select 1 from public.email_mfa_passes m where m.session_id = v_sid
		),
		'accountLocked', exists (
			select 1 from public.login_attempts a
			join auth.users u on lower(u.email) = a.email
			where u.id = v_uid and a.account_locked_at is not null
		),
		'needsPassword', exists (select 1 from public.pending_invites i where i.user_id = v_uid),
		'lockoutReview', exists (select 1 from public.lockout_reviews r where r.user_id = v_uid),
		'trustedDevice', p_device_token is not null and exists (
			select 1 from public.trusted_devices d
			where d.user_id = v_uid
				and d.token_hash = encode(extensions.digest(p_device_token, 'sha256'), 'hex')
				and d.expires_at > now()
		),
		'fullName', v_full_name,
		'email', v_email,
		'phone', v_phone,
		'avatarUrl', coalesce(v_avatar_url, ''),
		'role', v_role,
		'jobTitle', v_job_title,
		'unreadNotificationsCount', coalesce(v_unread, 0)
	);
end;
$function$;

-- Functions that declare the role type: recompile against the new one -----
alter function private.authorize(public.app_permission) set search_path = '';
alter function private.handle_new_user() set search_path = '';
alter function public.custom_access_token_hook(jsonb) set search_path = '';
