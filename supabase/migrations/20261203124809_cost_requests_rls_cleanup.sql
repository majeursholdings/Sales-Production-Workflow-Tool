-- ============================================================================
-- Cost requests: consolidate cost_request_images INSERT RLS into a single
-- permissive policy so Postgres evaluates one policy per insert (resolves the
-- multiple_permissive_policies advisor on public.cost_request_images).
-- ============================================================================

drop policy if exists "Requesters can add images to their open requests" on public.cost_request_images;
drop policy if exists "Reviewers can add images to open cost requests" on public.cost_request_images;

create policy "Requesters and reviewers can add images to open requests"
	on public.cost_request_images for insert to authenticated
	with check (
		exists (
			select 1 from public.cost_requests r
			where r.id = request_id
				and r.status = 'open'
				and (
					(select private.authorize('materials.edit'))
					or (
						(select private.authorize('quotes.create'))
						and r.requested_by = (select auth.uid())
					)
				)
		)
	);
