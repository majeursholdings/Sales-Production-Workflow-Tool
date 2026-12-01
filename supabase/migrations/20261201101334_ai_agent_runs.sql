-- ============================================================================
-- AI agent run history & performance telemetry
--
-- Records every invocation of the custom design parts agent (both succeeded
-- and failed): model/provider settings, latency, token usage, uploaded photos,
-- structured parts result, summary accuracy metrics, and any linked cost
-- request raised from the run.
--
-- Access:
--   * Admins (MD & GM, who hold settings.company) can read all runs.
--   * Quote makers (quotes.create) can insert their own runs and link a cost
--     request they create from a run.
-- ============================================================================

create table public.ai_agent_runs (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	actor_id uuid references auth.users (id) on delete set null,
	actor_name text not null default '',
	provider text not null check (provider in ('claude', 'gemini', 'openai', 'qwen')),
	model text not null,
	temperature numeric(3, 2) check (temperature is null or (temperature >= 0 and temperature <= 1)),
	max_output_tokens integer check (max_output_tokens is null or max_output_tokens > 0),
	threshold_used smallint not null default 80 check (threshold_used between 0 and 100),
	status text not null check (status in ('succeeded', 'failed')),
	error_code text,
	error_message text,
	duration_ms integer not null default 0 check (duration_ms >= 0),
	input_tokens integer check (input_tokens is null or input_tokens >= 0),
	output_tokens integer check (output_tokens is null or output_tokens >= 0),
	total_tokens integer check (total_tokens is null or total_tokens >= 0),
	scope text not null check (scope in ('new', 'addition')),
	target_id uuid references public.furniture_types (id) on delete set null,
	target_name text,
	description text not null default '',
	size text not null default '',
	quantity integer not null default 1 check (quantity > 0),
	images jsonb not null default '[]'::jsonb,
	photo_count integer not null default 0 check (photo_count >= 0),
	title text not null default '',
	category text not null default '',
	parts_count integer not null default 0 check (parts_count >= 0),
	material_parts_count integer not null default 0 check (material_parts_count >= 0),
	matched_parts_count integer not null default 0 check (matched_parts_count >= 0),
	missing_parts_count integer not null default 0 check (missing_parts_count >= 0),
	low_confidence_count integer not null default 0 check (low_confidence_count >= 0),
	avg_confidence numeric(5, 2) check (avg_confidence is null or (avg_confidence >= 0 and avg_confidence <= 100)),
	ready_for_quote boolean not null default false,
	estimated_cost numeric(14, 2) check (estimated_cost is null or estimated_cost >= 0),
	estimated_price numeric(14, 2) check (estimated_price is null or estimated_price >= 0),
	result jsonb,
	cost_request_id text references public.cost_requests (id) on delete set null
);

comment on table public.ai_agent_runs is
	'History, uploaded assets, structured outputs and performance telemetry for every custom design parts agent run.';

create index ai_agent_runs_created_at_idx on public.ai_agent_runs (created_at desc);
create index ai_agent_runs_provider_created_idx on public.ai_agent_runs (provider, created_at desc);
create index ai_agent_runs_actor_id_idx on public.ai_agent_runs (actor_id);
create index ai_agent_runs_target_id_idx on public.ai_agent_runs (target_id);
create index ai_agent_runs_cost_request_id_idx on public.ai_agent_runs (cost_request_id);

revoke all on public.ai_agent_runs from anon;
grant select, insert, update on public.ai_agent_runs to authenticated;

alter table public.ai_agent_runs enable row level security;

create policy "Admins and the runner can read AI agent runs"
	on public.ai_agent_runs for select to authenticated
	using (
		(select private.authorize('settings.company'))
		or actor_id = (select auth.uid())
	);

create policy "Quote makers can record their own AI agent runs"
	on public.ai_agent_runs for insert to authenticated
	with check (
		(select private.authorize('quotes.create'))
		and actor_id = (select auth.uid())
	);

create policy "Admins and the runner can update AI agent runs"
	on public.ai_agent_runs for update to authenticated
	using (
		(select private.authorize('settings.company'))
		or actor_id = (select auth.uid())
	)
	with check (
		(select private.authorize('settings.company'))
		or actor_id = (select auth.uid())
	);
