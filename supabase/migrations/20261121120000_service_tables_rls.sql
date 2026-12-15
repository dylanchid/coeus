-- Service-only tables: deny all client rows even if grants are added later.
-- service_role retains its BYPASSRLS access; no client policies are intended.
alter table public.notion_oauth_states enable row level security;
alter table public.storage_growth_snapshots enable row level security;
