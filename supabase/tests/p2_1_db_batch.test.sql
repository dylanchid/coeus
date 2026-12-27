begin;

select plan(29);

-- ---------------------------------------------------------------------------
-- 1. Indexes (F-47) and redundant index removal
-- ---------------------------------------------------------------------------
select has_index('public', 'notifications', 'notifications_reply_id_idx', 'notifications_reply_id_idx exists');
select has_index('public', 'notifications', 'notifications_actor_id_idx', 'notifications_actor_id_idx exists');
select has_index('public', 'notifications', 'notifications_recipient_unread_idx', 'notifications_recipient_unread_idx exists');
select ok(
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'notifications'
      and indexname = 'notifications_recipient_unread_idx'
      and indexdef ~* 'WHERE \(read_at IS NULL\)'
  ),
  'notifications_recipient_unread_idx is partial (WHERE read_at IS NULL)'
);
select has_index('public', 'archive_operations', 'archive_operations_archive_applied_rev_idx', 'archive_operations_archive_applied_rev_idx exists');
select has_index('public', 'destination_delivery_attempts', 'destination_delivery_attempts_attempted_at_idx', 'destination_delivery_attempts_attempted_at_idx exists');
select has_index('public', 'collection_publication_items', 'collection_publication_items_source_name_idx', 'collection_publication_items_source_name_idx exists');
select ok(
  not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'destinations'
      and indexname = 'destinations_archive_idx'
  ),
  'redundant destinations_archive_idx was dropped'
);

-- Seed users and profiles for RPC, trigger, and EXPLAIN tests
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at)
values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p21_a@example.test', '', now()),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p21_b@example.test', '', now());

select public.save_profile('11111111-1111-1111-1111-111111111111', 'p21alice', 'Alice', '', '', '[]'::jsonb, null, null, '{}'::text[]);
select public.save_profile('22222222-2222-2222-2222-222222222222', 'p21bob', 'Bob', '', '', '[]'::jsonb, null, null, '{}'::text[]);

-- ---------------------------------------------------------------------------
-- 2. snapshot_bytes, 4 MiB ceiling, and archive_storage_stats
-- ---------------------------------------------------------------------------
select public.initialize_archive(
  '11111111-1111-1111-1111-111111111111',
  '{"syncVersion":1,"revision":0,"generatedAt":"2026-12-26T00:00:00.000Z","archive":{"version":1,"items":[{"id":"item-1","title":"Hello","url":"https://example.com/1","collectionIds":["col-1"]},{"id":"item-2","title":"Other","url":"https://example.com/2","collectionIds":[]}],"collections":[{"id":"col-1","name":"Reading List"}],"socialPosts":[]},"entityVersions":{}}'::jsonb
);

select ok(
  (select snapshot_bytes > 0
   from public.archive_revisions r
   join public.archives a on a.id = r.archive_id
   where a.owner_id = '11111111-1111-1111-1111-111111111111' and r.revision = 0),
  'snapshot_bytes is populated automatically on insert'
);

select throws_ok(
  $$ insert into public.archive_revisions (archive_id, revision, parent_revision, snapshot)
     values (
       (select id from public.archives where owner_id = '11111111-1111-1111-1111-111111111111'),
       1, 0,
       jsonb_build_object('pad', repeat('x', 4 * 1024 * 1024 + 64))
     ) $$,
  '23514',
  null,
  'the revision-budget trigger rejects a >4 MiB snapshot'
);

select is(
  (select s.snapshot_bytes
   from public.archive_storage_stats() s
   where s.owner_id = '11111111-1111-1111-1111-111111111111'),
  (select r.snapshot_bytes::bigint
   from public.archive_revisions r
   join public.archives a on a.id = r.archive_id
   where a.owner_id = '11111111-1111-1111-1111-111111111111' and r.revision = 0),
  'archive_storage_stats aggregates snapshot_bytes from archive_revisions'
);

-- ---------------------------------------------------------------------------
-- 3. get_archive_item and get_archive_collection
-- ---------------------------------------------------------------------------
select is(
  public.get_archive_item('11111111-1111-1111-1111-111111111111', 'item-1') ->> 'title',
  'Hello',
  'get_archive_item returns the requested item JSON'
);
select is(
  public.get_archive_item('11111111-1111-1111-1111-111111111111', 'missing-item'),
  null::jsonb,
  'get_archive_item returns null when item does not exist'
);
select is(
  (select jsonb_array_length(items) from public.get_archive_collection('11111111-1111-1111-1111-111111111111', 'col-1')),
  1,
  'get_archive_collection returns collection and only its member items'
);

-- ---------------------------------------------------------------------------
-- 4. count_profile_followers
-- ---------------------------------------------------------------------------
insert into public.profile_follows (follower_id, followee_id)
values ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111');

select is(
  public.count_profile_followers('11111111-1111-1111-1111-111111111111'),
  1::bigint,
  'count_profile_followers returns exact follower count'
);

-- ---------------------------------------------------------------------------
-- 5. Concurrency-safe write RPCs & create_reply trigger consolidation
-- ---------------------------------------------------------------------------
select lives_ok(
  $$ select public.publish_collection(
       '11111111-1111-1111-1111-111111111111',
       (select id from public.archives where owner_id = '11111111-1111-1111-1111-111111111111'),
       'col-1', 'p21-col-1', 'public', 'Reading List', '', '', '',
       '[{"itemLocalId":"item-1","position":0,"title":"Hello","url":"https://example.com/1","sourceName":"Example"}]'::jsonb
     ) $$,
  'publish_collection succeeds'
);

select lives_ok(
  $$ select public.publish_post(
       '11111111-1111-1111-1111-111111111111',
       'item-1', 'public', 'Hello', 'https://example.com/1', 'Example', '', '', ''
     ) $$,
  'publish_post succeeds'
);

select is(
  (select created from public.repost_target(
     '22222222-2222-2222-2222-222222222222',
     'post',
     (select id from public.posts where author_id = '11111111-1111-1111-1111-111111111111' and item_local_id = 'item-1')
   )),
  true,
  'repost_target returns created=true on first call'
);
select is(
  (select created from public.repost_target(
     '22222222-2222-2222-2222-222222222222',
     'post',
     (select id from public.posts where author_id = '11111111-1111-1111-1111-111111111111' and item_local_id = 'item-1')
   )),
  false,
  'repost_target is idempotent and returns created=false on repeat'
);

-- Reply + child reply via create_reply
select lives_ok(
  $$ select public.create_reply(
       '22222222-2222-2222-2222-222222222222',
       'post',
       (select id from public.posts where author_id = '11111111-1111-1111-1111-111111111111' and item_local_id = 'item-1'),
       null,
       'Root reply'
     ) $$,
  'create_reply creates root reply'
);
select lives_ok(
  $$ select public.create_reply(
       '11111111-1111-1111-1111-111111111111',
       'post',
       (select id from public.posts where author_id = '11111111-1111-1111-1111-111111111111' and item_local_id = 'item-1'),
       (select id from public.replies where body = 'Root reply' limit 1),
       'Child reply'
     ) $$,
  'create_reply creates child reply'
);
select is(
  (select thread_root_id from public.replies where body = 'Child reply' limit 1),
  (select id from public.replies where body = 'Root reply' limit 1),
  'child reply inherits thread_root_id from parent'
);
select is(
  (select count(*) from public.notifications
   where recipient_id = '22222222-2222-2222-2222-222222222222'
     and kind = 'reply'),
  1::bigint,
  'parent reply author receives notification from create_reply'
);

-- ---------------------------------------------------------------------------
-- 6. EXPLAIN confirms index usage
-- ---------------------------------------------------------------------------
create function pg_temp.explain_plan(p_sql text)
returns text
language plpgsql
as $$
declare
  v_plan text := '';
  v_line text;
begin
  for v_line in execute 'explain ' || p_sql loop
    v_plan := v_plan || v_line || E'\n';
  end loop;
  return v_plan;
end;
$$;

set local enable_seqscan = off;
select ok(
  pg_temp.explain_plan(
    'select id from public.notifications where recipient_id = ''22222222-2222-2222-2222-222222222222'' and read_at is null order by created_at desc, id desc limit 10'
  ) ~* 'notifications_recipient_unread_idx',
  'EXPLAIN uses partial notifications_recipient_unread_idx'
);
select ok(
  pg_temp.explain_plan(
    'select item_local_id from public.collection_publication_items where source_name = ''Example'''
  ) ~* 'collection_publication_items_source_name_idx',
  'EXPLAIN uses collection_publication_items_source_name_idx'
);
reset enable_seqscan;

-- ---------------------------------------------------------------------------
-- 7. prune_stale_operational_rows
-- ---------------------------------------------------------------------------
insert into public.notion_oauth_states (nonce, owner_id, expires_at)
values ('expired-nonce-123456789012345', '11111111-1111-1111-1111-111111111111', now() - interval '1 hour');

insert into public.feed_cache (feed_key, entry, fetched_at)
values ('old-feed-key', '{}'::jsonb, 1000);

select is(
  (select oauth_states_removed from public.prune_stale_operational_rows(30, 7)),
  1,
  'prune_stale_operational_rows removes expired notion_oauth_states'
);
select is(
  (select count(*) from public.feed_cache where feed_key = 'old-feed-key'),
  0::bigint,
  'prune_stale_operational_rows removes stale feed_cache rows'
);

-- ---------------------------------------------------------------------------
-- 8. Schema & sequence lockdown (F-44, F-46)
-- ---------------------------------------------------------------------------
select is(
  (select count(*) from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'S'
      and (has_sequence_privilege('anon', c.oid, 'select, usage, update')
        or has_sequence_privilege('authenticated', c.oid, 'select, usage, update'))),
  0::bigint,
  'anon and authenticated have no privileges on public sequences'
);

select is(
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (has_function_privilege('anon', p.oid, 'execute')
        or has_function_privilege('authenticated', p.oid, 'execute'))),
  0::bigint,
  'anon and authenticated have no EXECUTE grant on any public function'
);

select * from finish();
rollback;
