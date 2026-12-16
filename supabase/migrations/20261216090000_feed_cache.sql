-- Shared L2 RSS feed cache across serverless isolates (F-16).
-- Accessed exclusively by the server via service_role.

create table public.feed_cache (
  feed_key text primary key check (char_length(feed_key) between 1 and 512),
  entry jsonb not null,
  fetched_at bigint not null check (fetched_at >= 0),
  updated_at timestamptz not null default now()
);

create index feed_cache_fetched_at_idx on public.feed_cache (fetched_at);

alter table public.feed_cache enable row level security;
revoke all on public.feed_cache from anon, authenticated;

comment on table public.feed_cache is
  'Shared L2 cache for parsed RSS/Atom feeds so cold serverless isolates avoid re-fetching external publishers.';
