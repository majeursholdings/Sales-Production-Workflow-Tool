-- ============================================================================
-- Optional 1:1 link between payroll records (public.staff_members) and app
-- accounts (auth.users / public.profiles).
--
--   * Payroll-only workshop staff keep user_id = null.
--   * Linked staff carry user_id -> auth.users(id) with ON DELETE SET NULL.
--   * Partial unique index guarantees at most one active staff record per user
--     while preserving removed (is_active = false) rows in payroll history.
-- ============================================================================

alter table public.staff_members
	add column if not exists user_id uuid references auth.users (id) on delete set null;

comment on column public.staff_members.user_id is
	'Optional link to the staff member''s app login (auth.users / profiles). Null for payroll-only staff.';

create unique index if not exists staff_members_active_user_id_uidx
	on public.staff_members (user_id)
	where is_active = true and user_id is not null;

-- Backfill existing active staff rows whose email already matches an app profile.
update public.staff_members s
set user_id = p.id
from public.profiles p
where s.is_active = true
	and s.user_id is null
	and length(btrim(s.email)) > 0
	and lower(btrim(s.email)) = lower(btrim(p.email))
	and not exists (
		select 1
		from public.staff_members s2
		where s2.is_active = true
			and s2.user_id = p.id
	);
