-- ============================================================================
-- Purchase orders: line bounds, job_card index, and hardened delivery RPC
-- ============================================================================

-- 1. Never allow received quantity to exceed ordered quantity
do $$
begin
	if not exists (
		select 1 from pg_constraint
		where conname = 'purchase_order_lines_received_lte_ordered'
			and conrelid = 'public.purchase_order_lines'::regclass
	) then
		alter table public.purchase_order_lines
			add constraint purchase_order_lines_received_lte_ordered
			check (received <= ordered);
	end if;
end $$;

-- 2. Partial index for job card "On order" lookups
create index if not exists purchase_orders_job_card_idx
	on public.purchase_orders (job_card)
	where job_card is not null;

-- 3. Harden record_po_delivery:
--    - Enforce purchase_orders.edit permission explicitly (security definer so
--      Procurement can also reserve newly arrived stock for a linked job card).
--    - Reject non-object payloads, empty deliveries, unknown SKUs, negative
--      quantities, and over-receiving beyond ordered quantities.
--    - Lock rows in deterministic SKU order to prevent deadlocks.
--    - When linked to an open job card, reserve arrived stock for its unpicked
--      parts and unblock cutting once nothing is short.
create or replace function public.record_po_delivery(
	p_number text,
	p_received jsonb,
	p_delivered_on date,
	p_quality text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_status text;
	v_job_card text;
	v_item record;
	v_line record;
	v_total_received numeric := 0;
	v_jc_line record;
	v_take numeric;
	v_short boolean;
begin
	if not private.authorize('purchase_orders.edit') then
		raise exception 'Not allowed to record purchase order deliveries' using errcode = '42501';
	end if;

	if p_received is null or jsonb_typeof(p_received) <> 'object' then
		raise exception 'Delivery quantities must be an object keyed by SKU';
	end if;

	if p_delivered_on is null then
		raise exception 'Delivery date is required';
	end if;

	if p_quality not in ('As ordered', 'Minor issues', 'Rejected some') then
		raise exception 'Invalid delivery quality: %', coalesce(p_quality, 'null');
	end if;

	select status, job_card
	into v_status, v_job_card
	from public.purchase_orders
	where number = p_number
	for update;

	if v_status is null then
		raise exception 'Purchase order % not found', p_number;
	end if;
	if v_status not in ('sent', 'part') then
		raise exception 'Purchase order % is not awaiting delivery', p_number;
	end if;

	for v_item in
		select key as sku, value::numeric as qty
		from jsonb_each_text(p_received)
		order by key
	loop
		if v_item.qty < 0 then
			raise exception 'Received quantity for % cannot be negative', v_item.sku;
		end if;
		if v_item.qty = 0 then
			continue;
		end if;

		select ordered, received
		into v_line
		from public.purchase_order_lines
		where po_number = p_number and sku = v_item.sku
		for update;

		if not found then
			raise exception 'Part % is not on purchase order %', v_item.sku, p_number;
		end if;

		if v_line.received + v_item.qty > v_line.ordered then
			raise exception 'Cannot receive % for %: only % still outstanding',
				v_item.qty, v_item.sku, (v_line.ordered - v_line.received);
		end if;

		update public.purchase_order_lines
		set received = received + v_item.qty
		where po_number = p_number and sku = v_item.sku;

		update public.parts
		set in_stock = in_stock + v_item.qty
		where sku = v_item.sku;

		v_total_received := v_total_received + v_item.qty;
	end loop;

	if v_total_received <= 0 then
		raise exception 'Enter at least one received quantity greater than zero';
	end if;

	v_status := case
		when exists (
			select 1 from public.purchase_order_lines
			where po_number = p_number and received < ordered
		) then 'part'
		else 'received'
	end;

	update public.purchase_orders
	set status = v_status, delivered_on = p_delivered_on, quality = p_quality
	where number = p_number;

	-- If this PO is linked to an open job card, reserve newly available stock for it
	if v_job_card is not null and exists (
		select 1 from public.job_cards where number = v_job_card and not closed
	) then
		for v_jc_line in
			select jp.sku, jp.qty - jp.reserved as need
			from public.job_card_parts jp
			where jp.job_card = v_job_card and not jp.picked and jp.reserved < jp.qty
			order by jp.sku
			for update
		loop
			select greatest(0, least(v_jc_line.need, p.in_stock - p.reserved))
			into v_take
			from public.parts p
			where p.sku = v_jc_line.sku
			for update;

			if coalesce(v_take, 0) > 0 then
				update public.parts set reserved = reserved + v_take where sku = v_jc_line.sku;
				update public.job_card_parts
				set reserved = reserved + v_take
				where job_card = v_job_card and sku = v_jc_line.sku;
			end if;
		end loop;

		v_short := exists (
			select 1 from public.job_card_parts
			where job_card = v_job_card and not picked and reserved < qty
		);

		update public.job_card_steps
		set status = case when v_short then 'blocked' else 'todo' end
		where job_card = v_job_card and step_index = 0 and status in ('todo', 'blocked');
	end if;

	return v_status;
end;
$$;

revoke all on function public.record_po_delivery(text, jsonb, date, text) from public, anon;
grant execute on function public.record_po_delivery(text, jsonb, date, text) to authenticated;
