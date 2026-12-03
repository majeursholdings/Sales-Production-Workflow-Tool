-- ============================================================================
-- Furniture types: deterministic cover-photo ordering & published-parts guard
-- in save_furniture_type
-- ============================================================================

create or replace function public.save_furniture_type(
	p_id uuid,
	p_details jsonb,
	p_parts jsonb,
	p_hours jsonb,
	p_extras jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_id uuid := p_id;
	v_name text := trim(coalesce(p_details ->> 'name', ''));
	v_status text := coalesce(p_details ->> 'status', 'published');
	v_photos text[] := coalesce(
		(
			select array_agg(p.url order by p.ord)
			from jsonb_array_elements_text(coalesce(p_details -> 'photo_urls', '[]'::jsonb))
				with ordinality as p(url, ord)
		),
		'{}'
	);
begin
	if length(v_name) = 0 then
		raise exception 'Furniture type name is required';
	end if;

	if v_status = 'published' and jsonb_array_length(coalesce(p_parts, '[]'::jsonb)) = 0 then
		raise exception 'Add at least one part before publishing';
	end if;

	if v_id is null then
		insert into public.furniture_types (
			name, category_id, description, build_notes, lead_time, standard_size,
			crate_pieces, status, photo_urls, created_by, updated_by
		)
		values (
			v_name,
			p_details ->> 'category_id',
			coalesce(p_details ->> 'description', ''),
			coalesce(p_details ->> 'build_notes', ''),
			coalesce(p_details ->> 'lead_time', ''),
			coalesce(p_details ->> 'standard_size', ''),
			coalesce((p_details ->> 'crate_pieces')::integer, 1),
			v_status,
			v_photos,
			(select auth.uid()),
			(select auth.uid())
		)
		returning id into v_id;
	else
		update public.furniture_types
		set name = v_name,
			category_id = p_details ->> 'category_id',
			description = coalesce(p_details ->> 'description', ''),
			build_notes = coalesce(p_details ->> 'build_notes', ''),
			lead_time = coalesce(p_details ->> 'lead_time', lead_time),
			standard_size = coalesce(p_details ->> 'standard_size', standard_size),
			crate_pieces = coalesce((p_details ->> 'crate_pieces')::integer, crate_pieces),
			status = coalesce(p_details ->> 'status', status),
			photo_urls = v_photos,
			updated_by = (select auth.uid())
		where id = v_id;
		if not found then
			raise exception 'Furniture type % not found', v_id;
		end if;

		delete from public.furniture_type_parts where type_id = v_id;
		delete from public.furniture_type_hours where type_id = v_id;
		delete from public.furniture_type_extras where type_id = v_id;
	end if;

	insert into public.furniture_type_parts (type_id, sku, qty, sort_order)
	select v_id, e.value ->> 'sku', (e.value ->> 'qty')::numeric, e.ordinality::integer
	from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) with ordinality as e;

	insert into public.furniture_type_hours (type_id, kind, name, hours, sort_order)
	select v_id, e.value ->> 'kind', trim(e.value ->> 'name'), (e.value ->> 'hours')::numeric, e.ordinality::integer
	from jsonb_array_elements(coalesce(p_hours, '[]'::jsonb)) with ordinality as e;

	insert into public.furniture_type_extras (type_id, cost_item_id, name, cost_type, amount, sort_order)
	select
		v_id,
		nullif(e.value ->> 'cost_item_id', '')::uuid,
		trim(e.value ->> 'name'),
		coalesce(e.value ->> 'cost_type', 'Direct'),
		(e.value ->> 'amount')::numeric,
		e.ordinality::integer
	from jsonb_array_elements(coalesce(p_extras, '[]'::jsonb)) with ordinality as e;

	return v_id;
end;
$$;

revoke all on function public.save_furniture_type(uuid, jsonb, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_furniture_type(uuid, jsonb, jsonb, jsonb, jsonb) to authenticated;
