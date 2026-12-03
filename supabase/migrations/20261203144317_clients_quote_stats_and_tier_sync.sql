-- ============================================================================
-- Clients: keep quotes_count, last_activity_label, last_activity_at in sync
-- with public.quotes, and recalculate trade_tier when client_type changes
-- ============================================================================

create or replace function private.refresh_client_quote_stats(p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
	v_count integer;
	v_latest record;
	v_label text;
begin
	if p_client_id is null then
		return;
	end if;

	select count(*)
	into v_count
	from public.quotes
	where client_id = p_client_id;

	select quote_number, status, greatest(updated_at, created_at) as activity_at
	into v_latest
	from public.quotes
	where client_id = p_client_id
	order by greatest(updated_at, created_at) desc, created_at desc
	limit 1;

	if coalesce(v_count, 0) = 0 or v_latest.quote_number is null then
		v_label := 'No quotes yet';
	else
		v_label := v_latest.quote_number || ' · ' || replace(v_latest.status, '_', ' ');
	end if;

	update public.clients
	set quotes_count = coalesce(v_count, 0),
		last_activity_label = v_label,
		last_activity_at = coalesce(v_latest.activity_at, created_at)
	where id = p_client_id;
end;
$$;

revoke all on function private.refresh_client_quote_stats(uuid) from public, anon, authenticated;

create or replace function private.sync_client_stats_from_quote()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
	if tg_op in ('INSERT', 'UPDATE') and new.client_id is not null then
		perform private.refresh_client_quote_stats(new.client_id);
	end if;
	if tg_op in ('UPDATE', 'DELETE') and old.client_id is not null
		and (tg_op = 'DELETE' or old.client_id is distinct from new.client_id)
	then
		perform private.refresh_client_quote_stats(old.client_id);
	end if;
	return null;
end;
$$;

revoke all on function private.sync_client_stats_from_quote() from public, anon, authenticated;

drop trigger if exists quotes_sync_client_stats on public.quotes;
create trigger quotes_sync_client_stats
	after insert or delete or update of client_id, status, quote_number, updated_at
	on public.quotes
	for each row
	execute function private.sync_client_stats_from_quote();

-- Recalculate trade_tier automatically whenever Individual <-> Trade changes
create or replace function private.sync_client_tier_on_type_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
	perform private.recalculate_client_trade_tier(new.id);
	return null;
end;
$$;

revoke all on function private.sync_client_tier_on_type_change() from public, anon, authenticated;

drop trigger if exists clients_sync_tier_on_type_change on public.clients;
create trigger clients_sync_tier_on_type_change
	after update of client_type on public.clients
	for each row
	when (new.client_type is distinct from old.client_type)
	execute function private.sync_client_tier_on_type_change();

-- Backfill existing clients so quote counts and activity labels are accurate immediately
do $$
declare
	v_id uuid;
begin
	for v_id in select id from public.clients loop
		perform private.refresh_client_quote_stats(v_id);
		perform private.recalculate_client_trade_tier(v_id);
	end loop;
end;
$$;
