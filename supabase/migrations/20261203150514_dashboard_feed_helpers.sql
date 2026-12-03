-- Expose only teammate display names (no email, phone, or preferences) to
-- signed-in staff so activity feeds don't fall back to "Someone" under profiles RLS.
create or replace function public.profile_display_names(p_ids uuid[])
returns table (id uuid, full_name text)
language sql
stable
security definer
set search_path = ''
as $$
	select p.id, p.full_name
	from public.profiles p
	where (select auth.uid()) is not null
		and p.id = any(p_ids);
$$;

revoke all on function public.profile_display_names(uuid[]) from public, anon;
grant execute on function public.profile_display_names(uuid[]) to authenticated;

-- Speed up dashboard Recent Activity feed reads ordered by newest first.
create index if not exists quote_activity_created_at_idx
	on public.quote_activity (created_at desc);
