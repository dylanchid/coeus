-- Cloud-synced user preferences. Accessed exclusively through the authenticated
-- Next.js BFF (/api/preferences) using service_role, matching public.archives.

create table public.user_preferences (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  prefs_version integer not null default 1 check (prefs_version = 1),
  revision bigint not null default 1 check (revision >= 1),
  prefs jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_preferences enable row level security;
revoke all on public.user_preferences from anon, authenticated;

comment on table public.user_preferences is
  'Versioned per-user Reader & appearance preferences. Written and read only through the authenticated BFF.';

-- Atomic compare-and-swap commit for user preferences.
-- Pass p_base_revision = 0 when initializing a new account's preferences.
create or replace function public.commit_preferences_sync(
  p_owner_id uuid,
  p_base_revision bigint,
  p_prefs jsonb
)
returns table (
  committed boolean,
  current_revision bigint,
  prefs jsonb,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.user_preferences%rowtype;
begin
  if p_base_revision < 0 then
    raise exception 'base_revision must be non-negative';
  end if;

  if p_base_revision = 0 then
    insert into public.user_preferences (owner_id, revision, prefs)
    values (p_owner_id, 1, p_prefs)
    on conflict (owner_id) do nothing
    returning * into v_row;

    if found then
      return query select true, v_row.revision, v_row.prefs, v_row.updated_at;
      return;
    end if;

    select * into v_row
    from public.user_preferences
    where owner_id = p_owner_id;

    return query select false, v_row.revision, v_row.prefs, v_row.updated_at;
    return;
  end if;

  update public.user_preferences
  set
    revision = public.user_preferences.revision + 1,
    prefs = p_prefs,
    updated_at = now()
  where owner_id = p_owner_id
    and revision = p_base_revision
  returning * into v_row;

  if found then
    return query select true, v_row.revision, v_row.prefs, v_row.updated_at;
    return;
  end if;

  select * into v_row
  from public.user_preferences
  where owner_id = p_owner_id;

  if found then
    return query select false, v_row.revision, v_row.prefs, v_row.updated_at;
    return;
  end if;

  return query select false, 0::bigint, null::jsonb, null::timestamptz;
end;
$$;

revoke execute on function public.commit_preferences_sync(uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.commit_preferences_sync(uuid, bigint, jsonb) to service_role;
