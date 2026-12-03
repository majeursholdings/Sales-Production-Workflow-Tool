-- ============================================================================
-- A job card can't be closed (delivery accepted) while its invoice still has a
-- balance. It stays open, so it can still go back for fixes.
-- ============================================================================

-- What's still owed on the invoice for this job card's quote:
-- {"invoice": text | null, "balance": numeric}. No invoice: balance 0.
-- SECURITY DEFINER because Production can't read invoices.
create or replace function private.job_card_balance(p_number text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
	select coalesce(
		(
			select jsonb_build_object(
				'invoice', i.number,
				'balance', greatest(
					i.total - coalesce(
						(select sum(p.amount) from public.invoice_payments p where p.invoice_number = i.number),
						0
					),
					0
				)
			)
			from public.job_cards j
			join public.invoices i on i.quote_id = j.quote_id
			where j.number = p_number
			limit 1
		),
		jsonb_build_object('invoice', null, 'balance', 0)
	);
$$;

revoke all on function private.job_card_balance(text) from public, anon;
-- The guard below runs as the caller. The private schema isn't exposed by the API.
grant execute on function private.job_card_balance(text) to authenticated;

-- For the app: the same answer, for people who can work on job cards.
create or replace function public.job_card_balance_due(p_number text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
	if not (select private.authorize('work_orders.edit_status'))
		and not (select private.authorize('work_orders.view'))
	then
		raise exception 'You don''t have permission to view job cards.' using errcode = '42501';
	end if;
	return private.job_card_balance(p_number);
end;
$$;

revoke all on function public.job_card_balance_due(text) from public, anon;
grant execute on function public.job_card_balance_due(text) to authenticated;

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

drop trigger if exists job_cards_guard_close on public.job_cards;
create trigger job_cards_guard_close
	before update on public.job_cards
	for each row
	execute function private.guard_job_card_close();
