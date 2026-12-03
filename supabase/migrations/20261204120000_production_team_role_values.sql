-- ============================================================================
-- Production team: new role and permissions
--
-- Added on their own: a new enum value can only be used once it is committed,
-- so the next migration grants and uses them.
--   production_team       workshop staff (carpenters, upholsterers, ...)
--   work_orders.work      see job cards; update those you're assigned to
--   materials.view_stock  stock levels without prices
-- ============================================================================

alter type public.app_role add value if not exists 'production_team';
alter type public.app_permission add value if not exists 'work_orders.work';
alter type public.app_permission add value if not exists 'materials.view_stock';
