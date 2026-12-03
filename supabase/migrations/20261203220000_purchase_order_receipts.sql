-- ============================================================================
-- Purchase order deliveries, one row per part per delivery
--
-- Finance dated all received material on a PO to purchase_orders.delivered_on,
-- which every delivery overwrites: 60% received on 28 Nov and 40% on 3 Dec all
-- showed in December. purchase_order_receipts keeps each delivery (date, part,
-- quantity, unit cost); record_po_delivery writes it, and finance builds one
-- entry per delivery from it. Written only by record_po_delivery.
-- ============================================================================

create table public.purchase_order_receipts (
	id uuid primary key default gen_random_uuid(),
	-- Rows recorded by the same record_po_delivery call share this id.
	delivery_id uuid not null,
	po_number text not null references public.purchase_orders (number) on delete cascade on update cascade,
	sku text not null,
	qty numeric not null check (qty > 0),
	unit_cost numeric not null check (unit_cost >= 0),
	delivered_on date not null,
	quality text not null default '',
	recorded_by uuid references auth.users (id) on delete set null,
	created_at timestamptz not null default now()
);

comment on table public.purchase_order_receipts is
	'What arrived on each purchase order delivery, for finance. Written by record_po_delivery only.';

create index purchase_order_receipts_po_idx on public.purchase_order_receipts (po_number);
create index purchase_order_receipts_date_idx on public.purchase_order_receipts (delivered_on);

alter table public.purchase_order_receipts enable row level security;
revoke all on public.purchase_order_receipts from anon;
revoke insert, update, delete on public.purchase_order_receipts from authenticated;
grant select on public.purchase_order_receipts to authenticated;

create policy "PO viewers can read deliveries"
	on public.purchase_order_receipts for select to authenticated
	using ((select private.authorize('purchase_orders.view')));

-- Deliveries recorded before this table: one delivery per order with what has
-- arrived so far, on its last delivery date (the only date that was kept).
insert into public.purchase_order_receipts (
	delivery_id, po_number, sku, qty, unit_cost, delivered_on, quality
)
select
	d.delivery_id, l.po_number, l.sku, l.received, l.unit_cost,
	coalesce(po.delivered_on, po.order_date), coalesce(po.quality, '')
from public.purchase_order_lines l
join public.purchase_orders po on po.number = l.po_number
join (
	select number, gen_random_uuid() as delivery_id from public.purchase_orders
) d on d.number = l.po_number
where l.received > 0;

-- record_po_delivery: as before (20261203123529), and records each part received.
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
	-- Groups this delivery's receipt rows (one per part)
	v_delivery_id uuid := gen_random_uuid();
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

		select ordered, received, unit_cost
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

		insert into public.purchase_order_receipts (
			delivery_id, po_number, sku, qty, unit_cost, delivered_on, quality, recorded_by
		) values (
			v_delivery_id, p_number, v_item.sku, v_item.qty, v_line.unit_cost,
			p_delivered_on, p_quality, (select auth.uid())
		);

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
