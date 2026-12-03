-- ============================================================================
-- Auth security fixes
--   1. guard_profile_update actually runs. It is SECURITY DEFINER, so
--      current_user was always the function owner and never 'authenticated':
--      people could change their own two_step_email, is_active and email.
--      It now checks the request's JWT role instead.
--   2. MD and GM accounts are never hard-locked by wrong passwords. Anyone who
--      knew their emails could lock both, and only an MD or GM can unlock. From
--      the 5th wrong password they get a 15-minute pause per attempt instead,
--      and their sessions are left alone.
--   3. session_state returns requireTwoStep, so the company setting
--      "Require two-step verification" is enforced for people with no method.
--   4. Wrong two-step codes are counted per person: 5 within 15 minutes and
--      code checks pause until the window ends. Taken before the check, so
--      parallel requests can't get around it.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Profile guard
-- ----------------------------------------------------------------------------
create or replace function private.guard_profile_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
		end if;
	end if;
	return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2. No hard lock for MD and GM
-- ----------------------------------------------------------------------------
create or replace function private.email_is_owner(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
	select exists (
		select 1
		from auth.users u
		join public.user_roles r on r.user_id = u.id
		where lower(u.email) = lower(trim(p_email))
			and r.role in ('md', 'gm')
	);
$$;

revoke execute on function private.email_is_owner(text) from public, anon, authenticated;

create or replace function public.record_login_failure(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
	c_pause_at constant integer := 3;
	c_lock_at constant integer := 5;
	c_pause constant interval := interval '5 minutes';
	c_owner_pause constant interval := interval '15 minutes';
	c_streak_window constant interval := interval '24 hours';
	v_email text := lower(trim(p_email));
	v_owner boolean := private.email_is_owner(p_email);
	v_count integer;
	v_locked_until timestamptz;
begin
	-- Keep the table small: quiet streaks no longer matter (account locks stay).
	delete from public.login_attempts
	where updated_at < now() - c_streak_window and account_locked_at is null;

	insert into public.login_attempts as a (email, failed_count, updated_at)
	values (v_email, 1, now())
	on conflict (email) do update set
		failed_count = case
			when a.updated_at < now() - c_streak_window then 1
			else a.failed_count + 1
		end,
		updated_at = now()
	returning a.failed_count into v_count;

	if v_count >= c_lock_at and v_owner then
		-- Nobody could unlock an MD or GM if both were locked: pause instead.
		v_locked_until := now() + c_owner_pause;
		update public.login_attempts set locked_until = v_locked_until where email = v_email;
		return jsonb_build_object(
			'count', v_count, 'lockedUntil', v_locked_until, 'accountLocked', false, 'owner', true
		);
	end if;

	if v_count >= c_lock_at then
		update public.login_attempts
		set account_locked_at = now(), locked_until = null
		where email = v_email;

		-- Sign the account out everywhere: its sessions, trusted browsers and code passes.
		delete from auth.sessions s using auth.users u
		where s.user_id = u.id and lower(u.email) = v_email;
		delete from public.trusted_devices d using auth.users u
		where d.user_id = u.id and lower(u.email) = v_email;
		delete from public.email_mfa_passes m using auth.users u
		where m.user_id = u.id and lower(u.email) = v_email;

		return jsonb_build_object(
			'count', v_count, 'lockedUntil', null, 'accountLocked', true, 'owner', false
		);
	end if;

	if v_count = c_pause_at then
		v_locked_until := now() + c_pause;
		update public.login_attempts set locked_until = v_locked_until where email = v_email;
	end if;

	return jsonb_build_object(
		'count', v_count, 'lockedUntil', v_locked_until, 'accountLocked', false, 'owner', v_owner
	);
end;
$$;

revoke execute on function public.record_login_failure(text) from public, anon, authenticated;
grant execute on function public.record_login_failure(text) to service_role;

-- MD or GM accounts already hard-locked become a short pause instead.
update public.login_attempts a
set account_locked_at = null, locked_until = now() + interval '15 minutes'
where a.account_locked_at is not null and private.email_is_owner(a.email);

-- ----------------------------------------------------------------------------
-- 3. session_state: also returns requireTwoStep
-- ----------------------------------------------------------------------------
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
	v_require_two_step boolean := false;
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
		'unreadNotificationsCount', coalesce(v_unread, 0)
	);
end;
$$;

revoke execute on function public.session_state(text) from public, anon;
grant execute on function public.session_state(text) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Two-step code attempts, per person
-- ----------------------------------------------------------------------------
create table public.two_step_attempts (
	user_id uuid primary key references auth.users (id) on delete cascade,
	-- Codes tried in the current window that haven't been followed by a correct one.
	attempt_count integer not null default 0,
	window_started_at timestamptz not null default now()
);

comment on table public.two_step_attempts is
	'Two-step code attempts per person: 5 per 15 minutes. Service role only.';

alter table public.two_step_attempts enable row level security;
revoke all on public.two_step_attempts from anon, authenticated;

-- Takes one attempt before a code is checked. Returns
-- {"allowed": bool, "retryAt": timestamptz | null}. A correct code clears the
-- row (clear_two_step_attempts), so only wrong codes stay counted.
create or replace function public.claim_two_step_attempt(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
	c_limit constant integer := 5;
	c_window constant interval := interval '15 minutes';
	v_count integer;
	v_started timestamptz;
begin
	insert into public.two_step_attempts as a (user_id, attempt_count, window_started_at)
	values (p_user_id, 1, now())
	on conflict (user_id) do update set
		attempt_count = case
			when a.window_started_at < now() - c_window then 1
			else a.attempt_count + 1
		end,
		window_started_at = case
			when a.window_started_at < now() - c_window then now()
			else a.window_started_at
		end
	returning a.attempt_count, a.window_started_at into v_count, v_started;

	if v_count > c_limit then
		return jsonb_build_object('allowed', false, 'retryAt', v_started + c_window);
	end if;
	return jsonb_build_object('allowed', true, 'retryAt', null);
end;
$$;

create or replace function public.clear_two_step_attempts(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
	delete from public.two_step_attempts where user_id = p_user_id;
$$;

revoke execute on function public.claim_two_step_attempt(uuid) from public, anon, authenticated;
revoke execute on function public.clear_two_step_attempts(uuid) from public, anon, authenticated;
grant execute on function public.claim_two_step_attempt(uuid) to service_role;
grant execute on function public.clear_two_step_attempts(uuid) to service_role;
