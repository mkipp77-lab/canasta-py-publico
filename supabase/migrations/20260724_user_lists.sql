-- Mi lista (account-backed) + market trends conglomerate.
-- Apply after base schema.sql. Requires Supabase Auth enabled.

-- ---------------------------------------------------------------------------
-- Tracked products: canasta seed OR anything a user put on a list.
-- ---------------------------------------------------------------------------

alter table public.products
  add column if not exists list_backed boolean not null default false;

create table if not exists public.user_list_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create index if not exists user_list_items_user_idx
  on public.user_list_items (user_id, sort_order, created_at);

create index if not exists user_list_items_product_idx
  on public.user_list_items (product_id);

alter table public.user_list_items enable row level security;

drop policy if exists user_list_items_deny_all on public.user_list_items;
create policy user_list_items_deny_all on public.user_list_items
  for all to anon, authenticated
  using (false) with check (false);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public._require_auth_uid()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  return uid;
end;
$$;

revoke all on function public._require_auth_uid() from public, anon, authenticated;

create or replace function public._slugify_product_name(p_name text)
returns text
language sql
immutable
as $$
  select left(
    regexp_replace(
      regexp_replace(
        lower(trim(both from coalesce(p_name, ''))),
        '[^a-z0-9]+', '-', 'g'
      ),
      '(^-+|-+$)', '', 'g'
    ),
    80
  );
$$;

-- ---------------------------------------------------------------------------
-- Ensure product + raw offers exist (Worker / service via cron secret).
-- Returns product_id. Marks list_backed = true.
-- p_offers: [{store_id, external_id, name, price_gs, url, in_stock?}]
-- ---------------------------------------------------------------------------

create or replace function public.ensure_tracked_product(
  p_secret text,
  p_slug text,
  p_name text,
  p_offers jsonb default '[]'::jsonb,
  p_brand text default null,
  p_size_label text default null,
  p_category text default 'lista'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slug text;
  v_name text;
  v_product_id uuid;
  v_offer jsonb;
  v_raw_id uuid;
  v_store text;
  v_ext text;
  v_price int;
  v_url text;
  v_oname text;
begin
  perform public._assert_cron_secret(p_secret);

  v_name := left(trim(both from coalesce(p_name, '')), 200);
  if length(v_name) < 2 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;

  v_slug := left(trim(both from coalesce(p_slug, '')), 120);
  if v_slug is null or v_slug = '' then
    v_slug := 'u-' || public._slugify_product_name(v_name);
  end if;
  if length(v_slug) < 2 then
    v_slug := 'u-' || substr(md5(v_name), 1, 12);
  end if;

  insert into public.products (slug, name, brand, size_label, category, search_text, list_backed)
  values (
    v_slug,
    v_name,
    nullif(left(trim(both from coalesce(p_brand, '')), 80), ''),
    nullif(left(trim(both from coalesce(p_size_label, '')), 40), ''),
    nullif(left(trim(both from coalesce(p_category, 'lista')), 40), ''),
    lower(v_name),
    true
  )
  on conflict (slug) do update set
    name = excluded.name,
    brand = coalesce(excluded.brand, public.products.brand),
    size_label = coalesce(excluded.size_label, public.products.size_label),
    search_text = excluded.search_text,
    list_backed = true
  returning id into v_product_id;

  if p_offers is not null and jsonb_typeof(p_offers) = 'array' then
    for v_offer in select * from jsonb_array_elements(p_offers)
    loop
      v_store := left(trim(both from coalesce(v_offer->>'store_id', '')), 40);
      v_ext := left(trim(both from coalesce(v_offer->>'external_id', '')), 120);
      v_price := floor(coalesce((v_offer->>'price_gs')::numeric, 0))::int;
      v_url := left(trim(both from coalesce(v_offer->>'url', v_offer->>'product_url', '')), 500);
      v_oname := left(trim(both from coalesce(v_offer->>'name', v_name)), 240);
      if v_store = '' or v_ext = '' or v_price <= 0 then
        continue;
      end if;
      if v_url = '' then
        v_url := 'https://canastapy.com/';
      end if;

      insert into public.raw_products (
        store_id, external_id, name, price_gs, url, in_stock, scraped_at
      )
      values (
        v_store,
        v_ext,
        v_oname,
        v_price,
        v_url,
        coalesce((v_offer->>'in_stock')::boolean, true),
        now()
      )
      on conflict (store_id, external_id) do update set
        name = excluded.name,
        price_gs = excluded.price_gs,
        url = excluded.url,
        in_stock = excluded.in_stock,
        scraped_at = excluded.scraped_at
      returning id into v_raw_id;

      insert into public.product_matches (product_id, raw_product_id, confidence)
      values (v_product_id, v_raw_id, 1.0)
      on conflict (product_id, raw_product_id) do update
        set confidence = greatest(public.product_matches.confidence, excluded.confidence);
    end loop;
  end if;

  return v_product_id;
end;
$$;

revoke all on function public.ensure_tracked_product(text, text, text, jsonb, text, text, text) from public;
grant execute on function public.ensure_tracked_product(text, text, text, jsonb, text, text, text)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- List mutations (auth.uid required)
-- ---------------------------------------------------------------------------

create or replace function public.add_list_item(p_product_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := public._require_auth_uid();
  n int;
  v_order int;
begin
  if p_product_id is null then
    raise exception 'invalid_product' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'product_not_found' using errcode = 'P0002';
  end if;

  select count(*)::int into n from public.user_list_items where user_id = uid;
  if n >= 40 then
    raise exception 'list_full' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.user_list_items
    where user_id = uid and product_id = p_product_id
  ) then
    return jsonb_build_object('ok', true, 'already', true, 'product_id', p_product_id);
  end if;

  select coalesce(max(sort_order), -1) + 1 into v_order
  from public.user_list_items where user_id = uid;

  insert into public.user_list_items (user_id, product_id, sort_order)
  values (uid, p_product_id, v_order);

  update public.products set list_backed = true where id = p_product_id;

  return jsonb_build_object('ok', true, 'already', false, 'product_id', p_product_id);
end;
$$;

create or replace function public.remove_list_item(p_product_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := public._require_auth_uid();
  deleted int;
begin
  delete from public.user_list_items
  where user_id = uid and product_id = p_product_id;
  get diagnostics deleted = row_count;
  return jsonb_build_object('ok', true, 'removed', deleted > 0);
end;
$$;

create or replace function public.add_list_item_by_slug(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_slug text := left(trim(both from coalesce(p_slug, '')), 120);
begin
  perform public._require_auth_uid();
  if length(v_slug) < 2 then
    raise exception 'invalid_slug' using errcode = '22023';
  end if;
  select id into v_id from public.products where slug = v_slug;
  if v_id is null then
    raise exception 'product_not_found' using errcode = 'P0002';
  end if;
  return public.add_list_item(v_id);
end;
$$;

revoke all on function public.add_list_item(uuid) from public;
revoke all on function public.remove_list_item(uuid) from public;
revoke all on function public.add_list_item_by_slug(text) from public;
grant execute on function public.add_list_item(uuid) to authenticated;
grant execute on function public.remove_list_item(uuid) to authenticated;
grant execute on function public.add_list_item_by_slug(text) to authenticated;

-- ---------------------------------------------------------------------------
-- My list with trend rows (same shape as get_canasta_trends)
-- ---------------------------------------------------------------------------

create or replace function public.get_my_list_trends(p_days int default 30)
returns table (
  product_id uuid,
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
  updated_at timestamptz,
  sort_order int
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  uid uuid := public._require_auth_uid();
  span int := least(greatest(coalesce(p_days, 30), 1), 365);
begin
  return query
  with mine as (
    select uli.product_id, uli.sort_order, uli.created_at
    from public.user_list_items uli
    where uli.user_id = uid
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
    join mine m on m.product_id = v.product_id
    cross join today t
    where v.in_stock is distinct from false
    group by v.product_id, t.d, v.store_id
  ),
  product_live as (
    select v.product_id, max(v.scraped_at) as scraped_at
    from public.v_price_comparison v
    join mine m on m.product_id = v.product_id
    where v.in_stock is distinct from false
    group by v.product_id
  ),
  hist as (
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join mine m on m.product_id = dp.product_id
    cross join today t
    where dp.day >= t.d - span
      and dp.day < t.d
  ),
  today_prices as (
    select product_id, day, store_id, price_gs from live_today
    union all
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join mine m on m.product_id = dp.product_id
    cross join today t
    where dp.day = t.d
      and not exists (
        select 1 from live_today lt
        where lt.product_id = dp.product_id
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
    p.id,
    p.slug,
    p.name,
    p.brand,
    p.size_label,
    p.category,
    d.day,
    d.price_gs,
    d.store_id,
    s.name,
    d.store_count::int,
    case
      when d.day = t.d and pl.scraped_at is not null then pl.scraped_at
      else (d.day::timestamp at time zone 'America/Asuncion')
    end,
    m.sort_order
  from mine m
  join public.products p on p.id = m.product_id
  left join daily d on d.product_id = m.product_id and d.rn = 1
  left join public.stores s on s.id = d.store_id
  cross join today t
  left join product_live pl on pl.product_id = m.product_id
  order by m.sort_order, m.created_at, p.name, d.day;
end;
$$;

revoke all on function public.get_my_list_trends(int) from public;
grant execute on function public.get_my_list_trends(int) to authenticated;

-- ---------------------------------------------------------------------------
-- Market trends: canasta (non list-only seed) ∪ products on any user list
-- ---------------------------------------------------------------------------

create or replace function public.get_market_trends(p_days int default 30)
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
  market as (
    select distinct p.id as product_id
    from public.products p
    where p.list_backed = true
       or exists (
         select 1 from public.user_list_items uli where uli.product_id = p.id
       )
       or exists (
         select 1 from public.product_matches pm where pm.product_id = p.id
       )
  ),
  live_today as (
    select
      v.product_id,
      t.d as day,
      v.store_id,
      min(v.price_gs)::integer as price_gs
    from public.v_price_comparison v
    join market m on m.product_id = v.product_id
    cross join today t
    where v.in_stock is distinct from false
    group by v.product_id, t.d, v.store_id
  ),
  product_live as (
    select v.product_id, max(v.scraped_at) as scraped_at
    from public.v_price_comparison v
    join market m on m.product_id = v.product_id
    where v.in_stock is distinct from false
    group by v.product_id
  ),
  hist as (
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join market m on m.product_id = dp.product_id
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
    join market m on m.product_id = dp.product_id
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

revoke all on function public.get_market_trends(int) from public;
grant execute on function public.get_market_trends(int) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Cron: product names/slugs that need price refresh (list-backed)
-- ---------------------------------------------------------------------------

create or replace function public.list_list_backed_products(p_secret text, p_limit int default 40)
returns table (
  product_id uuid,
  slug text,
  name text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  return query
  select p.id, p.slug, p.name
  from public.products p
  where p.list_backed = true
     or exists (select 1 from public.user_list_items uli where uli.product_id = p.id)
  order by p.created_at desc
  limit least(greatest(coalesce(p_limit, 40), 1), 200);
end;
$$;

revoke all on function public.list_list_backed_products(text, int) from public;
grant execute on function public.list_list_backed_products(text, int) to anon, authenticated, service_role;

-- Service-role helper: add list item for a known user (Worker after JWT verify)
create or replace function public.add_list_item_for_user(
  p_secret text,
  p_user_id uuid,
  p_product_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  v_order int;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_product_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'product_not_found' using errcode = 'P0002';
  end if;

  select count(*)::int into n from public.user_list_items where user_id = p_user_id;
  if n >= 40 then
    raise exception 'list_full' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.user_list_items
    where user_id = p_user_id and product_id = p_product_id
  ) then
    return jsonb_build_object('ok', true, 'already', true, 'product_id', p_product_id);
  end if;

  select coalesce(max(sort_order), -1) + 1 into v_order
  from public.user_list_items where user_id = p_user_id;

  insert into public.user_list_items (user_id, product_id, sort_order)
  values (p_user_id, p_product_id, v_order);

  update public.products set list_backed = true where id = p_product_id;

  return jsonb_build_object('ok', true, 'already', false, 'product_id', p_product_id);
end;
$$;

create or replace function public.get_list_trends_for_user(
  p_secret text,
  p_user_id uuid,
  p_days int default 30
)
returns table (
  product_id uuid,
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
  updated_at timestamptz,
  sort_order int
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  span int := least(greatest(coalesce(p_days, 30), 1), 365);
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  return query
  with mine as (
    select uli.product_id, uli.sort_order, uli.created_at
    from public.user_list_items uli
    where uli.user_id = p_user_id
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
    join mine m on m.product_id = v.product_id
    cross join today t
    where v.in_stock is distinct from false
    group by v.product_id, t.d, v.store_id
  ),
  product_live as (
    select v.product_id, max(v.scraped_at) as scraped_at
    from public.v_price_comparison v
    join mine m on m.product_id = v.product_id
    where v.in_stock is distinct from false
    group by v.product_id
  ),
  hist as (
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join mine m on m.product_id = dp.product_id
    cross join today t
    where dp.day >= t.d - span
      and dp.day < t.d
  ),
  today_prices as (
    select product_id, day, store_id, price_gs from live_today
    union all
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join mine m on m.product_id = dp.product_id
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
    p.id,
    p.slug,
    p.name,
    p.brand,
    p.size_label,
    p.category,
    d.day,
    d.price_gs,
    d.store_id,
    s.name,
    d.store_count::int,
    case
      when d.day = t.d and pl.scraped_at is not null then pl.scraped_at
      else (d.day::timestamp at time zone 'America/Asuncion')
    end,
    m.sort_order
  from mine m
  join public.products p on p.id = m.product_id
  left join daily d on d.product_id = m.product_id and d.rn = 1
  left join public.stores s on s.id = d.store_id
  cross join today t
  left join product_live pl on pl.product_id = m.product_id
  order by m.sort_order, m.created_at, p.name, d.day;
end;
$$;

create or replace function public.remove_list_item_for_user(
  p_secret text,
  p_user_id uuid,
  p_product_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted int;
begin
  perform public._assert_cron_secret(p_secret);
  delete from public.user_list_items
  where user_id = p_user_id and product_id = p_product_id;
  get diagnostics deleted = row_count;
  return jsonb_build_object('ok', true, 'removed', deleted > 0);
end;
$$;

revoke all on function public.add_list_item_for_user(text, uuid, uuid) from public;
revoke all on function public.get_list_trends_for_user(text, uuid, int) from public;
revoke all on function public.remove_list_item_for_user(text, uuid, uuid) from public;
grant execute on function public.add_list_item_for_user(text, uuid, uuid) to anon, authenticated, service_role;
grant execute on function public.get_list_trends_for_user(text, uuid, int) to anon, authenticated, service_role;
grant execute on function public.remove_list_item_for_user(text, uuid, uuid) to anon, authenticated, service_role;
