-- ============================================================================
-- Production team: workshop staff who work on the job cards the production
-- lead assigns them to.
--
-- They can see every job card, stock levels and furniture types, and on the
-- job cards they're assigned to: log time, finish steps, record redos and pick
-- parts. They never see prices: parts and machines (which hold costs) stay
-- closed to them, and part and machine names come from two price-free views.
-- ============================================================================

insert into public.role_permissions (role, permission) values
	('production_team', 'templates.view'),
	('production_team', 'work_orders.work'),
	('production_team', 'materials.view_stock')
on conflict (role, permission) do nothing;

-- Who works on each job card --------------------------------------------------
create table public.job_card_assignees (
	job_card text not null references public.job_cards (number) on update cascade on delete cascade,
	user_id uuid not null references auth.users (id) on delete cascade,
	assigned_by uuid references auth.users (id) on delete set null,
	assigned_at timestamptz not null default now(),
	primary key (job_card, user_id)
);

comment on table public.job_card_assignees is
	'Production team members assigned to a job card by the production lead. They can update only these job cards.';

create index job_card_assignees_user_idx on public.job_card_assignees (user_id);

alter table public.job_card_assignees enable row level security;
revoke all on public.job_card_assignees from anon;
grant select, insert, delete on public.job_card_assignees to authenticated;

create policy "Job card viewers can read assignees"
	on public.job_card_assignees for select to authenticated
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));

create policy "Job card editors can assign people"
	on public.job_card_assignees for insert to authenticated
	with check (
		(select private.authorize('work_orders.edit_status'))
		and assigned_by = (select auth.uid())
	);

create policy "Job card editors can unassign people"
	on public.job_card_assignees for delete to authenticated
	using ((select private.authorize('work_orders.edit_status')));

-- The production lead (or a superadmin), or someone assigned to the card.
create or replace function private.can_work_on_job_card(p_number text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
	select (select private.authorize('work_orders.edit_status'))
		or (
			(select private.authorize('work_orders.work'))
			and exists (
				select 1 from public.job_card_assignees a
				where a.job_card = p_number and a.user_id = (select auth.uid())
			)
		);
$$;

revoke all on function private.can_work_on_job_card(text) from public, anon;
grant execute on function private.can_work_on_job_card(text) to authenticated;

-- Reading job cards: the production team sees them all ------------------------
alter policy "Job card viewers can read job cards" on public.job_cards
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));
alter policy "Job card viewers can read job card items" on public.job_card_items
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));
alter policy "Job card viewers can read job card parts" on public.job_card_parts
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));
alter policy "Job card viewers can read job card steps" on public.job_card_steps
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));
alter policy "Job card viewers can read planned machine time" on public.job_card_step_machines
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));
alter policy "Job card viewers can read time entries" on public.job_card_time_entries
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));
alter policy "Job card viewers can read machine time" on public.job_card_time_entry_machines
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')) or (select private.authorize('materials.view')));
alter policy "Job card viewers can read redos" on public.job_card_redos
	using ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')));

-- Updating assigned job cards -------------------------------------------------
-- Time and redos are recorded under the person doing it.
alter policy "Job card editors can log time" on public.job_card_time_entries
	with check (
		private.can_work_on_job_card(job_card)
		and ((select private.authorize('work_orders.edit_status')) or logged_by = (select auth.uid()))
	);

alter policy "Job card editors can log machine time" on public.job_card_time_entry_machines
	with check (
		exists (
			select 1 from public.job_card_time_entries e
			where e.id = entry_id and private.can_work_on_job_card(e.job_card)
		)
	);

alter policy "Job card editors can update job card steps" on public.job_card_steps
	using (private.can_work_on_job_card(job_card))
	with check (private.can_work_on_job_card(job_card));

alter policy "Job card editors can record redos" on public.job_card_redos
	with check (
		private.can_work_on_job_card(job_card)
		and ((select private.authorize('work_orders.edit_status')) or recorded_by = (select auth.uid()))
	);

-- The production team only moves step statuses along; planned hours and the
-- delivery are the lead's.
create or replace function private.guard_job_card_step_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
	if current_user <> 'authenticated' or (select private.authorize('work_orders.edit_status')) then
		return new;
	end if;
	if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
		raise exception 'Only a step''s status can change from an assigned job card.'
			using errcode = '42501';
	end if;
	if new.step_index = 5 and new.status = 'done' then
		raise exception 'Deliveries are recorded by the production lead.' using errcode = '42501';
	end if;
	return new;
end;
$$;

drop trigger if exists job_card_steps_guard_update on public.job_card_steps;
create trigger job_card_steps_guard_update
	before update on public.job_card_steps
	for each row
	execute function private.guard_job_card_step_update();

-- Picking parts: the lead, or someone assigned --------------------------------
create or replace function public.pick_job_card_part(p_number text, p_sku text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
	v_line public.job_card_parts;
	v_part record;
begin
	-- The production lead, or someone assigned to this job card
	if not private.can_work_on_job_card(p_number) then
		raise exception 'Not allowed to change this job card' using errcode = '42501';
	end if;

	if not exists (select 1 from public.job_cards where number = p_number and not closed) then
		raise exception 'Job card % is not open', p_number;
	end if;

	select * into v_line
	from public.job_card_parts
	where job_card = p_number and sku = p_sku
	for update;

	if v_line.job_card is null then
		raise exception 'Part % is not on job card %', p_sku, p_number;
	end if;
	if v_line.picked then
		raise exception 'Part % is already picked', p_sku;
	end if;
	if v_line.reserved < v_line.qty then
		raise exception 'Part % is not fully reserved yet', p_sku;
	end if;

	select in_stock, reserved into v_part
	from public.parts
	where sku = p_sku
	for update;

	if v_part.in_stock is null then
		raise exception 'Part % no longer exists in inventory', p_sku;
	end if;
	if v_part.in_stock < v_line.qty or v_part.reserved < v_line.qty then
		raise exception 'Inventory balance for % is too low to pick %', p_sku, v_line.qty;
	end if;

	update public.parts
	set in_stock = in_stock - v_line.qty,
		reserved = reserved - v_line.qty
	where sku = p_sku;

	update public.job_card_parts
	set picked = true, reserved = 0
	where job_card = p_number and sku = p_sku;
end;
$function$;

-- People who can log time -----------------------------------------------------
create or replace function public.workshop_people()
returns table (id uuid, full_name text)
language sql
stable
security definer
set search_path = ''
as $$
	select s.id, s.full_name
	from public.staff_members s
	where s.team = 'Production'
		and s.is_active
		and ((select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work')))
	order by s.full_name;
$$;

-- Names without prices --------------------------------------------------------
-- These run as their owner, so they read parts and machines past their row
-- rules; the WHERE clause is the access rule. No cost columns.
create view public.part_stock
with (security_invoker = false)
as
select sku, name, category, unit, spec, photo_url, in_stock, reserved, reorder_level, is_archived
from public.parts
where (select private.authorize('materials.view'))
	or (select private.authorize('materials.view_stock'))
	or (select private.authorize('templates.view'))
	or (select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work'));

comment on view public.part_stock is
	'Parts without prices: names and stock levels, for the production team and job cards.';

create view public.machine_names
with (security_invoker = false)
as
select id, name, condition, is_archived
from public.machines
where (select private.authorize('materials.view')) or (select private.authorize('work_orders.view')) or (select private.authorize('work_orders.work'));

comment on view public.machine_names is
	'Machines without hourly costs, for logging machine time on job cards.';

revoke all on public.part_stock, public.machine_names from anon, authenticated;
grant select on public.part_stock, public.machine_names to authenticated;

-- Job card photos (redos) -----------------------------------------------------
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
			(select private.current_user_role()) in ('superadmin', 'procurement', 'production', 'production_team')
		when 'cost-requests' then
			-- Reviewers (MD, GM, Procurement). Uploaders: see the policy below.
			(select private.authorize('materials.edit'::public.app_permission))
		else false
	end;
$function$;

create or replace function private.can_write_project_media(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
	select case (storage.foldername(p_name))[1]
		when 'avatars' then
			(select private.current_user_role()) is not null
			and split_part(split_part(p_name, '/', 2), '_', 1) = (select auth.uid())::text
		when 'furniture' then
			(select private.authorize('templates.edit'::public.app_permission))
		when 'parts' then
			(select private.authorize('materials.edit'::public.app_permission))
		when 'machines' then
			(select private.authorize('work_orders.edit_status'::public.app_permission))
			or (select private.authorize('materials.edit'::public.app_permission))
		when 'job-cards' then
			(select private.authorize('work_orders.edit_status'::public.app_permission))
			or (select private.authorize('work_orders.work'::public.app_permission))
		when 'cost-requests' then
			(select private.authorize('quotes.create'::public.app_permission))
			or (select private.authorize('materials.edit'::public.app_permission))
		else false
	end;
$function$;
