-- 1. Merge the two permissive UPDATE policies on public.profiles into a single
--    policy (resolves the multiple_permissive_policies advisor warning while
--    preserving identical authorization semantics; profiles_guard_update trigger
--    continues enforcing column-level restrictions).
drop policy if exists "MD and GM can update any profile" on public.profiles;
drop policy if exists "Users can update own profile" on public.profiles;

create policy "Users can update own profile or MD/GM can update any"
	on public.profiles for update to authenticated
	using (
		(select auth.uid()) = id
		or (select private.authorize('users.manage'::public.app_permission))
	)
	with check (
		(select auth.uid()) = id
		or (select private.authorize('users.manage'::public.app_permission))
	);

-- 2. Enforce parent quote ownership on quote_versions and quote_lines writes so
--    non-owner sales/customer_care users cannot modify another rep's quotes.
create or replace function private.can_edit_quote(p_quote_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
	select exists (
		select 1
		from public.quotes q
		where q.id = p_quote_id
			and (
				(select private.authorize('users.manage'::public.app_permission))
				or (select private.authorize('invoices.edit'::public.app_permission))
				or (
					(select private.authorize('quotes.create'::public.app_permission))
					and (q.created_by = (select auth.uid()) or q.created_by is null)
				)
			)
	);
$$;

drop policy if exists "Authorized roles can insert quote versions" on public.quote_versions;
drop policy if exists "Authorized roles can update quote versions" on public.quote_versions;

create policy "Authorized roles can insert quote versions"
	on public.quote_versions for insert to authenticated
	with check (private.can_edit_quote(quote_id));

create policy "Authorized roles can update quote versions"
	on public.quote_versions for update to authenticated
	using (private.can_edit_quote(quote_id))
	with check (private.can_edit_quote(quote_id));

drop policy if exists "Authorized roles can insert quote lines" on public.quote_lines;
drop policy if exists "Authorized roles can update quote lines" on public.quote_lines;
drop policy if exists "Authorized roles can delete quote lines" on public.quote_lines;

create policy "Authorized roles can insert quote lines"
	on public.quote_lines for insert to authenticated
	with check (
		exists (
			select 1
			from public.quote_versions v
			where v.id = quote_version_id
				and private.can_edit_quote(v.quote_id)
		)
	);

create policy "Authorized roles can update quote lines"
	on public.quote_lines for update to authenticated
	using (
		exists (
			select 1
			from public.quote_versions v
			where v.id = quote_version_id
				and private.can_edit_quote(v.quote_id)
		)
	)
	with check (
		exists (
			select 1
			from public.quote_versions v
			where v.id = quote_version_id
				and private.can_edit_quote(v.quote_id)
		)
	);

create policy "Authorized roles can delete quote lines"
	on public.quote_lines for delete to authenticated
	using (
		exists (
			select 1
			from public.quote_versions v
			where v.id = quote_version_id
				and private.can_edit_quote(v.quote_id)
		)
	);

-- 3. Align private.can_read_project_media and private.can_write_project_media
--    with route RBAC (fixes Production uploading furniture photos and restricts
--    folder downloads to roles that actually have access to those modules).
create or replace function private.can_read_project_media(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
	select case (storage.foldername(p_name))[1]
		when 'avatars' then
			(select private.current_user_role()) is not null
		when 'furniture' then
			(select private.current_user_role()) is not null
		when 'parts' then
			-- Part photos also appear on furniture types (templates.view) and POs.
			(select private.authorize('materials.view'::public.app_permission))
			or (select private.authorize('templates.view'::public.app_permission))
			or (select private.authorize('purchase_orders.view'::public.app_permission))
		when 'machines' then
			(select private.current_user_role()) in ('md', 'gm', 'procurement', 'production')
		when 'job-cards' then
			(select private.current_user_role()) in ('md', 'gm', 'procurement', 'production')
		when 'cost-requests' then
			(select private.current_user_role()) in ('md', 'gm', 'procurement', 'sales', 'customer_care')
		else false
	end;
$$;

create or replace function private.can_write_project_media(p_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
	select case (storage.foldername(p_name))[1]
		when 'avatars' then
			(select private.current_user_role()) is not null
			and split_part(split_part(p_name, '/', 2), '_', 1) = (select auth.uid())::text
		when 'furniture' then
			(select private.authorize('templates.edit'::public.app_permission))
		when 'parts' then
			(select private.authorize('materials.edit'::public.app_permission))
		when 'machines' then
			(select private.authorize('work_orders.edit_status'::public.app_permission))
			or (select private.authorize('materials.edit'::public.app_permission))
		when 'job-cards' then
			(select private.authorize('work_orders.edit_status'::public.app_permission))
		when 'cost-requests' then
			(select private.authorize('quotes.create'::public.app_permission))
			or (select private.authorize('materials.edit'::public.app_permission))
		else false
	end;
$$;
