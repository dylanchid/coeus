begin;

select plan(4);

select is((select relrowsecurity from pg_class where oid = 'public.feed_cache'::regclass), true, 'feed_cache has RLS enabled');
select is((select count(*) from pg_policies where schemaname = 'public' and tablename = 'feed_cache'), 0::bigint, 'feed_cache has no client policies');

set local role anon;
select throws_ok($$ select * from public.feed_cache $$, '42501', null, 'anon cannot read feed_cache');
reset role;

set local role authenticated;
select throws_ok($$ select * from public.feed_cache $$, '42501', null, 'authenticated cannot read feed_cache');
reset role;

select * from finish();
rollback;
