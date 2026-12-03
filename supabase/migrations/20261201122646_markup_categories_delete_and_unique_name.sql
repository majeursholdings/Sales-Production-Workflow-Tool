-- ============================================================================
-- 1. Allow pricing editors (MD, GM, Accounting) to delete unused markup
--    categories (furniture_types_count = 0; FK on furniture_types also has
--    ON DELETE RESTRICT as defense in depth).
-- 2. Enforce case-insensitive uniqueness on markup_categories.name.
-- ============================================================================

grant delete on public.markup_categories to authenticated;

drop policy if exists "Authorized roles can delete unused markup categories" on public.markup_categories;
create policy "Authorized roles can delete unused markup categories"
	on public.markup_categories for delete to authenticated
	using (
		(select private.authorize('pricing_rules.edit'))
		and furniture_types_count = 0
	);

create unique index if not exists markup_categories_name_ci_uidx
	on public.markup_categories (lower(btrim(name)));
