-- ============================================================================
-- Machines: prevent duplicate serial numbers across active workshop machines.
-- ============================================================================

create unique index if not exists machines_active_serial_ci_uidx
	on public.machines (lower(btrim(serial_number)))
	where is_archived = false and btrim(serial_number) <> '';
