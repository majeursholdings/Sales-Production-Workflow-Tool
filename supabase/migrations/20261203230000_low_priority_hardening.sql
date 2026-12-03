-- ============================================================================
-- Low-priority hardening
--
-- 1. Invoice numbers: deposits recorded in the same minute take turns, so two
--    can't pick the same number and fail.
-- 2. At least one active MD or GM: enforced in the database too, with a lock,
--    so two owners demoting or deactivating each other at once can't both pass.
-- 3. Quote activity and pricing history are recorded under the signed-in
--    person, never someone else.
-- 4. profile_display_names: active accounts only.
-- 5. Cost-request photos: reviewers (materials.edit) and the person who
--    uploaded them.
-- 6. record_po_delivery: locks job card parts before parts (no deadlock).
-- 7. AI agent runs: the person who ran one can only link it to a cost request.
-- 8. A closed job card can't be reopened (its parts were released).
-- ============================================================================

-- 1. Invoice numbers ----------------------------------------------------------
create or replace function public.record_quote_deposit(p_quote_number text, p_version integer, p_amount numeric, p_paid_on date, p_reference text DEFAULT ''::text, p_method text DEFAULT 'transfer'::text, p_actor_name text DEFAULT ''::text, p_actor_role text DEFAULT ''::text, p_prefix text DEFAULT 'MAJ-INV-'::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
	v_quote public.quotes%rowtype;
	v_version_id uuid;
	v_subtotal numeric(14, 2);
	v_total numeric(14, 2);
	v_address text := '';
	v_email text := '';
	v_stamp timestamp := date_trunc('minute', now() at time zone 'Africa/Lagos');
	v_number text;
begin
	if not (select private.authorize('invoices.edit')) then
		raise exception 'You don''t have permission to record payments.' using errcode = '42501';
	end if;
	if p_amount is null or p_amount <= 0 then
		raise exception 'Enter an amount greater than 0.' using errcode = '22023';
	end if;

	select * into v_quote
	from public.quotes
	where quote_number = p_quote_number
	for update;

	if v_quote.id is null then
		raise exception 'Quote % not found.', p_quote_number using errcode = 'P0002';
	end if;
	if v_quote.status not in ('sent', 'expiring') then
		raise exception 'Quote % is not waiting for a deposit.', p_quote_number using errcode = '22023';
	end if;
	if exists (select 1 from public.invoices where quote_id = v_quote.id) then
		raise exception 'Quote % already has an invoice.', p_quote_number using errcode = '23505';
	end if;

	select id into v_version_id
	from public.quote_versions
	where quote_id = v_quote.id and version_number = p_version;

	select coalesce(sum(round(quantity * unit_price, 2)), 0) into v_subtotal
	from public.quote_lines
	where quote_version_id = v_version_id;

	if v_version_id is null or v_subtotal = 0 then
		-- No itemised lines: work back from the quote total.
		v_total := v_quote.total_ngn;
		v_subtotal := round(v_total / (1 + v_quote.vat_rate), 2);
	else
		v_total := round(v_subtotal * (1 + v_quote.vat_rate), 2);
	end if;

	if p_amount > v_total then
		raise exception 'The deposit is more than the invoice total.' using errcode = '22023';
	end if;

	if v_quote.client_id is not null then
		select location, email into v_address, v_email
		from public.clients
		where id = v_quote.client_id;
	end if;

	-- Deposits take turns picking a number, so two in the same minute can't clash.
	perform pg_advisory_xact_lock(hashtext('invoice_numbering'));
	v_number := p_prefix || to_char(v_stamp, 'YYYYMMDD-HH24MI');
	while exists (select 1 from public.invoices where number = v_number) loop
		v_stamp := v_stamp + interval '1 minute';
		v_number := p_prefix || to_char(v_stamp, 'YYYYMMDD-HH24MI');
	end loop;

	insert into public.invoices (
		number, quote_id, quote_number, quote_version, client_id,
		bill_to_name, bill_to_address, bill_to_email,
		vat_rate, deposit_rate, subtotal, total,
		created_by, created_by_name, created_by_role
	) values (
		v_number, v_quote.id, v_quote.quote_number, p_version, v_quote.client_id,
		v_quote.client_name, coalesce(v_address, ''), coalesce(v_email, ''),
		v_quote.vat_rate, v_quote.deposit_rate, v_subtotal, v_total,
		(select auth.uid()), coalesce(p_actor_name, ''), coalesce(p_actor_role, '')
	);

	if v_version_id is not null and v_subtotal > 0 then
		insert into public.invoice_lines (invoice_number, name, description, quantity, unit_price, sort_order)
		select v_number, name, description, quantity, unit_price, sort_order
		from public.quote_lines
		where quote_version_id = v_version_id;
	end if;

	if not exists (select 1 from public.invoice_lines where invoice_number = v_number) then
		insert into public.invoice_lines (invoice_number, name, description, quantity, unit_price)
		values (
			v_number,
			coalesce(nullif(v_quote.items_summary, ''), 'Items on the quote'),
			'As quoted on ' || v_quote.quote_number || ' v' || p_version,
			1,
			v_subtotal
		);
	end if;

	insert into public.invoice_payments (
		invoice_number, kind, amount, paid_on, method, reference, recorded_by, recorded_by_name
	) values (
		v_number,
		'deposit',
		p_amount,
		coalesce(p_paid_on, (now() at time zone 'Africa/Lagos')::date),
		coalesce(p_method, 'transfer'),
		coalesce(p_reference, ''),
		(select auth.uid()),
		coalesce(p_actor_name, '')
	);

	update public.quotes set status = 'paid' where id = v_quote.id;

	return v_number;
end;
$function$;

-- 2. Keep an active MD or GM ------------------------------------------------
create or replace function private.guard_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_user uuid;
	v_losing boolean := false;
begin
	if coalesce(auth.role(), '') <> 'authenticated' then
		return coalesce(new, old);
	end if;

	if tg_table_name = 'user_roles' then
		v_user := old.user_id;
		v_losing := old.role in ('md', 'gm')
			and (tg_op = 'DELETE' or new.role not in ('md', 'gm') or new.user_id <> old.user_id);
	else
		v_user := old.id;
		v_losing := old.is_active and not new.is_active
			and exists (select 1 from public.user_roles where user_id = old.id and role in ('md', 'gm'));
	end if;

	if v_losing then
		-- One change at a time; each then sees the other's committed result.
		perform pg_advisory_xact_lock(hashtext('active_owners'));
		if not exists (
			select 1
			from public.user_roles r
			join public.profiles p on p.id = r.user_id
			where r.role in ('md', 'gm')
				and p.is_active
				and r.user_id <> v_user
		) then
			raise exception 'At least one active Managing Director or General Manager must remain.'
				using errcode = '22023';
		end if;
	end if;
	return coalesce(new, old);
end;
$$;

revoke all on function private.guard_last_owner() from public, anon, authenticated;

drop trigger if exists user_roles_guard_last_owner on public.user_roles;
create trigger user_roles_guard_last_owner
	before update or delete on public.user_roles
	for each row
	execute function private.guard_last_owner();

drop trigger if exists profiles_guard_last_owner on public.profiles;
create trigger profiles_guard_last_owner
	before update of is_active on public.profiles
	for each row
	execute function private.guard_last_owner();

-- 3. Activity is recorded under the person doing it -------------------------
drop policy if exists "Authorized roles can insert quote activity" on public.quote_activity;
create policy "Authorized roles can insert quote activity"
	on public.quote_activity
	for insert
	to authenticated
	with check (
		(
			(select private.authorize('quotes.create'))
			or (select private.authorize('invoices.edit'))
			or (select private.authorize('users.manage'))
		)
		and (actor_id is null or actor_id = (select auth.uid()))
	);

drop policy if exists "Authorized roles can insert pricing history" on public.pricing_history;
create policy "Authorized roles can insert pricing history"
	on public.pricing_history
	for insert
	to authenticated
	with check (
		(
			(select private.authorize('pricing_rules.edit'))
			or (select private.authorize('materials.edit'))
		)
		and (actor_id is null or actor_id = (select auth.uid()))
	);

-- 4. Names for active accounts only -----------------------------------------
create or replace function public.profile_display_names(p_ids uuid[])
returns table (id uuid, full_name text)
language sql
stable
security definer
set search_path = ''
as $$
	select p.id, p.full_name
	from public.profiles p
	where exists (
			select 1 from public.profiles me
			where me.id = (select auth.uid()) and me.is_active
		)
		and p.id = any(p_ids);
$$;

-- 5. Cost-request photos ----------------------------------------------------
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
			-- Reviewers (MD, GM, Procurement). Uploaders: see the policy below.
			(select private.authorize('materials.edit'::public.app_permission))
		else false
	end;
$$;

drop policy if exists "Authorized staff can read project media" on storage.objects;
create policy "Authorized staff can read project media"
	on storage.objects
	for select
	to authenticated
	using (
		bucket_id = 'project-media'
		and (
			private.can_read_project_media(name)
			or (
				(storage.foldername(name))[1] = 'cost-requests'
				and owner_id = (select auth.uid())::text
			)
		)
	);

-- 6. Deliveries lock job card parts first -----------------------------------
create or replace function public.record_po_delivery(
	p_number text,
	p_received jsonb,
	p_delivered_on date,
	p_quality text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_status text;
	v_job_card text;
	v_item record;
	v_line record;
	v_total_received numeric := 0;
	v_jc_line record;
	v_take numeric;
	v_short boolean;
	-- Groups this delivery's receipt rows (one per part)
	v_delivery_id uuid := gen_random_uuid();
begin
	if not private.authorize('purchase_orders.edit') then
		raise exception 'Not allowed to record purchase order deliveries' using errcode = '42501';
	end if;

	if p_received is null or jsonb_typeof(p_received) <> 'object' then
		raise exception 'Delivery quantities must be an object keyed by SKU';
	end if;

	if p_delivered_on is null then
		raise exception 'Delivery date is required';
	end if;

	if p_quality not in ('As ordered', 'Minor issues', 'Rejected some') then
		raise exception 'Invalid delivery quality: %', coalesce(p_quality, 'null');
	end if;

	select status, job_card
	into v_status, v_job_card
	from public.purchase_orders
	where number = p_number
	for update;

	if v_status is null then
		raise exception 'Purchase order % not found', p_number;
	end if;
	if v_status not in ('sent', 'part') then
		raise exception 'Purchase order % is not awaiting delivery', p_number;
	end if;

	-- Same lock order as reserve_job_card_parts and pick_job_card_part: the job
	-- card's part rows before any parts row, so the two can't deadlock.
	if v_job_card is not null then
		perform 1 from public.job_card_parts
		where job_card = v_job_card
		order by sku
		for update;
	end if;

	for v_item in
		select key as sku, value::numeric as qty
		from jsonb_each_text(p_received)
		order by key
	loop
		if v_item.qty < 0 then
			raise exception 'Received quantity for % cannot be negative', v_item.sku;
		end if;
		if v_item.qty = 0 then
			continue;
		end if;

		select ordered, received, unit_cost
		into v_line
		from public.purchase_order_lines
		where po_number = p_number and sku = v_item.sku
		for update;

		if not found then
			raise exception 'Part % is not on purchase order %', v_item.sku, p_number;
		end if;

		if v_line.received + v_item.qty > v_line.ordered then
			raise exception 'Cannot receive % for %: only % still outstanding',
				v_item.qty, v_item.sku, (v_line.ordered - v_line.received);
		end if;

		update public.purchase_order_lines
		set received = received + v_item.qty
		where po_number = p_number and sku = v_item.sku;

		update public.parts
		set in_stock = in_stock + v_item.qty
		where sku = v_item.sku;

		insert into public.purchase_order_receipts (
			delivery_id, po_number, sku, qty, unit_cost, delivered_on, quality, recorded_by
		) values (
			v_delivery_id, p_number, v_item.sku, v_item.qty, v_line.unit_cost,
			p_delivered_on, p_quality, (select auth.uid())
		);

		v_total_received := v_total_received + v_item.qty;
	end loop;

	if v_total_received <= 0 then
		raise exception 'Enter at least one received quantity greater than zero';
	end if;

	v_status := case
		when exists (
			select 1 from public.purchase_order_lines
			where po_number = p_number and received < ordered
		) then 'part'
		else 'received'
	end;

	update public.purchase_orders
	set status = v_status, delivered_on = p_delivered_on, quality = p_quality
	where number = p_number;

	-- If this PO is linked to an open job card, reserve newly available stock for it
	if v_job_card is not null and exists (
		select 1 from public.job_cards where number = v_job_card and not closed
	) then
		for v_jc_line in
			select jp.sku, jp.qty - jp.reserved as need
			from public.job_card_parts jp
			where jp.job_card = v_job_card and not jp.picked and jp.reserved < jp.qty
			order by jp.sku
			for update
		loop
			select greatest(0, least(v_jc_line.need, p.in_stock - p.reserved))
			into v_take
			from public.parts p
			where p.sku = v_jc_line.sku
			for update;

			if coalesce(v_take, 0) > 0 then
				update public.parts set reserved = reserved + v_take where sku = v_jc_line.sku;
				update public.job_card_parts
				set reserved = reserved + v_take
				where job_card = v_job_card and sku = v_jc_line.sku;
			end if;
		end loop;

		v_short := exists (
			select 1 from public.job_card_parts
			where job_card = v_job_card and not picked and reserved < qty
		);

		update public.job_card_steps
		set status = case when v_short then 'blocked' else 'todo' end
		where job_card = v_job_card and step_index = 0 and status in ('todo', 'blocked');
	end if;

	return v_status;
end;
$$;

revoke all on function public.record_po_delivery(text, jsonb, date, text) from public, anon;
grant execute on function public.record_po_delivery(text, jsonb, date, text) to authenticated;

-- 7. AI agent runs ----------------------------------------------------------
create or replace function private.guard_ai_agent_run_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
	if current_user <> 'authenticated' or (select private.authorize('settings.company')) then
		return new;
	end if;
	if (to_jsonb(new) - 'cost_request_id') is distinct from (to_jsonb(old) - 'cost_request_id') then
		raise exception 'Only the cost request link can be changed on an AI agent run.'
			using errcode = '42501';
	end if;
	if old.cost_request_id is not null and new.cost_request_id is distinct from old.cost_request_id then
		raise exception 'This AI agent run is already linked to a cost request.'
			using errcode = '22023';
	end if;
	return new;
end;
$$;

drop trigger if exists ai_agent_runs_guard_update on public.ai_agent_runs;
create trigger ai_agent_runs_guard_update
	before update on public.ai_agent_runs
	for each row
	execute function private.guard_ai_agent_run_update();

-- 8. A closed job card stays closed -----------------------------------------
-- Closing releases its reserved parts; reopening wouldn't take them back, so
-- it isn't allowed (the app never reopens a card). Raise a new card instead.
create or replace function private.guard_job_card_close()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_due jsonb;
begin
	if current_user <> 'authenticated' then
		return new;
	end if;
	if old.closed and not new.closed then
		raise exception 'Job card % is closed and can''t be reopened.', old.number
			using errcode = '22023';
	end if;
	if new.closed and not coalesce(old.closed, false) then
		v_due := private.job_card_balance(new.number);
		if (v_due ->> 'balance')::numeric > 0 then
			raise exception 'Invoice % still has % owed. The job card stays open until it is paid in full.',
				v_due ->> 'invoice', v_due ->> 'balance'
				using errcode = '22023';
		end if;
	end if;
	return new;
end;
$$;
