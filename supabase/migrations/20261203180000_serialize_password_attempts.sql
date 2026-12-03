-- ============================================================================
-- One password attempt at a time per email
--
-- Sign-in, change password and the step-up check read the lock, try the
-- password, then count a wrong one. Sent in parallel, every request passed the
-- lock check before any failure was counted, so the 3/5-attempt limits could be
-- outrun. begin_password_attempt now marks an attempt in progress (for at most
-- 15 seconds) and refuses a second one for the same email until the first is
-- counted (record_login_failure), cleared (a correct password deletes the row)
-- or ended (end_password_attempt).
-- ============================================================================

alter table public.login_attempts
	add column if not exists attempt_in_flight_until timestamptz;

-- Returns {"busy": bool, "accountLocked": bool, "lockedUntil": timestamptz | null}.
-- Only when busy is false and there's no lock or pause may the password be tried.
create or replace function public.begin_password_attempt(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
	c_in_flight constant interval := interval '15 seconds';
	v_email text := lower(trim(p_email));
	v_row public.login_attempts;
begin
	insert into public.login_attempts as a (email, failed_count, updated_at, attempt_in_flight_until)
	values (v_email, 0, now(), now() + c_in_flight)
	on conflict (email) do update set attempt_in_flight_until = now() + c_in_flight
		where a.attempt_in_flight_until is null or a.attempt_in_flight_until < now()
	returning * into v_row;

	if not found then
		return jsonb_build_object('busy', true, 'accountLocked', false, 'lockedUntil', null);
	end if;

	if v_row.account_locked_at is not null
		or (v_row.locked_until is not null and v_row.locked_until > now()) then
		-- Locked or paused: the password won't be tried, so nothing is in progress.
		update public.login_attempts set attempt_in_flight_until = null where email = v_email;
		return jsonb_build_object(
			'busy', false,
			'accountLocked', v_row.account_locked_at is not null,
			'lockedUntil', case when v_row.locked_until > now() then v_row.locked_until end
		);
	end if;

	return jsonb_build_object('busy', false, 'accountLocked', false, 'lockedUntil', null);
end;
$$;

-- Ends an attempt that was neither right nor wrong (e.g. Supabase was unreachable).
create or replace function public.end_password_attempt(p_email text)
returns void
language sql
security definer
set search_path = ''
as $$
	update public.login_attempts
	set attempt_in_flight_until = null
	where email = lower(trim(p_email));
$$;

revoke execute on function public.begin_password_attempt(text) from public, anon, authenticated;
revoke execute on function public.end_password_attempt(text) from public, anon, authenticated;
grant execute on function public.begin_password_attempt(text) to service_role;
grant execute on function public.end_password_attempt(text) to service_role;

-- record_login_failure: as before (20261203170000), and also ends the attempt.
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
	where updated_at < now() - c_streak_window
		and account_locked_at is null
		and email <> v_email;

	insert into public.login_attempts as a (email, failed_count, updated_at)
	values (v_email, 1, now())
	on conflict (email) do update set
		failed_count = case
			when a.updated_at < now() - c_streak_window then 1
			else a.failed_count + 1
		end,
		updated_at = now(),
		attempt_in_flight_until = null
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
