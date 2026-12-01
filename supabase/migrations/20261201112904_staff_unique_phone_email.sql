-- ============================================================================
-- Prevent duplicate phone numbers or email addresses across active staff.
-- Uses partial unique indexes (is_active = true) so removed staff records stay
-- in payroll/job-card history without blocking re-adding someone to a new team.
-- ============================================================================

create unique index if not exists staff_members_active_email_uidx
	on public.staff_members (lower(btrim(email)))
	where is_active = true and length(btrim(email)) > 0;

create unique index if not exists staff_members_active_phone_uidx
	on public.staff_members (btrim(phone))
	where is_active = true and length(btrim(phone)) > 0;
