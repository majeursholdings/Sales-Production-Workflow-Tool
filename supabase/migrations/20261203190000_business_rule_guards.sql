-- ============================================================================
-- Business rules enforced in the database, not only in the app
--
-- Guard triggers below are SECURITY INVOKER and act only when
-- current_user = 'authenticated', i.e. a signed-in person's own statement.
-- Statements run inside SECURITY DEFINER functions (the deposit, delivery,
-- reservation and tier/stat sync functions) run as the function owner, so the
-- guards leave them alone. That is what tells "the system" from "a person".
--
--   1. Quotes: a new quote is always the caller's own; nobody can change who
--      created a quote, or mark one paid (only record_quote_deposit does).
--      Sales/customer care can only edit their own drafts; once sent, they
--      can only cancel. A paid quote's status can't change (it has an
--      invoice). Quotes with no creator are no longer open to everyone.
--      save_builder_quote saves header, version and lines in one transaction.
--   2. Clients: trade tier, total spent, quote count and last activity are
--      kept by triggers only.
--   3. Parts: reserved stock changes only through the job card and delivery
--      functions.
--   4. Invoices: invoices, their lines and payments are written only by
--      record_quote_deposit and record_invoice_payment (now SECURITY DEFINER;
--      both check invoices.edit themselves), so their overpayment and
--      balance checks can't be skipped.
--   5. Purchase orders: created as drafts; only submit_purchase_order sends
--      one (it locks the order, totals its lines, and asks for approval above
--      the limit). Only MD/GM approve, and approved_by is always the approver.
--      Lines change only while the order is a draft.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Quotes
-- ----------------------------------------------------------------------------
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
					and q.created_by = (select auth.uid())
					and q.status = 'draft'
				)
			)
	);
$$;

drop policy if exists "Authorized roles can create quotes" on public.quotes;
create policy "Authorized roles can create quotes"
	on public.quotes for insert to authenticated
	with check (
		(
			(select private.authorize('quotes.create'))
			or (select private.authorize('users.manage'))
		)
		and created_by = (select auth.uid())
	);

drop policy if exists "Owners, Accounting, or quote creators can update quotes" on public.quotes;
create policy "Owners, Accounting, or quote creators can update quotes"
	on public.quotes for update to authenticated
	using (
		(select private.authorize('users.manage'))
		or (select private.authorize('invoices.edit'))
		or (
			(select private.authorize('quotes.create'))
			and created_by = (select auth.uid())
		)
	)
	with check (
		(select private.authorize('users.manage'))
		or (select private.authorize('invoices.edit'))
		or (
			(select private.authorize('quotes.create'))
			and created_by = (select auth.uid())
		)
	);

drop policy if exists "Owners or draft creators can delete quotes" on public.quotes;
create policy "Owners or draft creators can delete quotes"
	on public.quotes for delete to authenticated
	using (
		(select private.authorize('users.manage'))
		or (
			status = 'draft'
			and (select private.authorize('quotes.create'))
			and created_by = (select auth.uid())
		)
	);

create or replace function private.guard_quote_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
	if current_user <> 'authenticated' then
		return new;
	end if;

	if new.created_by is distinct from old.created_by then
		raise exception 'A quote''s creator can''t be changed.' using errcode = '42501';
	end if;
	if new.status = 'paid' and old.status is distinct from 'paid' then
		raise exception 'Record the deposit to mark a quote paid.' using errcode = '42501';
	end if;
	if old.status = 'paid' and new.status is distinct from 'paid' then
		raise exception 'This quote already has a deposit recorded and an invoice issued.'
			using errcode = '42501';
	end if;

	-- Sales and customer care: once a quote has left draft, it can only be cancelled.
	if old.status <> 'draft'
		and not (select private.authorize('users.manage'))
		and not (select private.authorize('invoices.edit'))
	then
		if new.status <> 'cancelled'
			or (to_jsonb(new) - 'status' - 'cancel_reason' - 'updated_at')
				is distinct from (to_jsonb(old) - 'status' - 'cancel_reason' - 'updated_at')
		then
			raise exception 'This quote was already sent and can only be cancelled.'
				using errcode = '42501';
		end if;
	end if;
	return new;
end;
$$;

drop trigger if exists quotes_guard_write on public.quotes;
create trigger quotes_guard_write
	before update on public.quotes
	for each row
	execute function private.guard_quote_write();

-- Saves the quote builder's quote in one transaction: header, version 1 and
-- its lines, then (when sending) the status. p_quote_number updates that
-- draft; otherwise a new quote is created as p_new_number (a 23505 means the
-- number was just taken: try the next one). Runs as the caller, so RLS and the
-- guards above apply. Returns {"id": uuid, "quoteNumber": text}.
create or replace function public.save_builder_quote(
	p_quote_number text,
	p_new_number text,
	p_fields jsonb,
	p_lines jsonb,
	p_sent_line text,
	p_send boolean,
	p_actor_name text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_uid uuid := (select auth.uid());
	v_quote public.quotes%rowtype;
	v_id uuid;
	v_number text;
	v_version_id uuid;
begin
	if not (select private.authorize('quotes.create')) then
		raise exception 'You don''t have permission to create quotes.' using errcode = '42501';
	end if;
	if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
		raise exception 'Add at least one furniture item.' using errcode = '22023';
	end if;

	if p_quote_number is not null then
		select * into v_quote
		from public.quotes
		where quote_number = p_quote_number
		for update;

		if v_quote.id is null then
			raise exception 'The saved draft couldn''t be found.' using errcode = 'P0002';
		end if;
		if v_quote.status <> 'draft' then
			raise exception 'This quote was already sent.' using errcode = '22023';
		end if;
		if v_quote.created_by is distinct from v_uid then
			raise exception 'You can only edit drafts you created.' using errcode = '42501';
		end if;

		update public.quotes set
			client_id = (p_fields ->> 'client_id')::uuid,
			client_name = p_fields ->> 'client_name',
			items_summary = p_fields ->> 'items_summary',
			currency = p_fields ->> 'currency',
			exchange_rate = (p_fields ->> 'exchange_rate')::numeric,
			vat_rate = (p_fields ->> 'vat_rate')::numeric,
			deposit_rate = (p_fields ->> 'deposit_rate')::numeric,
			total_ngn = (p_fields ->> 'total_ngn')::numeric,
			valid_until = (p_fields ->> 'valid_until')::date
		where id = v_quote.id;

		v_id := v_quote.id;
		v_number := v_quote.quote_number;
	else
		insert into public.quotes (
			quote_number, client_id, client_name, items_summary, status, currency,
			exchange_rate, vat_rate, deposit_rate, total_ngn, valid_until,
			created_by, created_by_name
		) values (
			p_new_number,
			(p_fields ->> 'client_id')::uuid,
			p_fields ->> 'client_name',
			p_fields ->> 'items_summary',
			'draft',
			p_fields ->> 'currency',
			(p_fields ->> 'exchange_rate')::numeric,
			(p_fields ->> 'vat_rate')::numeric,
			(p_fields ->> 'deposit_rate')::numeric,
			(p_fields ->> 'total_ngn')::numeric,
			(p_fields ->> 'valid_until')::date,
			v_uid,
			coalesce(p_actor_name, '')
		)
		returning id, quote_number into v_id, v_number;
	end if;

	insert into public.quote_versions (quote_id, version_number, sent_line)
	values (v_id, 1, coalesce(p_sent_line, ''))
	on conflict (quote_id, version_number) do update set sent_line = excluded.sent_line
	returning id into v_version_id;

	delete from public.quote_lines where quote_version_id = v_version_id;
	insert into public.quote_lines (quote_version_id, name, description, quantity, unit_price, sort_order)
	select v_version_id, l.name, coalesce(l.description, ''), l.quantity, l.unit_price, l.sort_order
	from jsonb_to_recordset(p_lines)
		as l(name text, description text, quantity numeric, unit_price numeric, sort_order integer);

	-- Last, so a quote is never "sent" without its lines.
	if p_send then
		update public.quotes set status = 'sent', sent_at = now() where id = v_id;
	end if;

	return jsonb_build_object('id', v_id, 'quoteNumber', v_number);
end;
$$;

revoke all on function public.save_builder_quote(text, text, jsonb, jsonb, text, boolean, text) from public, anon;
grant execute on function public.save_builder_quote(text, text, jsonb, jsonb, text, boolean, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 2. Clients: derived fields belong to the triggers
-- ----------------------------------------------------------------------------
create or replace function private.guard_client_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
	if current_user <> 'authenticated' then
		return new;
	end if;

	if tg_op = 'INSERT' then
		new.total_spent := 0;
		new.quotes_count := 0;
		new.trade_tier := case when new.client_type = 'Trade' then 'Starter · no discount yet' else '' end;
	else
		new.total_spent := old.total_spent;
		new.quotes_count := old.quotes_count;
		new.trade_tier := old.trade_tier;
		new.last_activity_label := old.last_activity_label;
		new.last_activity_at := old.last_activity_at;
	end if;
	return new;
end;
$$;

drop trigger if exists clients_guard_write on public.clients;
create trigger clients_guard_write
	before insert or update on public.clients
	for each row
	execute function private.guard_client_write();

-- ----------------------------------------------------------------------------
-- 3. Parts: reserved stock belongs to the job card and delivery functions
-- ----------------------------------------------------------------------------
create or replace function private.guard_part_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
	if current_user <> 'authenticated' then
		return new;
	end if;

	if tg_op = 'INSERT' then
		new.reserved := 0;
	elsif new.reserved is distinct from old.reserved then
		raise exception 'Reserved stock is managed by job cards.' using errcode = '42501';
	end if;
	return new;
end;
$$;

drop trigger if exists parts_guard_write on public.parts;
create trigger parts_guard_write
	before insert or update on public.parts
	for each row
	execute function private.guard_part_write();

-- ----------------------------------------------------------------------------
-- 4. Invoices: written only through the two payment functions
-- ----------------------------------------------------------------------------
alter function public.record_quote_deposit(text, integer, numeric, date, text, text, text, text, text)
	security definer;
alter function public.record_invoice_payment(text, numeric, date, text, text, text)
	security definer;

revoke insert, update, delete on public.invoices from authenticated;
revoke insert, update, delete on public.invoice_lines from authenticated;
revoke insert, update, delete on public.invoice_payments from authenticated;

-- ----------------------------------------------------------------------------
-- 5. Purchase orders
-- ----------------------------------------------------------------------------
create or replace function private.guard_purchase_order_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
	if current_user <> 'authenticated' then
		return new;
	end if;

	if tg_op = 'INSERT' then
		if new.status <> 'draft' then
			raise exception 'Purchase orders start as drafts.' using errcode = '42501';
		end if;
		new.approved_by := null;
		return new;
	end if;

	if new.status is distinct from old.status then
		if old.status = 'approval' and new.status = 'sent' then
			if (select private.current_user_role()) not in ('md', 'gm') then
				raise exception 'Only the MD or GM can approve a purchase order.'
					using errcode = '42501';
			end if;
			new.approved_by := (select auth.uid());
			return new;
		end if;
		if new.status in ('approval', 'sent', 'part', 'received') then
			raise exception 'Purchase orders are sent and received through their own steps.'
				using errcode = '42501';
		end if;
	end if;

	if new.approved_by is distinct from old.approved_by then
		raise exception 'A purchase order''s approver can''t be changed.' using errcode = '42501';
	end if;
	return new;
end;
$$;

drop trigger if exists purchase_orders_guard_write on public.purchase_orders;
create trigger purchase_orders_guard_write
	before insert or update on public.purchase_orders
	for each row
	execute function private.guard_purchase_order_write();

-- Lines change only while their order is a draft. The share lock waits for a
-- submit_purchase_order in progress, so lines can't slip onto a sent order.
create or replace function private.guard_purchase_order_line_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_status text;
	v_number text := case when tg_op = 'DELETE' then old.po_number else new.po_number end;
begin
	if current_user <> 'authenticated' then
		return case when tg_op = 'DELETE' then old else new end;
	end if;

	select status into v_status
	from public.purchase_orders
	where number = v_number
	for share;

	-- Gone (e.g. a draft being deleted with its lines): nothing to protect.
	if v_status is not null and v_status <> 'draft' then
		raise exception 'This order is no longer a draft, so its lines can''t change.'
			using errcode = '42501';
	end if;
	if tg_op = 'UPDATE' and new.po_number is distinct from old.po_number then
		raise exception 'A line can''t move to another order.' using errcode = '42501';
	end if;
	return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists purchase_order_lines_guard_write on public.purchase_order_lines;
create trigger purchase_order_lines_guard_write
	before insert or update or delete on public.purchase_order_lines
	for each row
	execute function private.guard_purchase_order_line_write();

-- Sends a draft: locks it, totals its lines, and asks for MD/GM approval when
-- the total is over the company's limit. Returns {"status": text, "total": numeric}.
create or replace function public.submit_purchase_order(p_number text, p_expected date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_status text;
	v_total numeric;
	v_lines integer;
	v_limit numeric;
	v_next text;
begin
	if not (select private.authorize('purchase_orders.edit')) then
		raise exception 'You don''t have permission to send purchase orders.' using errcode = '42501';
	end if;

	select status into v_status
	from public.purchase_orders
	where number = p_number
	for update;

	if v_status is null then
		raise exception 'Purchase order not found.' using errcode = 'P0002';
	end if;
	if v_status <> 'draft' then
		raise exception 'Only draft purchase orders can be sent.' using errcode = '22023';
	end if;

	select count(*), coalesce(sum(ordered * unit_cost), 0)
	into v_lines, v_total
	from public.purchase_order_lines
	where po_number = p_number;

	if v_lines = 0 then
		raise exception 'Add at least one part before sending.' using errcode = '22023';
	end if;

	select po_approval_limit into v_limit from public.company_settings order by id limit 1;
	v_next := case when v_total > coalesce(v_limit, 0) then 'approval' else 'sent' end;

	update public.purchase_orders
	set status = v_next,
		expected = coalesce(p_expected, expected),
		approval_requested_at = case when v_next = 'approval' then now() else approval_requested_at end
	where number = p_number;

	return jsonb_build_object('status', v_next, 'total', v_total);
end;
$$;

revoke all on function public.submit_purchase_order(text, date) from public, anon;
grant execute on function public.submit_purchase_order(text, date) to authenticated;
