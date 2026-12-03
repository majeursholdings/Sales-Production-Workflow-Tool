-- ============================================================================
-- 1. Allow roles with costs.view_materials (e.g. Procurement editing furniture
--    templates) to read standard cost items under RLS.
-- 2. Prevent duplicate active standard cost item names (case-insensitive) while
--    preserving archived (is_active = false) items referenced by templates.
-- ============================================================================

drop policy if exists "Authorized roles can read cost items" on public.cost_items;
create policy "Authorized roles can read cost items"
	on public.cost_items for select to authenticated
	using (
		(select private.authorize('costs.view_full'))
		or (select private.authorize('costs.view_materials'))
		or (select private.authorize('quotes.create'))
	);

create unique index if not exists cost_items_active_name_uidx
	on public.cost_items (lower(btrim(name)))
	where is_active = true;
