-- ============================================================================
-- AI agent: daily run limit per person, with extra runs on request
--
-- Everyone except the MD and GM gets a daily number of parts-agent runs (set in
-- the app, 10). A run is claimed before the model is called, so parallel runs
-- can't exceed it, and given back when the run fails. Someone at the limit can
-- ask the MD or GM for more; an approved request adds its runs for that day.
-- Days are Lagos days. Both tables are service role only: the app checks roles.
-- ============================================================================

create table public.ai_agent_usage (
	user_id uuid not null references auth.users (id) on delete cascade,
	day date not null,
	used integer not null default 0 check (used >= 0),
	primary key (user_id, day)
);

comment on table public.ai_agent_usage is
	'Parts-agent runs per person per Lagos day, claimed before each run. Service role only.';

alter table public.ai_agent_usage enable row level security;
revoke all on public.ai_agent_usage from anon, authenticated;

create table public.ai_agent_run_requests (
	id uuid primary key default gen_random_uuid(),
	user_id uuid not null references auth.users (id) on delete cascade,
	user_name text not null default '',
	day date not null,
	extra_runs integer not null default 10 check (extra_runs between 1 and 100),
	note text not null default '' check (char_length(note) <= 500),
	status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
	requested_at timestamptz not null default now(),
	decided_by uuid references auth.users (id) on delete set null,
	decided_by_name text not null default '',
	decided_at timestamptz
);

comment on table public.ai_agent_run_requests is
	'Requests for more parts-agent runs on a day, decided by the MD or GM. Service role only.';

create unique index ai_agent_run_requests_one_pending
	on public.ai_agent_run_requests (user_id, day)
	where status = 'pending';
create index ai_agent_run_requests_pending_idx
	on public.ai_agent_run_requests (requested_at desc)
	where status = 'pending';

alter table public.ai_agent_run_requests enable row level security;
revoke all on public.ai_agent_run_requests from anon, authenticated;

create or replace function private.lagos_today()
returns date
language sql
stable
set search_path = ''
as $$
	select (now() at time zone 'Africa/Lagos')::date;
$$;

-- Today's allowance: the daily limit plus extra runs approved for today.
create or replace function private.ai_agent_allowance(p_user_id uuid, p_daily_limit integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
	select p_daily_limit + coalesce((
		select sum(extra_runs)::integer
		from public.ai_agent_run_requests
		where user_id = p_user_id and day = private.lagos_today() and status = 'approved'
	), 0);
$$;

revoke all on function private.ai_agent_allowance(uuid, integer) from public, anon, authenticated;

-- Claims one run. Returns {"allowed": bool, "used": int, "allowance": int}.
create or replace function public.claim_ai_agent_run(p_user_id uuid, p_daily_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_day date := private.lagos_today();
	v_allowance integer := private.ai_agent_allowance(p_user_id, p_daily_limit);
	v_used integer;
begin
	insert into public.ai_agent_usage as u (user_id, day, used)
	values (p_user_id, v_day, 1)
	on conflict (user_id, day) do update set used = u.used + 1
		where u.used < v_allowance
	returning u.used into v_used;

	if v_used is null or v_used > v_allowance then
		select used into v_used from public.ai_agent_usage where user_id = p_user_id and day = v_day;
		return jsonb_build_object('allowed', false, 'used', coalesce(v_used, 0), 'allowance', v_allowance);
	end if;
	return jsonb_build_object('allowed', true, 'used', v_used, 'allowance', v_allowance);
end;
$$;

-- Gives back a run that failed.
create or replace function public.refund_ai_agent_run(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
	update public.ai_agent_usage
	set used = greatest(used - 1, 0)
	where user_id = p_user_id and day = private.lagos_today();
$$;

-- Where someone stands today: {"used": int, "allowance": int, "pending": bool}.
create or replace function public.ai_agent_usage_today(p_user_id uuid, p_daily_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
	select jsonb_build_object(
		'used', coalesce((
			select used from public.ai_agent_usage
			where user_id = p_user_id and day = private.lagos_today()
		), 0),
		'allowance', private.ai_agent_allowance(p_user_id, p_daily_limit),
		'pending', exists (
			select 1 from public.ai_agent_run_requests
			where user_id = p_user_id and day = private.lagos_today() and status = 'pending'
		)
	);
$$;

revoke all on function public.claim_ai_agent_run(uuid, integer) from public, anon, authenticated;
revoke all on function public.refund_ai_agent_run(uuid) from public, anon, authenticated;
revoke all on function public.ai_agent_usage_today(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_ai_agent_run(uuid, integer) to service_role;
grant execute on function public.refund_ai_agent_run(uuid) to service_role;
grant execute on function public.ai_agent_usage_today(uuid, integer) to service_role;
