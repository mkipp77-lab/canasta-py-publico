-- Fix PL/pgSQL RETURNS TABLE ambiguity with column names like product_id.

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
    select lt.product_id, lt.day, lt.store_id, lt.price_gs from live_today lt
    union all
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join mine m on m.product_id = dp.product_id
    cross join today t
    where dp.day = t.d
      and not exists (
        select 1 from live_today x where x.product_id = dp.product_id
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
    select lt.product_id, lt.day, lt.store_id, lt.price_gs from live_today lt
    union all
    select dp.product_id, dp.day, dp.store_id, dp.price_gs
    from public.daily_prices dp
    join mine m on m.product_id = dp.product_id
    cross join today t
    where dp.day = t.d
      and not exists (
        select 1 from live_today x where x.product_id = dp.product_id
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
revoke all on function public.get_list_trends_for_user(text, uuid, int) from public;
grant execute on function public.get_list_trends_for_user(text, uuid, int) to anon, authenticated, service_role;
