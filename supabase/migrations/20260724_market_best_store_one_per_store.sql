-- Mercado "best store" = cheapest supermarket for the product right now.
-- ensure_tracked_product must keep ONE match per store (like ingest_live_offers),
-- otherwise a sticky wrong/cheaper variant (e.g. alcohol de quemar) can win min().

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

      -- One winner per store: drop previous matches at this súper so refresh
      -- can switch to a cheaper SKU instead of keeping a sticky older one.
      delete from public.product_matches pm
      using public.raw_products rp
      where pm.product_id = v_product_id
        and pm.raw_product_id = rp.id
        and rp.store_id = v_store;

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

-- Keep only the cheapest in-stock match per product+store (drop sticky extras).
with ranked as (
  select
    pm.ctid as match_ctid,
    row_number() over (
      partition by pm.product_id, rp.store_id
      order by
        case when rp.in_stock is distinct from false then 0 else 1 end,
        rp.price_gs asc nulls last,
        rp.scraped_at desc nulls last,
        rp.id
    ) as rn
  from public.product_matches pm
  join public.raw_products rp on rp.id = pm.raw_product_id
)
delete from public.product_matches pm
using ranked r
where pm.ctid = r.match_ctid
  and r.rn > 1;

-- Drop obvious wrong-variant alcohol matches so Mercado can re-pick etílico.
delete from public.product_matches pm
using public.raw_products rp, public.products p
where pm.raw_product_id = rp.id
  and pm.product_id = p.id
  and p.slug = 'alcohol-1l'
  and (
    lower(rp.name) like '%quemar%'
    or lower(rp.name) like '%alcofuego%'
    or lower(rp.name) like '%combustible%'
  );
