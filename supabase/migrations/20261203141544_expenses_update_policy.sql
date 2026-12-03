-- ============================================================================
-- Expenses: allow finance roles (MD, GM, Accounting) to edit recorded expenses
-- ============================================================================

grant update on public.expenses to authenticated;

drop policy if exists "Finance roles can update expenses" on public.expenses;
create policy "Finance roles can update expenses"
	on public.expenses for update to authenticated
	using ((select private.authorize('costs.view_full')))
	with check ((select private.authorize('costs.view_full')));
