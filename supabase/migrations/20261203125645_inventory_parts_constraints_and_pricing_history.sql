-- ============================================================================
-- Inventory & parts:
--   1. Enforce reserved <= in_stock on public.parts.
--   2. Allow material editors (procurement, MD, GM) to log part unit-cost
--      changes into public.pricing_history alongside pricing rule changes.
-- ============================================================================

do $$
begin
	if not exists (
		select 1 from pg_constraint
		where conname = 'parts_reserved_lte_in_stock'
			and conrelid = 'public.parts'::regclass
	) then
		alter table public.parts
			add constraint parts_reserved_lte_in_stock
			check (reserved <= in_stock);
	end if;
end $$;

drop policy if exists "Authorized roles can insert pricing history" on public.pricing_history;

create policy "Authorized roles can insert pricing history"
	on public.pricing_history for insert to authenticated
	with check (
		(select private.authorize('pricing_rules.edit'))
		or (select private.authorize('materials.edit'))
	);
