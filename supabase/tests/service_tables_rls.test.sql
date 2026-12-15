begin;
select plan(12);

select is((select relrowsecurity from pg_class where oid = 'public.notion_oauth_states'::regclass), true, 'OAuth states have RLS');
select is((select relrowsecurity from pg_class where oid = 'public.storage_growth_snapshots'::regclass), true, 'growth snapshots have RLS');
select is((select count(*) from pg_policies where schemaname = 'public' and tablename in ('notion_oauth_states', 'storage_growth_snapshots')), 0::bigint, 'service tables have no client policies');
select ok((select rolbypassrls from pg_roles where rolname = 'service_role'), 'service role bypasses RLS');

-- Transaction-local grants prove RLS still protects both tables if ACLs regress.
grant select, insert on public.notion_oauth_states, public.storage_growth_snapshots to anon, authenticated;

set local role anon;
select is((select count(*) from public.notion_oauth_states), 0::bigint, 'anon sees no OAuth states');
select is((select count(*) from public.storage_growth_snapshots), 0::bigint, 'anon sees no growth snapshots');
select throws_ok($$ insert into public.notion_oauth_states (nonce, owner_id, expires_at) values ('rls-test-nonce-long-enough', '11111111-1111-1111-1111-111111111111', now()) $$, '42501', null, 'anon cannot create OAuth states');
select throws_ok($$ insert into public.storage_growth_snapshots (id, total_snapshot_bytes, archive_count, revision_count) overriding system value values (-1, 0, 0, 0) $$, '42501', null, 'clients cannot create growth snapshots');
reset role;

set local role authenticated;
select is((select count(*) from public.notion_oauth_states), 0::bigint, 'authenticated sees no OAuth states');
select is((select count(*) from public.storage_growth_snapshots), 0::bigint, 'authenticated sees no growth snapshots');
select throws_ok($$ insert into public.notion_oauth_states (nonce, owner_id, expires_at) values ('rls-test-nonce-long-enough', '11111111-1111-1111-1111-111111111111', now()) $$, '42501', null, 'authenticated cannot create OAuth states');
select throws_ok($$ insert into public.storage_growth_snapshots (id, total_snapshot_bytes, archive_count, revision_count) overriding system value values (-1, 0, 0, 0) $$, '42501', null, 'clients cannot create growth snapshots');
reset role;

select * from finish();
rollback;
