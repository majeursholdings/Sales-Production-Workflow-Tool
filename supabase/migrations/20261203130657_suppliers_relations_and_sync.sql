-- ============================================================================
-- Suppliers: keep parts.supplier_id and supplier_materials.is_preferred
-- atomically in sync, index active suppliers, and backfill existing rows.
-- ============================================================================

-- 1. Partial index for active suppliers list ordering
create index if not exists suppliers_active_business_idx
	on public.suppliers (business)
	where is_active = true;

-- 2. Backfill is_preferred on supplier_materials for parts that already have a
--    main supplier_id set on public.parts and no preferred row yet.
update public.supplier_materials sm
set is_preferred = true
from public.parts p
join public.suppliers s on s.id = p.supplier_id and s.is_active
where sm.sku = p.sku
	and sm.supplier_id = p.supplier_id
	and not exists (
		select 1 from public.supplier_materials other
		where other.sku = sm.sku and other.is_preferred
	);

-- 3. Atomic RPC to set (or clear) the preferred supplier for a part SKU,
--    updating BOTH supplier_materials.is_preferred AND parts.supplier_id.
create or replace function public.set_preferred_supplier(
	p_sku text,
	p_supplier_id text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_unit_cost numeric(14, 2);
begin
	if not (select private.authorize('materials.edit')) then
		raise exception 'Not allowed to change preferred suppliers' using errcode = '42501';
	end if;

	select unit_cost
	into v_unit_cost
	from public.parts
	where sku = p_sku
	for update;

	if not found then
		raise exception 'Part % not found', p_sku;
	end if;

	update public.supplier_materials
	set is_preferred = false
	where sku = p_sku and is_preferred;

	if p_supplier_id is null or btrim(p_supplier_id) = '' then
		update public.parts
		set supplier_id = null
		where sku = p_sku;
		return;
	end if;

	if not exists (
		select 1 from public.suppliers
		where id = p_supplier_id and is_active
	) then
		raise exception 'Supplier % not found or inactive', p_supplier_id;
	end if;

	insert into public.supplier_materials (supplier_id, sku, price, is_preferred)
	values (p_supplier_id, p_sku, v_unit_cost, true)
	on conflict (supplier_id, sku) do update
		set is_preferred = true;

	update public.parts
	set supplier_id = p_supplier_id
	where sku = p_sku;
end;
$$;

revoke all on function public.set_preferred_supplier(text, text) from public, anon;
grant execute on function public.set_preferred_supplier(text, text) to authenticated;
