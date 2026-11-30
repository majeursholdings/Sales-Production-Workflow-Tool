-- ============================================================================
-- Connect remaining settings to Postgres & backend workflows:
--   1. Cost request numbering honors company_settings.cost_request_prefix.
--   2. Trade program tiers (pricing_rules.trade_tiers) automatically drive
--      clients.trade_tier and clients.total_spent from paid invoices (365-day
--      pre-VAT spend), updated live on every payment and tier change.
--   3. In-app notifications table (public.notifications) with per-user RLS
--      and live unread count returned inside public.session_state().
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Cost request numbering: read prefix from company_settings
-- ----------------------------------------------------------------------------
create or replace function public.create_cost_request(p_request jsonb)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
	v_prefix text;
	v_id text;
	v_part_id uuid;
	v_part jsonb;
	v_part_pos bigint;
begin
	select coalesce(nullif(cost_request_prefix, ''), 'CR-') into v_prefix
	from public.company_settings
	where id = 1;
	v_prefix := coalesce(v_prefix, 'CR-');
	v_id := v_prefix || lpad(nextval('public.cost_request_number_seq')::text, 4, '0');

	insert into public.cost_requests (
		id, title, target, new_piece, client_id, client_name, quote_id, quote_number,
		requested_by, requested_by_name, needed_by, size, quantity,
		markup_percent, markup_category, notes
	)
	values (
		v_id,
		p_request ->> 'title',
		coalesce(p_request ->> 'target', 'New piece'),
		coalesce((p_request ->> 'new_piece')::boolean, true),
		(p_request ->> 'client_id')::uuid,
		p_request ->> 'client_name',
		(p_request ->> 'quote_id')::uuid,
		p_request ->> 'quote_number',
		(select auth.uid()),
		p_request ->> 'requested_by_name',
		(p_request ->> 'needed_by')::date,
		coalesce(p_request ->> 'size', ''),
		coalesce((p_request ->> 'quantity')::integer, 1),
		coalesce((p_request ->> 'markup_percent')::numeric, 0),
		coalesce(p_request ->> 'markup_category', ''),
		coalesce(p_request ->> 'notes', '')
	)
	returning id into v_id;

	insert into public.cost_request_images (request_id, position, src, alt)
	select v_id, i.pos - 1, i.img ->> 'src', coalesce(i.img ->> 'alt', '')
	from jsonb_array_elements(coalesce(p_request -> 'images', '[]'::jsonb)) with ordinality as i (img, pos);

	for v_part, v_part_pos in
		select p.part, p.pos
		from jsonb_array_elements(coalesce(p_request -> 'parts', '[]'::jsonb)) with ordinality as p (part, pos)
	loop
		insert into public.cost_request_parts (
			request_id, position, name, sku, use, qty, unit_cost, confidence, kind, note,
			pin_x, pin_y, doubt, asked_to_add,
			suggested_unit_cost, suggested_supplier_id, suggested_lead_days
		)
		values (
			v_id,
			v_part_pos - 1,
			v_part ->> 'name',
			v_part ->> 'sku',
			coalesce(v_part ->> 'use', ''),
			(v_part ->> 'qty')::numeric,
			coalesce((v_part ->> 'unit_cost')::numeric, 0),
			(v_part ->> 'confidence')::smallint,
			coalesce(v_part ->> 'kind', 'stock'),
			v_part ->> 'note',
			(v_part ->> 'pin_x')::numeric,
			(v_part ->> 'pin_y')::numeric,
			v_part ->> 'doubt',
			coalesce((v_part ->> 'asked_to_add')::boolean, false),
			(v_part ->> 'suggested_unit_cost')::numeric,
			v_part ->> 'suggested_supplier_id',
			(v_part ->> 'suggested_lead_days')::integer
		)
		returning id into v_part_id;

		insert into public.cost_request_substitutes (part_id, position, name, sku, qty, unit_cost, why)
		select
			v_part_id,
			s.pos - 1,
			s.sub ->> 'name',
			s.sub ->> 'sku',
			(s.sub ->> 'qty')::numeric,
			(s.sub ->> 'unit_cost')::numeric,
			coalesce(s.sub ->> 'why', '')
		from jsonb_array_elements(coalesce(v_part -> 'substitutes', '[]'::jsonb)) with ordinality as s (sub, pos);
	end loop;

	return v_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2. Trade program tiers & client spend synchronization
-- ----------------------------------------------------------------------------
create or replace function private.recalculate_client_trade_tier(p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_client_type text;
	v_total_spent numeric(14, 2);
	v_spend_365 numeric(14, 2);
	v_tier_name text;
	v_tier_discount numeric;
	v_tier_label text;
	v_cutoff date := (now() at time zone 'Africa/Lagos')::date - 365;
begin
	if p_client_id is null then
		return;
	end if;

	select client_type into v_client_type
	from public.clients
	where id = p_client_id;

	if v_client_type is null then
		return;
	end if;

	select
		coalesce(sum(ip.amount), 0),
		coalesce(sum(
			case
				when ip.paid_on >= v_cutoff
				then round(ip.amount / nullif(1 + i.vat_rate, 0), 2)
				else 0
			end
		), 0)
	into v_total_spent, v_spend_365
	from public.invoices i
	join public.invoice_payments ip on ip.invoice_number = i.number
	where i.client_id = p_client_id;

	if v_client_type = 'Trade' then
		select
			t ->> 'name',
			(t ->> 'discountPercent')::numeric
		into v_tier_name, v_tier_discount
		from public.pricing_rules pr,
			lateral jsonb_array_elements(pr.trade_tiers) as e(t)
		where pr.id = 1
			and v_spend_365 >= (t ->> 'minSpend')::numeric
		order by (t ->> 'minSpend')::numeric desc
		limit 1;

		if v_tier_name is not null and v_tier_discount is not null then
			v_tier_label := v_tier_name || ' · ' || trim(trailing '.' from to_char(v_tier_discount, 'FM999990.99')) || '% off';
		else
			v_tier_label := 'Starter · no discount yet';
		end if;

		update public.clients
		set total_spent = v_total_spent,
			trade_tier = v_tier_label
		where id = p_client_id;
	else
		update public.clients
		set total_spent = v_total_spent,
			trade_tier = ''
		where id = p_client_id;
	end if;
end;
$$;

revoke all on function private.recalculate_client_trade_tier(uuid) from public, anon, authenticated;

create or replace function private.recalculate_all_trade_tiers()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_id uuid;
begin
	for v_id in select id from public.clients loop
		perform private.recalculate_client_trade_tier(v_id);
	end loop;
end;
$$;

revoke all on function private.recalculate_all_trade_tiers() from public, anon, authenticated;

create or replace function private.sync_client_totals_from_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_invoice_number text := coalesce(new.invoice_number, old.invoice_number);
	v_client_id uuid;
begin
	select client_id into v_client_id
	from public.invoices
	where number = v_invoice_number;

	if v_client_id is not null then
		perform private.recalculate_client_trade_tier(v_client_id);
	end if;
	return coalesce(new, old);
end;
$$;

revoke all on function private.sync_client_totals_from_payment() from public, anon, authenticated;

drop trigger if exists invoice_payments_sync_client_totals on public.invoice_payments;
create trigger invoice_payments_sync_client_totals
	after insert or update or delete on public.invoice_payments
	for each row execute function private.sync_client_totals_from_payment();

create or replace function private.sync_trade_tiers_on_rules_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
	if new.trade_tiers is distinct from old.trade_tiers then
		perform private.recalculate_all_trade_tiers();
	end if;
	return new;
end;
$$;

revoke all on function private.sync_trade_tiers_on_rules_update() from public, anon, authenticated;

drop trigger if exists pricing_rules_sync_trade_tiers on public.pricing_rules;
create trigger pricing_rules_sync_trade_tiers
	after update of trade_tiers on public.pricing_rules
	for each row execute function private.sync_trade_tiers_on_rules_update();

-- Backfill existing clients so total_spent and trade_tier match current payments & tiers
select private.recalculate_all_trade_tiers();

-- ----------------------------------------------------------------------------
-- 3. Notifications table (per-user inbox & bell count)
-- ----------------------------------------------------------------------------
create table if not exists public.notifications (
	id uuid primary key default gen_random_uuid(),
	user_id uuid not null references auth.users (id) on delete cascade,
	event_id text not null check (length(trim(event_id)) > 0),
	title text not null check (length(trim(title)) > 0),
	body text not null default '',
	href text not null default '',
	entity_type text not null default '',
	entity_id text not null default '',
	dedupe_key text,
	read_at timestamptz,
	created_at timestamptz not null default now()
);

comment on table public.notifications is 'Per-user in-app notifications driven by profiles.notification_prefs.';

create index if not exists notifications_user_created_idx
	on public.notifications (user_id, created_at desc);

create index if not exists notifications_user_unread_idx
	on public.notifications (user_id)
	where read_at is null;

create unique index if not exists notifications_user_dedupe_uidx
	on public.notifications (user_id, dedupe_key)
	where dedupe_key is not null;

revoke all on public.notifications from public, anon, authenticated;
grant select, update, delete on public.notifications to authenticated;

alter table public.notifications enable row level security;

drop policy if exists "Users can read own notifications" on public.notifications;
create policy "Users can read own notifications"
	on public.notifications for select to authenticated
	using (user_id = (select auth.uid()));

drop policy if exists "Users can update own notifications" on public.notifications;
create policy "Users can update own notifications"
	on public.notifications for update to authenticated
	using (user_id = (select auth.uid()))
	with check (user_id = (select auth.uid()));

drop policy if exists "Users can delete own notifications" on public.notifications;
create policy "Users can delete own notifications"
	on public.notifications for delete to authenticated
	using (user_id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- 4. Return unreadNotificationsCount inside public.session_state()
-- ----------------------------------------------------------------------------
create or replace function public.session_state(p_device_token text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
	v_uid uuid := auth.uid();
	v_sid uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
	v_active boolean;
	v_two_step_email boolean;
	v_full_name text;
	v_email text;
	v_phone text;
	v_role public.app_role;
	v_unread integer := 0;
begin
	if v_uid is null or v_sid is null then
		return jsonb_build_object('live', false);
	end if;

	select p.is_active, p.two_step_email, p.full_name, p.email, p.phone, r.role
	into v_active, v_two_step_email, v_full_name, v_email, v_phone, v_role
	from public.profiles p
	left join public.user_roles r on r.user_id = p.id
	where p.id = v_uid;

	select count(*)::integer into v_unread
	from public.notifications n
	where n.user_id = v_uid and n.read_at is null;

	return jsonb_build_object(
		'live', exists (
			select 1 from auth.sessions s
			where s.id = v_sid
				and s.user_id = v_uid
				and (s.not_after is null or s.not_after > now())
		),
		'active', coalesce(v_active, false),
		'hasApp', exists (
			select 1 from auth.mfa_factors f
			where f.user_id = v_uid and f.factor_type = 'totp' and f.status = 'verified'
		),
		'twoStepEmail', coalesce(v_two_step_email, false),
		'emailPassed', exists (
			select 1 from public.email_mfa_passes m where m.session_id = v_sid
		),
		'accountLocked', exists (
			select 1 from public.login_attempts a
			join auth.users u on lower(u.email) = a.email
			where u.id = v_uid and a.account_locked_at is not null
		),
		'needsPassword', exists (select 1 from public.pending_invites i where i.user_id = v_uid),
		'lockoutReview', exists (select 1 from public.lockout_reviews r where r.user_id = v_uid),
		'trustedDevice', p_device_token is not null and exists (
			select 1 from public.trusted_devices d
			where d.user_id = v_uid
				and d.token_hash = encode(extensions.digest(p_device_token, 'sha256'), 'hex')
				and d.expires_at > now()
		),
		'fullName', v_full_name,
		'email', v_email,
		'phone', v_phone,
		'role', v_role,
		'unreadNotificationsCount', coalesce(v_unread, 0)
	);
end;
$$;

revoke execute on function public.session_state(text) from public, anon;
grant execute on function public.session_state(text) to authenticated;
