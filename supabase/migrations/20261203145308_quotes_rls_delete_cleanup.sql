-- ============================================================================
-- Quotes: consolidate the two permissive DELETE RLS policies into a single
-- policy to resolve the multiple_permissive_policies performance advisor.
-- ============================================================================

drop policy if exists "MD and GM can delete quotes" on public.quotes;
drop policy if exists "Quote creators can delete own draft quotes" on public.quotes;

create policy "Owners or draft creators can delete quotes"
	on public.quotes for delete to authenticated
	using (
		(select private.authorize('users.manage'))
		or (
			status = 'draft'
			and (select private.authorize('quotes.create'))
			and (created_by = (select auth.uid()) or created_by is null)
		)
	);
