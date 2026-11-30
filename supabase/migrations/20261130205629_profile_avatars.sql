-- ============================================================================
-- User profile avatars:
--   1. Add public.profiles.avatar_url (served via /api/storage/avatars/<file>).
--   2. Extend private.can_read_project_media() and can_write_project_media()
--      so active signed-in users can view team avatars and upload/replace/delete
--      only their own avatar file (`avatars/<user_id>_<timestamp>.<ext>`).
--   3. Return avatarUrl inside public.session_state() so navigation & profile
--      pages read it with zero extra round-trips.
-- ============================================================================

alter table public.profiles
	add column if not exists avatar_url text not null default '';

comment on column public.profiles.avatar_url is
	'Authenticated storage proxy URL (/api/storage/avatars/...) for the user''s square profile photo.';

create or replace function private.can_read_project_media(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
	select case (storage.foldername(p_name))[1]
		when 'avatars' then
			(select private.current_user_role()) is not null
		when 'furniture' then
			(select private.current_user_role()) is not null
		when 'parts' then
			(select private.authorize('materials.view'))
			or (select private.authorize('templates.view'))
			or (select private.authorize('work_orders.view'))
			or (select private.authorize('purchase_orders.view'))
		when 'machines' then
			(select private.authorize('work_orders.view'))
			or (select private.authorize('materials.view'))
		when 'job-cards' then
			(select private.authorize('work_orders.view'))
		when 'cost-requests' then
			(select private.authorize('materials.view'))
			or (select private.authorize('quotes.create'))
			or (select private.authorize('quotes.view'))
		else false
	end;
$$;

create or replace function private.can_write_project_media(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
	select case (storage.foldername(p_name))[1]
		when 'avatars' then
			(select private.current_user_role()) is not null
			and split_part(split_part(p_name, '/', 2), '_', 1) = (select auth.uid())::text
		when 'furniture' then
			(select private.authorize('templates.edit'))
			and (select private.authorize('quotes.view_prices'))
		when 'parts' then
			(select private.authorize('materials.edit'))
		when 'machines' then
			(select private.authorize('work_orders.edit_status'))
			or (select private.authorize('materials.edit'))
		when 'job-cards' then
			(select private.authorize('work_orders.edit_status'))
		when 'cost-requests' then
			(select private.authorize('quotes.create'))
			or (select private.authorize('materials.edit'))
		else false
	end;
$$;

create or replace function public.session_state(p_device_token text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
	v_unread integer := 0;
begin
	if v_uid is null or v_sid is null then
		return jsonb_build_object('live', false);
	end if;

	select p.is_active, p.two_step_email, p.full_name, p.email, p.phone, p.avatar_url, r.role
	into v_active, v_two_step_email, v_full_name, v_email, v_phone, v_avatar_url, v_role
	from public.profiles p
	left join public.user_roles r on r.user_id = p.id
	where p.id = v_uid;

	select count(*)::integer into v_unread
	from public.notifications n
	where n.user_id = v_uid and n.read_at is null;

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
		'unreadNotificationsCount', coalesce(v_unread, 0)
	);
end;
$$;

revoke execute on function public.session_state(text) from public, anon;
grant execute on function public.session_state(text) to authenticated;
