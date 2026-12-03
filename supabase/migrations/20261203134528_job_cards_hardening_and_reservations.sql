-- ============================================================================
-- Job cards: atomic address_parts creation, redo found_by, hardened part pick,
-- and automatic reservation release when a job card closes
-- ============================================================================

-- 1. Persist who found a workshop redo
alter table public.job_card_redos
	add column if not exists found_by text not null default '';

comment on column public.job_card_redos.found_by is 'Name of the person who spotted the issue requiring a redo.';

-- 2. Harden pick_job_card_part: require an open job card and lock the parts row
create or replace function public.pick_job_card_part(p_number text, p_sku text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_line public.job_card_parts;
	v_part record;
begin
	if not private.authorize('work_orders.edit_status') then
		raise exception 'Not allowed to change job cards' using errcode = '42501';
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
$$;

revoke all on function public.pick_job_card_part(text, text) from public, anon;
grant execute on function public.pick_job_card_part(text, text) to authenticated;

-- 3. Update create_job_card so address_parts is stored atomically and duplicate SKUs are summed safely
create or replace function public.create_job_card(
	p_card jsonb,
	p_items jsonb,
	p_parts jsonb,
	p_planned_hours numeric[],
	p_prefix text default 'JC-'
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_number text;
	v_address_parts jsonb;
begin
	if coalesce(array_length(p_planned_hours, 1), 0) <> 6 then
		raise exception 'Planned hours are needed for all six steps';
	end if;

	v_address_parts := case
		when jsonb_typeof(p_card -> 'address_parts') = 'object' then p_card -> 'address_parts'
		else null
	end;

	v_number := p_prefix || to_char(current_date, 'YYYYMMDD') || '-'
		|| lpad(nextval('public.job_card_number_seq')::text, 4, '0');

	insert into public.job_cards (
		number, quote_id, quote_number, client_id, client_name, items_summary, icon,
		due, address, address_parts, note, created_by
	)
	values (
		v_number,
		nullif(p_card ->> 'quote_id', '')::uuid,
		coalesce(p_card ->> 'quote_number', ''),
		nullif(p_card ->> 'client_id', '')::uuid,
		p_card ->> 'client_name',
		coalesce(p_card ->> 'items_summary', ''),
		coalesce(p_card ->> 'icon', 'other'),
		(p_card ->> 'due')::date,
		coalesce(p_card ->> 'address', ''),
		v_address_parts,
		coalesce(p_card ->> 'note', ''),
		(select auth.uid())
	);

	insert into public.job_card_items (job_card, name, kind, spec, qty, sort_order)
	select v_number, i.name, coalesce(i.kind, 'other'), coalesce(i.spec, ''), i.qty, i.ord - 1
	from rows from (
		jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as (name text, kind text, spec text, qty integer)
	) with ordinality as i(name, kind, spec, qty, ord);

	insert into public.job_card_parts (job_card, sku, qty)
	select v_number, p.sku, sum(p.qty)
	from jsonb_to_recordset(coalesce(p_parts, '[]'::jsonb)) as p(sku text, qty numeric)
	where p.sku is not null and length(trim(p.sku)) > 0 and p.qty > 0
	group by p.sku;

	insert into public.job_card_steps (job_card, step_index, planned_hours)
	select v_number, (s.n - 1)::smallint, coalesce(s.hours, 0)
	from unnest(p_planned_hours) with ordinality as s(hours, n);

	perform public.reserve_job_card_parts(v_number);

	return v_number;
end;
$$;

revoke all on function public.create_job_card(jsonb, jsonb, jsonb, numeric[], text) from public, anon;
grant execute on function public.create_job_card(jsonb, jsonb, jsonb, numeric[], text) to authenticated;

-- 4. Release any unpicked stock reservations automatically when a job card closes
-- so parts.reserved can never leak after delivery is accepted.
create or replace function private.release_job_card_reservations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_line record;
begin
	for v_line in
		select jp.sku, jp.reserved
		from public.job_card_parts jp
		where jp.job_card = new.number and not jp.picked and jp.reserved > 0
		order by jp.sku
		for update
	loop
		update public.parts
		set reserved = greatest(0, reserved - v_line.reserved)
		where sku = v_line.sku;

		update public.job_card_parts
		set reserved = 0
		where job_card = new.number and sku = v_line.sku;
	end loop;

	return new;
end;
$$;

drop trigger if exists job_cards_release_reservations_on_close on public.job_cards;
create trigger job_cards_release_reservations_on_close
	after update of closed on public.job_cards
	for each row
	when (new.closed = true and old.closed = false)
	execute function private.release_job_card_reservations();
