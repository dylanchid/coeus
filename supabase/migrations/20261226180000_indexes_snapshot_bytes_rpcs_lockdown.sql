-- P2.1: Batched DB migration for FK/partial/keyset indexes, snapshot_bytes,
-- reply trigger consolidation, concurrency-safe RPCs, new read/prune RPCs,
-- 4 MiB snapshot ceiling, and sequence/schema lockdown (F-44, F-46, F-47).

-- ---------------------------------------------------------------------------
-- 1. Missing FK, partial, and keyset indexes (F-47) + drop redundant index
-- ---------------------------------------------------------------------------
create index notifications_reply_id_idx
  on public.notifications (reply_id)
  where reply_id is not null;

create index notifications_actor_id_idx
  on public.notifications (actor_id)
  where actor_id is not null;

drop index if exists public.notifications_recipient_unread_idx;
create index notifications_recipient_unread_idx
  on public.notifications (recipient_id, created_at desc, id desc)
  where read_at is null;

create index archive_operations_archive_applied_rev_idx
  on public.archive_operations (archive_id, applied_revision);

create index destination_delivery_attempts_attempted_at_idx
  on public.destination_delivery_attempts (attempted_at);

create index collection_publication_items_source_name_idx
  on public.collection_publication_items (source_name);

-- Redundant: destinations_archive_id_kind_key already indexes (archive_id, kind).
drop index if exists public.destinations_archive_idx;

-- ---------------------------------------------------------------------------
-- 2. snapshot_bytes on archive_revisions + 4 MiB ceiling + archive_storage_stats
-- ---------------------------------------------------------------------------
alter table public.archive_revisions
  add column snapshot_bytes integer;

update public.archive_revisions
  set snapshot_bytes = octet_length(snapshot::text)
  where snapshot_bytes is null;

alter table public.archive_revisions
  alter column snapshot_bytes set not null,
  alter column snapshot_bytes set default 0;

create or replace function public.enforce_archive_revision_budget()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if jsonb_array_length(coalesce(new.snapshot -> 'archive' -> 'items', '[]'::jsonb)) > 5000 then
    raise exception 'archive exceeds the 5000-item budget' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(coalesce(new.snapshot -> 'archive' -> 'collections', '[]'::jsonb)) > 2000 then
    raise exception 'archive exceeds the 2000-collection budget' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(coalesce(new.snapshot -> 'archive' -> 'socialPosts', '[]'::jsonb)) > 5000 then
    raise exception 'archive exceeds the 5000-post budget' using errcode = 'check_violation';
  end if;

  new.snapshot_bytes := octet_length(new.snapshot::text);
  if new.snapshot_bytes > 4 * 1024 * 1024 then
    raise exception 'archive snapshot exceeds the 4 MiB budget' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create or replace function public.archive_storage_stats()
returns table (
  archive_id uuid,
  owner_id uuid,
  current_revision bigint,
  revision_count bigint,
  oldest_revision_at timestamptz,
  snapshot_bytes bigint,
  operation_count bigint,
  content_snapshot_count bigint
)
language sql
security definer
set search_path = ''
as $$
  with rev_stats as (
    select
      r.archive_id,
      count(*)::bigint as revision_count,
      min(r.created_at) as oldest_revision_at,
      coalesce(sum(r.snapshot_bytes), 0)::bigint as snapshot_bytes
    from public.archive_revisions r
    group by r.archive_id
  ),
  op_stats as (
    select
      o.archive_id,
      count(*)::bigint as operation_count
    from public.archive_operations o
    group by o.archive_id
  ),
  cs_stats as (
    select
      s.archive_id,
      count(*)::bigint as content_snapshot_count
    from public.content_snapshots s
    group by s.archive_id
  )
  select
    a.id as archive_id,
    a.owner_id,
    a.current_revision,
    coalesce(rev.revision_count, 0)::bigint as revision_count,
    rev.oldest_revision_at,
    coalesce(rev.snapshot_bytes, 0)::bigint as snapshot_bytes,
    coalesce(op.operation_count, 0)::bigint as operation_count,
    coalesce(cs.content_snapshot_count, 0)::bigint as content_snapshot_count
  from public.archives a
  left join rev_stats rev on rev.archive_id = a.id
  left join op_stats op on op.archive_id = a.id
  left join cs_stats cs on cs.archive_id = a.id;
$$;

-- ---------------------------------------------------------------------------
-- 3. Consolidate create_reply + triggers (avoid 3x target/parent queries)
-- ---------------------------------------------------------------------------
create or replace function public.conversation_target_exists()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'replies'
     and current_setting('app.reply_target_verified', true) = 'on' then
    return new;
  end if;

  if new.target_type = 'collection' then
    if not exists (
      select 1 from public.collection_publications where id = new.target_id
    ) then
      raise exception 'Target collection % does not exist', new.target_id
        using errcode = '23503';
    end if;
  elsif new.target_type = 'post' then
    if not exists (select 1 from public.posts where id = new.target_id) then
      raise exception 'Target post % does not exist', new.target_id
        using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.stamp_reply_thread_root()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.thread_root_id is not null then
    return new;
  end if;

  if new.parent_id is null then
    new.thread_root_id := new.id;
  else
    select thread_root_id into new.thread_root_id
    from public.replies
    where id = new.parent_id;
    if new.thread_root_id is null then
      raise exception 'Parent reply % does not exist or has no thread root', new.parent_id using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.notify_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target_owner_id uuid;
  v_parent_author_id uuid;
begin
  if current_setting('app.reply_notify_precomputed', true) = 'on' then
    v_target_owner_id := nullif(current_setting('app.reply_target_owner_id', true), '')::uuid;
    v_parent_author_id := nullif(current_setting('app.reply_parent_author_id', true), '')::uuid;
  else
    v_target_owner_id := public.notification_target_owner(new.target_type, new.target_id);
    if new.parent_id is not null then
      select author_id into v_parent_author_id
      from public.replies
      where id = new.parent_id;
    end if;
  end if;

  perform public.insert_notification(
    v_target_owner_id,
    new.author_id,
    'reply',
    new.target_type,
    new.target_id,
    new.id
  );

  if new.parent_id is not null
     and v_parent_author_id is not null
     and v_parent_author_id <> coalesce(v_target_owner_id, '00000000-0000-0000-0000-000000000000'::uuid) then
    perform public.insert_notification(
      v_parent_author_id,
      new.author_id,
      'reply',
      new.target_type,
      new.target_id,
      new.id
    );
  end if;
  return new;
end;
$$;

create or replace function public.create_reply(
  p_author_id uuid,
  p_target_type public.target_type,
  p_target_id uuid,
  p_parent_id uuid,
  p_body text
)
returns table (
  reply_id uuid,
  visibility public.visibility,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_visibility public.visibility;
  v_target_owner_id uuid;
  v_parent_target_type public.target_type;
  v_parent_target_id uuid;
  v_parent_author_id uuid;
  v_thread_root_id uuid;
  v_id uuid;
  v_created_at timestamptz;
begin
  perform public.require_profile(p_author_id);

  if p_parent_id is not null then
    select replies.target_type, replies.target_id, replies.thread_root_id, replies.author_id
      into v_parent_target_type, v_parent_target_id, v_thread_root_id, v_parent_author_id
    from public.replies
    where replies.id = p_parent_id;
    if v_parent_target_type is null then
      raise exception 'Parent reply % does not exist', p_parent_id using errcode = 'P0001';
    end if;
    if v_parent_target_type <> p_target_type or v_parent_target_id <> p_target_id then
      raise exception 'Parent reply is on a different target' using errcode = 'P0001';
    end if;
  end if;

  if p_target_type = 'collection' then
    select c.visibility, c.owner_id
      into v_visibility, v_target_owner_id
    from public.collection_publications c
    where c.id = p_target_id and c.unpublished_at is null;
  elsif p_target_type = 'post' then
    select p.visibility, p.author_id
      into v_visibility, v_target_owner_id
    from public.posts p
    where p.id = p_target_id;
  end if;

  if v_visibility is null then
    raise exception 'Target % does not exist', p_target_id using errcode = '23503';
  end if;

  v_id := gen_random_uuid();
  if v_thread_root_id is null then
    v_thread_root_id := v_id;
  end if;

  perform set_config('app.reply_target_verified', 'on', true);
  perform set_config('app.reply_notify_precomputed', 'on', true);
  perform set_config('app.reply_target_owner_id', coalesce(v_target_owner_id::text, ''), true);
  perform set_config('app.reply_parent_author_id', coalesce(v_parent_author_id::text, ''), true);

  insert into public.replies (
    id, author_id, target_type, target_id, parent_id, thread_root_id, body, visibility
  )
  values (
    v_id, p_author_id, p_target_type, p_target_id, p_parent_id, v_thread_root_id, p_body, v_visibility
  )
  returning replies.created_at into v_created_at;

  perform set_config('app.reply_target_verified', '', true);
  perform set_config('app.reply_notify_precomputed', '', true);
  perform set_config('app.reply_target_owner_id', '', true);
  perform set_config('app.reply_parent_author_id', '', true);

  return query select v_id, v_visibility, v_created_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Concurrency-safe write RPCs (repost_target, publish_collection,
--    publish_post, save_profile)
-- ---------------------------------------------------------------------------
create or replace function public.repost_target(
  p_actor_id uuid,
  p_target_type public.target_type,
  p_target_id uuid
)
returns table (repost_id uuid, created_at timestamptz, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_created_at timestamptz;
  v_created boolean := false;
begin
  perform public.require_profile(p_actor_id);

  insert into public.reposts (actor_id, target_type, target_id)
  values (p_actor_id, p_target_type, p_target_id)
  on conflict (actor_id, target_type, target_id) do nothing
  returning reposts.id, reposts.created_at into v_id, v_created_at;

  if v_id is not null then
    v_created := true;
  else
    select reposts.id, reposts.created_at into v_id, v_created_at
    from public.reposts
    where reposts.actor_id = p_actor_id
      and reposts.target_type = p_target_type
      and reposts.target_id = p_target_id;
    v_created := false;
  end if;

  return query select v_id, v_created_at, v_created;
end;
$$;

create or replace function public.publish_collection(
  p_owner_id uuid,
  p_archive_id uuid,
  p_collection_local_id text,
  p_slug text,
  p_visibility public.visibility,
  p_name text,
  p_description text,
  p_curator_note text,
  p_attribution text,
  p_items jsonb
)
returns table (
  publication_id uuid,
  slug text,
  visibility public.visibility,
  published_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_archive_owner uuid;
  v_publication_id uuid;
begin
  select owner_id into v_archive_owner from public.archives where id = p_archive_id;
  if v_archive_owner is null or v_archive_owner <> p_owner_id then
    raise exception 'Archive not found for owner';
  end if;

  insert into public.collection_publications (
    archive_id, collection_local_id, slug, visibility, name, description, curator_note, attribution, owner_id
  ) values (
    p_archive_id, p_collection_local_id, p_slug, p_visibility, p_name, p_description, p_curator_note, p_attribution, p_owner_id
  )
  on conflict (archive_id, collection_local_id) do update set
    visibility = excluded.visibility,
    name = excluded.name,
    description = excluded.description,
    curator_note = excluded.curator_note,
    attribution = excluded.attribution,
    unpublished_at = null,
    updated_at = now()
  returning id into v_publication_id;

  delete from public.collection_publication_items where collection_publication_items.publication_id = v_publication_id;
  insert into public.collection_publication_items (
    publication_id, item_local_id, position, title, url, source_name, author, excerpt, curator_comment
  )
  select
    v_publication_id,
    entry ->> 'itemLocalId',
    (entry ->> 'position')::integer,
    entry ->> 'title',
    entry ->> 'url',
    coalesce(entry ->> 'sourceName', ''),
    coalesce(entry ->> 'author', ''),
    coalesce(entry ->> 'excerpt', ''),
    coalesce(entry ->> 'curatorComment', '')
  from jsonb_array_elements(p_items) as entry;

  return query
  select collection_publications.id, collection_publications.slug, collection_publications.visibility,
         collection_publications.published_at, collection_publications.updated_at
  from public.collection_publications
  where collection_publications.id = v_publication_id;
end;
$$;

create or replace function public.publish_post(
  p_owner_id uuid,
  p_item_local_id text,
  p_visibility public.visibility,
  p_title text,
  p_url text,
  p_source_name text,
  p_author text,
  p_excerpt text,
  p_commentary text
)
returns table (
  post_id uuid,
  item_local_id text,
  visibility public.visibility,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_id uuid;
begin
  if not exists (select 1 from public.profiles where profiles.id = p_owner_id) then
    raise exception 'Profile not found for owner';
  end if;

  insert into public.posts (
    author_id, item_local_id, title, url, source_name, author, excerpt, commentary, visibility
  ) values (
    p_owner_id, p_item_local_id, p_title, p_url,
    coalesce(p_source_name, ''), coalesce(p_author, ''),
    coalesce(p_excerpt, ''), coalesce(p_commentary, ''), p_visibility
  )
  on conflict on constraint posts_author_id_item_local_id_key do update set
    title = excluded.title,
    url = excluded.url,
    source_name = excluded.source_name,
    author = excluded.author,
    excerpt = excluded.excerpt,
    commentary = excluded.commentary,
    visibility = excluded.visibility,
    updated_at = now()
  returning id into v_post_id;

  return query
  select posts.id, posts.item_local_id, posts.visibility, posts.created_at, posts.updated_at
  from public.posts
  where posts.id = v_post_id;
end;
$$;

create or replace function public.save_profile(
  p_id uuid, p_handle text, p_display_name text, p_bio text, p_location text,
  p_links jsonb, p_avatar_url text, p_cover_url text, p_pinned_collection_slugs text[]
) returns public.profiles language plpgsql security definer set search_path = '' as $$
declare v_old text; v_oldest timestamptz; v_count integer; v_row public.profiles;
begin
  select handle into v_old from public.profiles where id = p_id for update;
  if not found then
    insert into public.profiles (id,handle,display_name,bio,location,links,avatar_url,cover_url,pinned_collection_slugs)
    values (p_id,p_handle,p_display_name,p_bio,p_location,p_links,p_avatar_url,p_cover_url,p_pinned_collection_slugs)
    on conflict (id) do nothing
    returning * into v_row;
    if v_row.id is not null then
      return v_row;
    end if;
    select handle into v_old from public.profiles where id = p_id for update;
  end if;
  if v_old <> p_handle then
    select count(*), min(released_at) into v_count,v_oldest from public.handle_history
      where profile_id=p_id and released_at >= now() - interval '365 days';
    if v_count >= 3 then raise exception 'Handle change rate limited until %', v_oldest + interval '365 days' using errcode='HCR01'; end if;
    if not public.handle_available(p_handle,p_id) then
      if exists(select 1 from public.profiles where handle=p_handle) then raise exception 'Handle % is taken',p_handle using errcode='23505';
      else raise exception 'Handle % is quarantined',p_handle using errcode='HQ001'; end if;
    end if;
    insert into public.handle_history(old_handle,profile_id,released_at) values(v_old,p_id,now())
      on conflict(old_handle) do update set profile_id=excluded.profile_id,released_at=excluded.released_at;
    delete from public.handle_history where old_handle=p_handle;
    perform set_config('app.allow_handle_change','on',true);
  end if;
  update public.profiles set handle=p_handle,display_name=p_display_name,bio=p_bio,location=p_location,links=p_links,
    avatar_url=p_avatar_url,cover_url=p_cover_url,pinned_collection_slugs=p_pinned_collection_slugs where id=p_id returning * into v_row;
  return v_row;
end; $$;

-- ---------------------------------------------------------------------------
-- 5. New RPCs: count_profile_followers, get_archive_item,
--    get_archive_collection, prune_stale_operational_rows
-- ---------------------------------------------------------------------------
create or replace function public.count_profile_followers(p_profile_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::bigint
  from public.profile_follows
  where followee_id = p_profile_id;
$$;

create or replace function public.get_archive_item(
  p_owner_id uuid,
  p_item_local_id text
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select elem
  from public.archives a
  join public.archive_revisions r
    on r.archive_id = a.id
   and r.revision = a.current_revision
  cross join lateral jsonb_array_elements(coalesce(r.snapshot -> 'archive' -> 'items', '[]'::jsonb)) as elem
  where a.owner_id = p_owner_id
    and elem ->> 'id' = p_item_local_id
  limit 1;
$$;

create or replace function public.get_archive_collection(
  p_owner_id uuid,
  p_collection_local_id text
)
returns table (
  archive_id uuid,
  collection jsonb,
  items jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    a.id as archive_id,
    col as collection,
    coalesce(
      (
        select jsonb_agg(item)
        from jsonb_array_elements(coalesce(r.snapshot -> 'archive' -> 'items', '[]'::jsonb)) as item
        where (item -> 'collectionIds') ? p_collection_local_id
      ),
      '[]'::jsonb
    ) as items
  from public.archives a
  join public.archive_revisions r
    on r.archive_id = a.id
   and r.revision = a.current_revision
  cross join lateral jsonb_array_elements(coalesce(r.snapshot -> 'archive' -> 'collections', '[]'::jsonb)) as col
  where a.owner_id = p_owner_id
    and col ->> 'id' = p_collection_local_id
  limit 1;
$$;

create or replace function public.prune_stale_operational_rows(
  p_attempts_days integer default 30,
  p_feed_cache_days integer default 7
)
returns table (
  delivery_attempts_removed integer,
  oauth_states_removed integer,
  feed_cache_removed integer,
  sync_rate_removed integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempts integer;
  v_oauth integer;
  v_feed_cache integer;
  v_sync_rate integer;
  v_feed_cutoff_ms bigint;
begin
  with removed as (
    delete from public.destination_delivery_attempts
    where attempted_at < now() - make_interval(days => greatest(p_attempts_days, 1))
    returning 1
  )
  select count(*)::integer into v_attempts from removed;

  with removed as (
    delete from public.notion_oauth_states
    where expires_at <= now()
    returning 1
  )
  select count(*)::integer into v_oauth from removed;

  v_feed_cutoff_ms := (extract(epoch from now() - make_interval(days => greatest(p_feed_cache_days, 1))) * 1000)::bigint;
  with removed as (
    delete from public.feed_cache
    where fetched_at < v_feed_cutoff_ms
    returning 1
  )
  select count(*)::integer into v_feed_cache from removed;

  with removed as (
    delete from public.archive_sync_rate
    where window_started_at < now() - interval '1 day'
    returning 1
  )
  select count(*)::integer into v_sync_rate from removed;

  return query select v_attempts, v_oauth, v_feed_cache, v_sync_rate;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Sequence lockdown & RPC grants (F-44, F-46)
-- ---------------------------------------------------------------------------
revoke all privileges on all sequences in schema public from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all privileges on sequences from public, anon, authenticated;

revoke all on function public.count_profile_followers(uuid) from public, anon, authenticated;
revoke all on function public.get_archive_item(uuid, text) from public, anon, authenticated;
revoke all on function public.get_archive_collection(uuid, text) from public, anon, authenticated;
revoke all on function public.prune_stale_operational_rows(integer, integer) from public, anon, authenticated;

grant execute on function public.count_profile_followers(uuid) to service_role;
grant execute on function public.get_archive_item(uuid, text) to service_role;
grant execute on function public.get_archive_collection(uuid, text) to service_role;
grant execute on function public.prune_stale_operational_rows(integer, integer) to service_role;
