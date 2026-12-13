-- Prevent Mi lista from promoting pricier / alternate-store duplicates into
-- Estadística (market conglomerate). Prefer attaching to the cheapest existing
-- tracked product when offers already match; de-dupe get_market_trends.

-- ---------------------------------------------------------------------------
-- ensure_tracked_product: remap to canonical cheapest product when offers
-- already belong to another tracked product (avoid u-* duplicates).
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
  v_existing_id uuid;
  v_existing_slug text;
  v_existing_category text;
  v_offer jsonb;
  v_raw_id uuid;
  v_store text;
  v_ext text;
  v_price int;
  v_url text;
  v_oname text;
  v_created boolean := false;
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

  -- Prefer an existing product that already tracks any of these offers.
  -- Keep the cheapest / most canonical (non-lista, older) representation.
  if p_offers is not null and jsonb_typeof(p_offers) = 'array' then
    select p.id, p.slug, p.category
      into v_existing_id, v_existing_slug, v_existing_category
    from public.products p
    where exists (
      select 1
      from public.product_matches pm
      join public.raw_products rp on rp.id = pm.raw_product_id
      join jsonb_array_elements(p_offers) o on true
      where pm.product_id = p.id
        and rp.store_id = left(trim(both from coalesce(o->>'store_id', '')), 40)
        and rp.external_id = left(trim(both from coalesce(o->>'external_id', '')), 120)
    )
    order by
      case
        when coalesce(p.category, '') is distinct from 'lista'
         and p.slug not like 'u-%' then 0
        else 1
      end,
      coalesce(
        (
          select min(rp.price_gs)
          from public.product_matches pm
          join public.raw_products rp on rp.id = pm.raw_product_id
          where pm.product_id = p.id
            and rp.in_stock is distinct from false
        ),
        2147483647
      ),
      p.created_at asc
    limit 1;

    if v_existing_id is not null then
      -- Only remapping away from a new/unknown slug (or lista orphan). If the
      -- caller already targets a known canasta slug, keep that product.
      select id into v_product_id from public.products where slug = v_slug;
      if v_product_id is null
         or v_slug like 'u-%'
         or coalesce((select category from public.products where id = v_product_id), '') = 'lista'
      then
        v_product_id := v_existing_id;
        v_slug := v_existing_slug;
      end if;
    end if;
  end if;

  if v_product_id is null then
    select id into v_product_id from public.products where slug = v_slug;
  end if;

  if v_product_id is null then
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
    returning id into v_product_id;
    v_created := true;
  else
    select category into v_existing_category from public.products where id = v_product_id;
    -- Do not overwrite canasta / seed names with a live offer title.
    if coalesce(v_existing_category, '') is distinct from 'lista'
       and (select slug from public.products where id = v_product_id) not like 'u-%'
    then
      update public.products
      set
        brand = coalesce(nullif(left(trim(both from coalesce(p_brand, '')), 80), ''), brand),
        size_label = coalesce(nullif(left(trim(both from coalesce(p_size_label, '')), 40), ''), size_label),
        list_backed = true
      where id = v_product_id;
    else
      update public.products
      set
        name = v_name,
        brand = coalesce(nullif(left(trim(both from coalesce(p_brand, '')), 80), ''), brand),
        size_label = coalesce(nullif(left(trim(both from coalesce(p_size_label, '')), 40), ''), size_label),
        search_text = lower(v_name),
        list_backed = true
      where id = v_product_id;
    end if;
  end if;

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

  -- New lista products only enter the market conglomerate when they are not a
  -- dominated duplicate of a cheaper tracked product (same raw offers).
  if v_created
     and coalesce((select category from public.products where id = v_product_id), '') = 'lista'
  then
    if exists (
      select 1
      from public.products other
      where other.id is distinct from v_product_id
        and exists (
          select 1
          from public.product_matches pm_a
          join public.product_matches pm_b on pm_b.raw_product_id = pm_a.raw_product_id
          where pm_a.product_id = v_product_id
            and pm_b.product_id = other.id
        )
        and coalesce(
          (
            select min(rp.price_gs)
            from public.product_matches pm
            join public.raw_products rp on rp.id = pm.raw_product_id
            where pm.product_id = other.id
              and rp.in_stock is distinct from false
          ),
          2147483647
        ) <= coalesce(
          (
            select min(rp.price_gs)
            from public.product_matches pm
            join public.raw_products rp on rp.id = pm.raw_product_id
            where pm.product_id = v_product_id
              and rp.in_stock is distinct from false
          ),
          2147483647
        )
    ) then
      update public.products set list_backed = false where id = v_product_id;
    end if;
  end if;

  return v_product_id;
end;
$$;

revoke all on function public.ensure_tracked_product(text, text, text, jsonb, text, text, text) from public;
grant execute on function public.ensure_tracked_product(text, text, text, jsonb, text, text, text)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- get_market_trends: canasta matches ∪ list_backed, de-duped by shared raws
-- (keep cheapest / most canonical). Personal list membership alone does not
-- promote a product into Estadística.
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
  product_best as (
    select
      pm.product_id,
      min(rp.price_gs)::integer as best_price
    from public.product_matches pm
    join public.raw_products rp on rp.id = pm.raw_product_id
    where rp.in_stock is distinct from false
    group by pm.product_id
  ),
  candidates as (
    select
      p.id as product_id,
      p.slug,
      p.category,
      p.list_backed,
      p.created_at,
      coalesce(pb.best_price, 2147483647) as best_price,
      case
        when coalesce(p.category, '') is distinct from 'lista'
         and p.slug not like 'u-%' then 0
        else 1
      end as orphan_rank
    from public.products p
    left join product_best pb on pb.product_id = p.id
    where p.list_backed = true
       or exists (
         select 1 from public.product_matches pm where pm.product_id = p.id
       )
  ),
  market as (
    select c.product_id
    from candidates c
    where not exists (
      select 1
      from candidates o
      where o.product_id <> c.product_id
        and exists (
          select 1
          from public.product_matches pm1
          join public.product_matches pm2
            on pm2.raw_product_id = pm1.raw_product_id
          where pm1.product_id = c.product_id
            and pm2.product_id = o.product_id
        )
        and (
          o.best_price < c.best_price
          or (
            o.best_price = c.best_price
            and (
              o.orphan_rank < c.orphan_rank
              or (o.orphan_rank = c.orphan_rank and o.created_at < c.created_at)
              or (o.orphan_rank = c.orphan_rank and o.created_at = c.created_at and o.product_id < c.product_id)
            )
          )
        )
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

-- Return slug so Worker can surface remaps to the canonical product.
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
  v_slug text;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_product_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'product_not_found' using errcode = 'P0002';
  end if;

  select slug into v_slug from public.products where id = p_product_id;

  select count(*)::int into n from public.user_list_items where user_id = p_user_id;
  if n >= 40 then
    raise exception 'list_full' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.user_list_items
    where user_id = p_user_id and product_id = p_product_id
  ) then
    return jsonb_build_object(
      'ok', true,
      'already', true,
      'product_id', p_product_id,
      'slug', v_slug
    );
  end if;

  select coalesce(max(sort_order), -1) + 1 into v_order
  from public.user_list_items where user_id = p_user_id;

  insert into public.user_list_items (user_id, product_id, sort_order)
  values (p_user_id, p_product_id, v_order);

  -- Only promote into Estadística when this is not a dominated lista duplicate.
  update public.products p
  set list_backed = true
  where p.id = p_product_id
    and not (
      coalesce(p.category, '') = 'lista'
      and exists (
        select 1
        from public.products other
        where other.id is distinct from p.id
          and exists (
            select 1
            from public.product_matches pm_a
            join public.product_matches pm_b on pm_b.raw_product_id = pm_a.raw_product_id
            where pm_a.product_id = p.id
              and pm_b.product_id = other.id
          )
          and coalesce(
            (
              select min(rp.price_gs)
              from public.product_matches pm
              join public.raw_products rp on rp.id = pm.raw_product_id
              where pm.product_id = other.id
                and rp.in_stock is distinct from false
            ),
            2147483647
          ) <= coalesce(
            (
              select min(rp.price_gs)
              from public.product_matches pm
              join public.raw_products rp on rp.id = pm.raw_product_id
              where pm.product_id = p.id
                and rp.in_stock is distinct from false
            ),
            2147483647
          )
      )
    );

  return jsonb_build_object(
    'ok', true,
    'already', false,
    'product_id', p_product_id,
    'slug', v_slug
  );
end;
$$;

revoke all on function public.add_list_item_for_user(text, uuid, uuid) from public;
grant execute on function public.add_list_item_for_user(text, uuid, uuid)
  to anon, authenticated, service_role;
