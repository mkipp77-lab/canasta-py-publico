-- CanastaPY schema — RLS deny-by-default; public reads via SECURITY DEFINER RPCs only.
-- Apply in Supabase SQL editor.

create extension if not exists "pgcrypto";

create table if not exists public.stores (
  id text primary key,
  name text not null,
  base_url text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  brand text,
  size_label text,
  category text,
  search_text text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists products_search_text_idx
  on public.products (search_text);

create table if not exists public.raw_products (
  id uuid primary key default gen_random_uuid(),
  store_id text not null references public.stores (id) on delete cascade,
  external_id text not null,
  name text not null,
  price_gs integer not null check (price_gs >= 0),
  currency text not null default 'PYG',
  url text not null,
  in_stock boolean,
  scraped_at timestamptz not null default now(),
  unique (store_id, external_id)
);

create index if not exists raw_products_store_scraped_idx
  on public.raw_products (store_id, scraped_at desc);

create table if not exists public.product_matches (
  product_id uuid not null references public.products (id) on delete cascade,
  raw_product_id uuid not null references public.raw_products (id) on delete cascade,
  confidence real not null default 1.0 check (confidence >= 0 and confidence <= 1),
  primary key (product_id, raw_product_id)
);

create table if not exists public.price_history (
  id bigserial primary key,
  raw_product_id uuid not null references public.raw_products (id) on delete cascade,
  price_gs integer not null check (price_gs >= 0),
  recorded_at timestamptz not null default now()
);

create index if not exists price_history_raw_recorded_idx
  on public.price_history (raw_product_id, recorded_at desc);

-- Daily best price per product/store/day (feeds the "Estadística" tab).
create table if not exists public.daily_prices (
  day date not null,
  product_id uuid not null references public.products (id) on delete cascade,
  store_id text not null references public.stores (id) on delete cascade,
  price_gs integer not null check (price_gs >= 0),
  recorded_at timestamptz not null default now(),
  primary key (day, product_id, store_id)
);

create index if not exists daily_prices_day_idx on public.daily_prices (day);
create index if not exists daily_prices_product_day_idx on public.daily_prices (product_id, day);

create table if not exists public.ingest_runs (
  id bigserial primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  detail jsonb not null default '{}'::jsonb
);

create or replace view public.v_price_comparison as
select
  p.id as product_id,
  p.slug,
  p.name,
  p.brand,
  p.size_label,
  p.category,
  s.id as store_id,
  s.name as store_name,
  rp.price_gs,
  rp.url as product_url,
  rp.in_stock,
  rp.scraped_at
from public.products p
join public.product_matches pm on pm.product_id = p.id
join public.raw_products rp on rp.id = pm.raw_product_id
join public.stores s on s.id = rp.store_id
where s.active = true;

insert into public.stores (id, name, base_url) values
  ('superseis', 'Superseis', 'https://www.superseis.com.py'),
  ('stock', 'Stock', 'https://stock.com.py'),
  ('casarica', 'Casa Rica', 'https://www.casarica.com.py'),
  ('fortis', 'Fortis', 'https://www.fortis.com.py'),
  ('arete', 'Areté', 'https://www.arete.com.py'),
  ('sancayetano', 'San Cayetano', 'https://www.sancayetano.com.py'),
  ('supermas', 'Supermas', 'https://www.supermas.com.py'),
  ('losjardines', 'Los Jardines', 'https://www.losjardinesonline.com.py'),
  ('biggie', 'Biggie', 'https://biggie.com.py'),
  ('salemma', 'Salemma', 'https://salemmaonline.com.py')
on conflict (id) do update set
  name = excluded.name,
  base_url = excluded.base_url;

alter table public.stores enable row level security;
alter table public.products enable row level security;
alter table public.raw_products enable row level security;
alter table public.product_matches enable row level security;
alter table public.price_history enable row level security;
alter table public.daily_prices enable row level security;
alter table public.ingest_runs enable row level security;

drop policy if exists stores_public_read on public.stores;
drop policy if exists products_public_read on public.products;
drop policy if exists raw_deny_all on public.raw_products;
drop policy if exists matches_deny_all on public.product_matches;
drop policy if exists history_deny_all on public.price_history;
drop policy if exists daily_prices_deny_all on public.daily_prices;
drop policy if exists ingest_deny_all on public.ingest_runs;

create policy stores_public_read on public.stores
  for select to anon, authenticated
  using (active = true);

create policy products_public_read on public.products
  for select to anon, authenticated
  using (true);

-- No direct anon access to price rows / matches / history / ingest.
create policy raw_deny_all on public.raw_products
  for all to anon, authenticated
  using (false) with check (false);

create policy matches_deny_all on public.product_matches
  for all to anon, authenticated
  using (false) with check (false);

create policy history_deny_all on public.price_history
  for all to anon, authenticated
  using (false) with check (false);

create policy daily_prices_deny_all on public.daily_prices
  for all to anon, authenticated
  using (false) with check (false);

create policy ingest_deny_all on public.ingest_runs
  for all to anon, authenticated
  using (false) with check (false);

create or replace function public.search_prices(p_query text, p_limit int default 20)
returns table (
  product_id uuid,
  slug text,
  name text,
  brand text,
  size_label text,
  category text,
  store_id text,
  store_name text,
  price_gs integer,
  product_url text,
  in_stock boolean,
  scraped_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with q as (
    select trim(p_query) as term,
           least(greatest(coalesce(p_limit, 20), 1), 50) as lim
  )
  select
    v.product_id, v.slug, v.name, v.brand, v.size_label, v.category,
    v.store_id, v.store_name, v.price_gs, v.product_url, v.in_stock, v.scraped_at
  from public.v_price_comparison v
  join public.products p on p.id = v.product_id
  cross join q
  where length(q.term) >= 2
    and (
      p.search_text ilike '%' || lower(q.term) || '%'
      or v.name ilike '%' || q.term || '%'
      or coalesce(v.brand, '') ilike '%' || q.term || '%'
    )
  order by v.name, v.price_gs
  limit (select lim from q);
$$;

create or replace function public.get_product_prices(p_slug text)
returns table (
  product_id uuid,
  slug text,
  name text,
  brand text,
  size_label text,
  category text,
  store_id text,
  store_name text,
  price_gs integer,
  product_url text,
  in_stock boolean,
  scraped_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    v.product_id, v.slug, v.name, v.brand, v.size_label, v.category,
    v.store_id, v.store_name, v.price_gs, v.product_url, v.in_stock, v.scraped_at
  from public.v_price_comparison v
  where v.slug = left(trim(p_slug), 120)
  order by v.price_gs;
$$;

create or replace function public.compare_basket(p_slugs text[])
returns table (
  store_id text,
  store_name text,
  total_gs bigint,
  missing_count int,
  lines jsonb
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  clean text[];
begin
  select coalesce(array_agg(distinct left(s, 120)), '{}') into clean
  from unnest(p_slugs) as s
  where s is not null and length(trim(s)) between 1 and 120;

  if coalesce(array_length(clean, 1), 0) = 0 or coalesce(array_length(clean, 1), 0) > 40 then
    return;
  end if;

  return query
  with wanted as (
    select unnest(clean) as slug
  ),
  priced as (
    select
      w.slug,
      v.store_id,
      v.store_name,
      v.name,
      v.price_gs,
      v.product_url,
      row_number() over (partition by w.slug, v.store_id order by v.price_gs) as rn
    from wanted w
    left join public.v_price_comparison v on v.slug = w.slug
  ),
  best as (
    select * from priced where store_id is null or rn = 1
  ),
  active_stores as (
    select s.id as store_id, s.name as store_name
    from public.stores s
    where s.active
  )
  select
    st.store_id,
    st.store_name,
    coalesce(sum(b.price_gs) filter (where b.price_gs is not null), 0)::bigint as total_gs,
    (count(*) filter (where b.price_gs is null))::int as missing_count,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'slug', w.slug,
          'name', b.name,
          'price_gs', b.price_gs,
          'product_url', b.product_url
        )
        order by w.slug
      ),
      '[]'::jsonb
    ) as lines
  from active_stores st
  cross join wanted w
  left join best b on b.slug = w.slug and b.store_id = st.store_id
  group by st.store_id, st.store_name
  order by missing_count asc, total_gs asc;
end;
$$;

create or replace function public.list_featured(p_limit int default 12)
returns table (
  product_id uuid,
  slug text,
  name text,
  brand text,
  size_label text,
  category text,
  best_price_gs integer,
  worst_price_gs integer,
  store_count bigint,
  scraped_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    v.product_id,
    v.slug,
    v.name,
    v.brand,
    v.size_label,
    v.category,
    min(v.price_gs)::integer as best_price_gs,
    max(v.price_gs)::integer as worst_price_gs,
    count(distinct v.store_id) as store_count,
    max(v.scraped_at) as scraped_at
  from public.v_price_comparison v
  group by v.product_id, v.slug, v.name, v.brand, v.size_label, v.category
  having count(distinct v.store_id) >= 1
  order by (max(v.price_gs) - min(v.price_gs)) desc nulls last, v.name
  limit least(greatest(coalesce(p_limit, 12), 1), 40);
$$;

revoke all on function public.search_prices(text, int) from public;
revoke all on function public.get_product_prices(text) from public;
revoke all on function public.compare_basket(text[]) from public;
revoke all on function public.list_featured(int) from public;

grant execute on function public.search_prices(text, int) to anon, authenticated;
grant execute on function public.get_product_prices(text) to anon, authenticated;
grant execute on function public.compare_basket(text[]) to anon, authenticated;
grant execute on function public.list_featured(int) to anon, authenticated;

-- Cheapest price + cheapest store per product per day (Estadística tab).
-- Historical days come from daily_prices snapshots. "Today" prefers live
-- v_price_comparison so Estadística agrees with the product detail page after
-- ingest, even before the next dedicated snapshot cron.
-- updated_at: max(scraped_at) from live matches when the day is today and
-- live data exists; otherwise the snapshot day (Asunción midnight).
drop function if exists public.get_canasta_trends(int);
create or replace function public.get_canasta_trends(p_days int default 30)
returns table (
  slug text,
  name text,
  brand text,
  size_label text,
  category text,
  day date,
  best_price_gs integer,
  best_store_id text,
  best_store_name text,
  store_count int,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with span as (
    select least(greatest(coalesce(p_days, 30), 1), 365) as d
  ),
  today as (
    select (now() at time zone 'America/Asuncion')::date as d
  ),
  live_today as (
    select
      v.product_id,
      t.d as day,
      v.store_id,
      min(v.price_gs)::integer as price_gs
    from public.v_price_comparison v
    cross join today t
    where v.in_stock is distinct from false
    group by v.product_id, t.d, v.store_id
  ),
  product_live as (
    select
      v.product_id,
      max(v.scraped_at) as scraped_at
    from public.v_price_comparison v
    where v.in_stock is distinct from false
    group by v.product_id
  ),
  hist as (
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    cross join span
    cross join today t
    where dp.day >= t.d - span.d
      and dp.day < t.d
  ),
  today_prices as (
    select product_id, day, store_id, price_gs from live_today
    union all
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    cross join today t
    where dp.day = t.d
      and not exists (
        select 1 from live_today lt where lt.product_id = dp.product_id
      )
  ),
  combined as (
    select * from hist
    union all
    select * from today_prices
  ),
  daily as (
    select
      c.product_id,
      c.day,
      c.store_id,
      c.price_gs,
      row_number() over (
        partition by c.product_id, c.day
        order by c.price_gs asc, c.store_id
      ) as rn,
      count(*) over (partition by c.product_id, c.day) as store_count
    from combined c
  )
  select
    p.slug, p.name, p.brand, p.size_label, p.category,
    d.day,
    d.price_gs as best_price_gs,
    d.store_id as best_store_id,
    s.name as best_store_name,
    d.store_count::int,
    case
      when d.day = t.d and pl.scraped_at is not null then pl.scraped_at
      else (d.day::timestamp at time zone 'America/Asuncion')
    end as updated_at
  from daily d
  join public.products p on p.id = d.product_id
  join public.stores s on s.id = d.store_id
  cross join today t
  left join product_live pl on pl.product_id = d.product_id
  where d.rn = 1
  order by p.category, p.name, d.day;
$$;

revoke all on function public.get_canasta_trends(int) from public;
grant execute on function public.get_canasta_trends(int) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Ingest without service_role: cron secret stored in DB, checked by RPC
-- Set value once: insert into app_runtime_config(key,value) values ('cron_secret','...');
-- ---------------------------------------------------------------------------

create table if not exists public.app_runtime_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

alter table public.app_runtime_config enable row level security;

drop policy if exists runtime_config_deny_all on public.app_runtime_config;
create policy runtime_config_deny_all on public.app_runtime_config
  for all to anon, authenticated
  using (false) with check (false);

create or replace function public._assert_cron_secret(p_secret text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  expected text;
begin
  select value into expected from public.app_runtime_config where key = 'cron_secret';
  if expected is null or expected = '' or p_secret is null or p_secret <> expected then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public._assert_cron_secret(text) from public, anon, authenticated;

-- Cron-invoked snapshot: capture today's price per product/store.
create or replace function public.snapshot_daily_prices(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'America/Asuncion')::date;
  v_count int;
begin
  perform public._assert_cron_secret(p_secret);

  insert into public.daily_prices (day, product_id, store_id, price_gs, recorded_at)
  select v_day, v.product_id, v.store_id, min(v.price_gs), now()
  from public.v_price_comparison v
  where v.in_stock is distinct from false
  group by v.product_id, v.store_id
  on conflict (day, product_id, store_id) do update
    set price_gs = excluded.price_gs,
        recorded_at = excluded.recorded_at;

  get diagnostics v_count = row_count;
  return jsonb_build_object('day', v_day, 'rows', v_count);
end;
$$;

revoke all on function public.snapshot_daily_prices(text) from public;
grant execute on function public.snapshot_daily_prices(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Search autocomplete suggestions (queries + popular offer titles).
-- Phrases only — no user identity / IP. Writes via upsert RPC (anon + cooldown).
-- ---------------------------------------------------------------------------

create table if not exists public.search_suggestions (
  id bigserial primary key,
  phrase text not null,
  normalized text not null,
  hit_count int not null default 1 check (hit_count >= 1),
  last_seen timestamptz not null default now(),
  source text not null default 'query'
    check (source in ('query', 'offer_title')),
  created_at timestamptz not null default now(),
  unique (normalized)
);

create index if not exists search_suggestions_prefix_idx
  on public.search_suggestions (normalized text_pattern_ops);

create index if not exists search_suggestions_popular_idx
  on public.search_suggestions (hit_count desc, last_seen desc);

alter table public.search_suggestions enable row level security;

drop policy if exists search_suggestions_deny_all on public.search_suggestions;
create policy search_suggestions_deny_all on public.search_suggestions
  for all to anon, authenticated
  using (false) with check (false);

create or replace function public._normalize_suggestion_phrase(p_raw text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(
    trim(both ' ' from regexp_replace(
      lower(
        translate(
          coalesce(p_raw, ''),
          'áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ',
          'aaaaaeeeeiiiiooooouuuuncAAAAAEEEEIIIIOOOOOUUUUNC'
        )
      ),
      '[^a-z0-9[:space:]]+', ' ', 'g'
    )),
    ''
  );
$$;

revoke all on function public._normalize_suggestion_phrase(text) from public, anon, authenticated;

create or replace function public.upsert_search_suggestion(
  p_phrase text,
  p_source text default 'query'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phrase text;
  v_norm text;
  v_source text;
  v_existing public.search_suggestions%rowtype;
  v_digit_ratio numeric;
begin
  v_source := case
    when p_source in ('query', 'offer_title') then p_source
    else 'query'
  end;

  v_phrase := trim(both ' ' from regexp_replace(coalesce(p_phrase, ''), '[[:cntrl:]]+', '', 'g'));
  v_phrase := left(v_phrase, 80);
  if length(v_phrase) < 3 then
    return jsonb_build_object('ok', false, 'reason', 'too_short');
  end if;

  v_norm := public._normalize_suggestion_phrase(v_phrase);
  if v_norm is null or length(v_norm) < 3 then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  v_digit_ratio := length(regexp_replace(v_norm, '[^0-9]', '', 'g'))::numeric
    / greatest(length(v_norm), 1);
  if v_digit_ratio > 0.45 then
    return jsonb_build_object('ok', false, 'reason', 'numeric');
  end if;

  select * into v_existing
  from public.search_suggestions
  where normalized = v_norm;

  if found then
    if v_existing.last_seen > now() - interval '45 seconds' then
      return jsonb_build_object(
        'ok', true,
        'skipped', true,
        'id', v_existing.id,
        'hit_count', v_existing.hit_count
      );
    end if;

    update public.search_suggestions
    set hit_count = hit_count + 1,
        last_seen = now(),
        phrase = case
          when length(v_phrase) < length(phrase) then v_phrase
          else phrase
        end,
        source = case
          when source = 'offer_title' and v_source = 'query' then 'query'
          else source
        end
    where id = v_existing.id
    returning * into v_existing;

    return jsonb_build_object(
      'ok', true,
      'id', v_existing.id,
      'hit_count', v_existing.hit_count,
      'normalized', v_existing.normalized
    );
  end if;

  insert into public.search_suggestions (phrase, normalized, hit_count, last_seen, source)
  values (v_phrase, v_norm, 1, now(), v_source)
  returning * into v_existing;

  return jsonb_build_object(
    'ok', true,
    'id', v_existing.id,
    'hit_count', v_existing.hit_count,
    'normalized', v_existing.normalized
  );
exception
  when unique_violation then
    update public.search_suggestions
    set hit_count = hit_count + 1,
        last_seen = now()
    where normalized = v_norm
    returning * into v_existing;
    return jsonb_build_object(
      'ok', true,
      'id', v_existing.id,
      'hit_count', v_existing.hit_count,
      'normalized', v_existing.normalized
    );
end;
$$;

revoke all on function public.upsert_search_suggestion(text, text) from public;
grant execute on function public.upsert_search_suggestion(text, text) to anon, authenticated;

create or replace function public.match_search_suggestions(
  p_prefix text,
  p_limit int default 8
)
returns table (
  phrase text,
  normalized text,
  hit_count int,
  source text,
  last_seen timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_prefix text;
  v_lim int;
begin
  v_prefix := public._normalize_suggestion_phrase(p_prefix);
  v_lim := least(greatest(coalesce(p_limit, 8), 1), 20);
  if v_prefix is null or length(v_prefix) < 2 then
    return;
  end if;

  return query
  select
    s.phrase,
    s.normalized,
    s.hit_count,
    s.source,
    s.last_seen
  from public.search_suggestions s
  where s.normalized like v_prefix || '%'
     or s.normalized like '% ' || v_prefix || '%'
  order by
    case when s.normalized like v_prefix || '%' then 0 else 1 end,
    s.hit_count desc,
    s.last_seen desc,
    length(s.normalized) asc
  limit v_lim;
end;
$$;

revoke all on function public.match_search_suggestions(text, int) from public;
grant execute on function public.match_search_suggestions(text, int) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Shared search/compare snapshots for short links `/c/:id` (no PII).
-- Results TTL default 24h; after expiry open-link re-explores and can refresh.
-- ---------------------------------------------------------------------------

create table if not exists public.shared_searches (
  id text primary key,
  query text,
  compare_key text not null,
  title text,
  image text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists shared_searches_expires_at_idx
  on public.shared_searches (expires_at);

alter table public.shared_searches enable row level security;

drop policy if exists shared_searches_deny_all on public.shared_searches;
create policy shared_searches_deny_all on public.shared_searches
  for all to anon, authenticated
  using (false) with check (false);

create or replace function public.upsert_shared_search(
  p_id text,
  p_compare_key text,
  p_query text default null,
  p_title text default null,
  p_image text default null,
  p_payload jsonb default '{}'::jsonb,
  p_ttl_hours int default 24
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_compare text;
  v_query text;
  v_title text;
  v_image text;
  v_payload jsonb;
  v_ttl int;
  v_row public.shared_searches%rowtype;
begin
  v_id := lower(trim(both from coalesce(p_id, '')));
  if v_id !~ '^[a-z0-9]{4,16}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_id');
  end if;

  v_compare := left(trim(both from coalesce(p_compare_key, '')), 200);
  if length(v_compare) < 2 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_compare');
  end if;

  v_query := nullif(left(trim(both from coalesce(p_query, '')), 120), '');
  v_title := nullif(left(trim(both from coalesce(p_title, '')), 200), '');
  v_image := nullif(left(trim(both from coalesce(p_image, '')), 500), '');
  v_payload := coalesce(p_payload, '{}'::jsonb);
  if pg_column_size(v_payload) > 400000 then
    return jsonb_build_object('ok', false, 'reason', 'payload_too_large');
  end if;

  v_ttl := least(greatest(coalesce(p_ttl_hours, 24), 1), 168);

  insert into public.shared_searches (
    id, query, compare_key, title, image, payload, created_at, expires_at
  ) values (
    v_id, v_query, v_compare, v_title, v_image, v_payload, now(),
    now() + make_interval(hours => v_ttl)
  )
  on conflict (id) do update set
    query = excluded.query,
    compare_key = excluded.compare_key,
    title = excluded.title,
    image = excluded.image,
    payload = excluded.payload,
    created_at = now(),
    expires_at = now() + make_interval(hours => v_ttl)
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'query', v_row.query,
    'compare_key', v_row.compare_key,
    'title', v_row.title,
    'image', v_row.image,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
end;
$$;

revoke all on function public.upsert_shared_search(text, text, text, text, text, jsonb, int) from public;
grant execute on function public.upsert_shared_search(text, text, text, text, text, jsonb, int) to anon, authenticated;

create or replace function public.get_shared_search(p_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text;
  v_row public.shared_searches%rowtype;
begin
  v_id := lower(trim(both from coalesce(p_id, '')));
  if v_id !~ '^[a-z0-9]{4,16}$' then
    return null;
  end if;

  select * into v_row
  from public.shared_searches
  where id = v_id;

  if not found then
    return null;
  end if;

  if v_row.expires_at <= now() then
    return jsonb_build_object(
      'ok', true,
      'id', v_row.id,
      'query', v_row.query,
      'compare_key', v_row.compare_key,
      'title', v_row.title,
      'image', v_row.image,
      'created_at', v_row.created_at,
      'expires_at', v_row.expires_at,
      'cached', false,
      'expired', true
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'query', v_row.query,
    'compare_key', v_row.compare_key,
    'title', v_row.title,
    'image', v_row.image,
    'payload', v_row.payload,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at,
    'cached', true,
    'expired', false
  );
end;
$$;

revoke all on function public.get_shared_search(text) from public;
grant execute on function public.get_shared_search(text) to anon, authenticated;

create or replace function public.refresh_shared_search(
  p_id text,
  p_payload jsonb default '{}'::jsonb,
  p_ttl_hours int default 24,
  p_title text default null,
  p_image text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_payload jsonb;
  v_ttl int;
  v_row public.shared_searches%rowtype;
begin
  v_id := lower(trim(both from coalesce(p_id, '')));
  if v_id !~ '^[a-z0-9]{4,16}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_id');
  end if;

  v_payload := coalesce(p_payload, '{}'::jsonb);
  if pg_column_size(v_payload) > 400000 then
    return jsonb_build_object('ok', false, 'reason', 'payload_too_large');
  end if;

  v_ttl := least(greatest(coalesce(p_ttl_hours, 24), 1), 168);

  update public.shared_searches
  set payload = v_payload,
      title = coalesce(nullif(left(trim(both from coalesce(p_title, '')), 200), ''), title),
      image = coalesce(nullif(left(trim(both from coalesce(p_image, '')), 500), ''), image),
      expires_at = now() + make_interval(hours => v_ttl)
  where id = v_id
  returning * into v_row;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'expires_at', v_row.expires_at,
    'cached', true
  );
end;
$$;

revoke all on function public.refresh_shared_search(text, jsonb, int, text, text) from public;
grant execute on function public.refresh_shared_search(text, jsonb, int, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Bad comparison reports (thumbs-down on Comparar). Links expire when resolved.
-- ---------------------------------------------------------------------------

create table if not exists public.bad_comparisons (
  id uuid primary key default gen_random_uuid(),
  share_id text,
  share_url text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'open'
    check (status in ('open', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists bad_comparisons_share_id_idx
  on public.bad_comparisons (share_id);

create index if not exists bad_comparisons_open_idx
  on public.bad_comparisons (created_at desc)
  where status = 'open';

alter table public.bad_comparisons enable row level security;

drop policy if exists bad_comparisons_deny_all on public.bad_comparisons;
create policy bad_comparisons_deny_all on public.bad_comparisons
  for all to anon, authenticated
  using (false) with check (false);

create or replace function public.insert_bad_comparison(
  p_share_id text default null,
  p_share_url text default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_share_id text;
  v_share_url text;
  v_payload jsonb;
  v_row public.bad_comparisons%rowtype;
begin
  v_share_id := nullif(lower(trim(both from coalesce(p_share_id, ''))), '');
  if v_share_id is not null and v_share_id !~ '^[a-z0-9]{4,16}$' then
    v_share_id := null;
  end if;

  v_share_url := nullif(left(trim(both from coalesce(p_share_url, '')), 500), '');
  v_payload := coalesce(p_payload, '{}'::jsonb);
  if pg_column_size(v_payload) > 200000 then
    return jsonb_build_object('ok', false, 'reason', 'payload_too_large');
  end if;

  insert into public.bad_comparisons (share_id, share_url, payload, status)
  values (v_share_id, v_share_url, v_payload, 'open')
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'share_id', v_row.share_id,
    'share_url', v_row.share_url,
    'status', v_row.status,
    'created_at', v_row.created_at
  );
end;
$$;

revoke all on function public.insert_bad_comparison(text, text, jsonb) from public;
grant execute on function public.insert_bad_comparison(text, text, jsonb) to anon, authenticated;

create or replace function public.expire_shared_search(p_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_row public.shared_searches%rowtype;
begin
  v_id := lower(trim(both from coalesce(p_id, '')));
  if v_id !~ '^[a-z0-9]{4,16}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_id');
  end if;

  update public.shared_searches
  set expires_at = now() - interval '1 second',
      payload = '{}'::jsonb
  where id = v_id
  returning * into v_row;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'expires_at', v_row.expires_at,
    'expired', true
  );
end;
$$;

revoke all on function public.expire_shared_search(text) from public;
grant execute on function public.expire_shared_search(text) to anon, authenticated;

create or replace function public.resolve_bad_comparison(
  p_secret text,
  p_id uuid default null,
  p_share_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_share text;
  v_count int := 0;
  v_ids uuid[] := array[]::uuid[];
  r public.bad_comparisons%rowtype;
begin
  perform public._assert_cron_secret(p_secret);

  v_share := nullif(lower(trim(both from coalesce(p_share_id, ''))), '');
  if v_share is not null and v_share !~ '^[a-z0-9]{4,16}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_share_id');
  end if;

  if p_id is null and v_share is null then
    return jsonb_build_object('ok', false, 'reason', 'missing_id');
  end if;

  for r in
    select *
    from public.bad_comparisons
    where status = 'open'
      and (
        (p_id is not null and id = p_id)
        or (v_share is not null and share_id = v_share)
      )
  loop
    update public.bad_comparisons
    set status = 'resolved',
        resolved_at = now()
    where id = r.id;
    v_count := v_count + 1;
    v_ids := array_append(v_ids, r.id);
    if r.share_id is not null then
      perform public.expire_shared_search(r.share_id);
    end if;
  end loop;

  if v_share is not null then
    perform public.expire_shared_search(v_share);
  end if;

  if v_count = 0 and p_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  return jsonb_build_object(
    'ok', true,
    'resolved', v_count,
    'ids', to_jsonb(v_ids),
    'share_id', v_share,
    'share_expired', v_share is not null
  );
end;
$$;

revoke all on function public.resolve_bad_comparison(text, uuid, text) from public;
grant execute on function public.resolve_bad_comparison(text, uuid, text) to anon, authenticated;

-- Full seed body lives in migration ingest_via_cron_secret; call:
-- select public.ingest_demo_seed('<CRON_SECRET>');

-- Mi lista + market conglomerate: apply
--   supabase/migrations/20260724_user_lists.sql
--   supabase/migrations/20260724_fix_list_trends_variable_conflict.sql
--   supabase/migrations/20260724_market_dedupe_list_backed.sql
--   supabase/migrations/20260724_market_best_store_one_per_store.sql
-- (Auth email/password, user_list_items, get_market_trends, ensure_tracked_product.
--  Market de-dupe: attach lista adds to cheapest/canonical product; Estadística
--  drops dominated lista/u-* twins that share raw offers.
--  Best store: one match per súper; refresh can switch to the cheapest store.)
