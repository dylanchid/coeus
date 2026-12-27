begin;

select plan(11);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at)
values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'prefs-one@example.test', '', now()),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'prefs-two@example.test', '', now());

-- 1. Initialize at base_revision = 0
select results_eq(
  $$ select committed, current_revision from public.commit_preferences_sync(
    '11111111-1111-1111-1111-111111111111',
    0,
    '{"version":1,"theme":"dark"}'::jsonb
  ) $$,
  $$ values (true, 1::bigint) $$,
  'initializes preferences at revision 1'
);

-- 2. Second base_revision = 0 fails with current_revision = 1
select results_eq(
  $$ select committed, current_revision from public.commit_preferences_sync(
    '11111111-1111-1111-1111-111111111111',
    0,
    '{"version":1,"theme":"light"}'::jsonb
  ) $$,
  $$ values (false, 1::bigint) $$,
  'rejects duplicate initialization when row already exists'
);

-- 3. Compare-and-swap from revision 1 -> 2
select results_eq(
  $$ select committed, current_revision from public.commit_preferences_sync(
    '11111111-1111-1111-1111-111111111111',
    1,
    '{"version":1,"theme":"light"}'::jsonb
  ) $$,
  $$ values (true, 2::bigint) $$,
  'advances preferences on matching base_revision'
);

-- 4. Stale base_revision = 1 fails and returns current revision 2
select results_eq(
  $$ select committed, current_revision, prefs->>'theme' from public.commit_preferences_sync(
    '11111111-1111-1111-1111-111111111111',
    1,
    '{"version":1,"theme":"system"}'::jsonb
  ) $$,
  $$ values (false, 2::bigint, 'light'::text) $$,
  'rejects stale base_revision and returns server state'
);

-- 5. Non-existent row with base_revision > 0 returns committed=false, current_revision=0
select results_eq(
  $$ select committed, current_revision from public.commit_preferences_sync(
    '22222222-2222-2222-2222-222222222222',
    1,
    '{"version":1,"theme":"dark"}'::jsonb
  ) $$,
  $$ values (false, 0::bigint) $$,
  'returns current_revision 0 when updating missing row'
);

-- 6. RLS enabled and client roles locked out
select is((select relrowsecurity from pg_class where oid = 'public.user_preferences'::regclass), true, 'user_preferences has RLS enabled');
select is((select count(*) from pg_policies where schemaname = 'public' and tablename = 'user_preferences'), 0::bigint, 'user_preferences has no client policies');

set local role anon;
select throws_ok($$ select * from public.user_preferences $$, '42501', null, 'anon cannot read user_preferences');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
select throws_ok($$ select * from public.user_preferences $$, '42501', null, 'owner cannot read user_preferences directly');

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
select throws_ok($$ select * from public.user_preferences $$, '42501', null, 'other user cannot read user_preferences directly');

select throws_ok(
  $$ select * from public.commit_preferences_sync('22222222-2222-2222-2222-222222222222', 0, '{}'::jsonb) $$,
  '42501',
  'permission denied for function commit_preferences_sync',
  'authenticated clients cannot invoke commit_preferences_sync'
);

select * from finish();
rollback;
