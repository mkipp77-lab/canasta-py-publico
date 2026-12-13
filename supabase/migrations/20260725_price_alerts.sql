-- Price alerts + subscriptions (Web Push) + PagoPar entitlements.
-- Apply after 20260724_user_lists.sql (and later list/market fixes).
-- Pattern: RLS deny-all + SECURITY DEFINER RPCs (_require_auth_uid / _assert_cron_secret).

-- ---------------------------------------------------------------------------
-- Config / constants
-- ---------------------------------------------------------------------------

-- Absolute % change required to notify (best price of product).
-- Max one notification per user+product per Asunción calendar day.

create table if not exists public.alert_subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  status text not null default 'trialing'
    check (status in ('trialing', 'active', 'past_due', 'canceled', 'expired')),
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  trial_used boolean not null default false,
  current_period_end timestamptz,
  alerts_enabled boolean not null default true,
  pagopar_pedido_comercio bigint,
  pagopar_hash text,
  last_paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists alert_subscriptions_status_idx
  on public.alert_subscriptions (status);

alter table public.alert_subscriptions enable row level security;
drop policy if exists alert_subscriptions_deny_all on public.alert_subscriptions;
create policy alert_subscriptions_deny_all on public.alert_subscriptions
  for all to anon, authenticated
  using (false) with check (false);

create table if not exists public.alert_product_prefs (
  user_id uuid not null references auth.users (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create index if not exists alert_product_prefs_product_idx
  on public.alert_product_prefs (product_id)
  where enabled = true;

alter table public.alert_product_prefs enable row level security;
drop policy if exists alert_product_prefs_deny_all on public.alert_product_prefs;
create policy alert_product_prefs_deny_all on public.alert_product_prefs
  for all to anon, authenticated
  using (false) with check (false);

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null,
  endpoint_hash text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_success_at timestamptz,
  fail_count int not null default 0,
  unique (endpoint_hash)
);

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists push_subscriptions_deny_all on public.push_subscriptions;
create policy push_subscriptions_deny_all on public.push_subscriptions
  for all to anon, authenticated
  using (false) with check (false);

create table if not exists public.price_change_events (
  id bigserial primary key,
  product_id uuid not null references public.products (id) on delete cascade,
  old_best_gs integer not null check (old_best_gs > 0),
  new_best_gs integer not null check (new_best_gs > 0),
  pct_change numeric(8, 4) not null,
  direction text not null check (direction in ('up', 'down')),
  detected_at timestamptz not null default now()
);

create index if not exists price_change_events_product_detected_idx
  on public.price_change_events (product_id, detected_at desc);

alter table public.price_change_events enable row level security;
drop policy if exists price_change_events_deny_all on public.price_change_events;
create policy price_change_events_deny_all on public.price_change_events
  for all to anon, authenticated
  using (false) with check (false);

create table if not exists public.notification_outbox (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  event_id bigint references public.price_change_events (id) on delete set null,
  dedupe_key text not null,
  title text not null,
  body text not null,
  url text not null default '/',
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'failed', 'cancelled')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (dedupe_key)
);

create index if not exists notification_outbox_pending_idx
  on public.notification_outbox (status, next_attempt_at)
  where status = 'pending';

alter table public.notification_outbox enable row level security;
drop policy if exists notification_outbox_deny_all on public.notification_outbox;
create policy notification_outbox_deny_all on public.notification_outbox
  for all to anon, authenticated
  using (false) with check (false);

create table if not exists public.pagopar_events (
  id bigserial primary key,
  idempotency_key text not null unique,
  user_id uuid references auth.users (id) on delete set null,
  pedido_comercio bigint,
  hash_pedido text,
  pagado boolean,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'received'
    check (status in ('received', 'processed', 'ignored', 'error')),
  error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists pagopar_events_user_idx
  on public.pagopar_events (user_id, created_at desc);

alter table public.pagopar_events enable row level security;
drop policy if exists pagopar_events_deny_all on public.pagopar_events;
create policy pagopar_events_deny_all on public.pagopar_events
  for all to anon, authenticated
  using (false) with check (false);

-- Last known best price used for alert deltas (avoids false spam on first sight).
create table if not exists public.product_alert_baselines (
  product_id uuid primary key references public.products (id) on delete cascade,
  best_price_gs integer not null check (best_price_gs > 0),
  updated_at timestamptz not null default now()
);

alter table public.product_alert_baselines enable row level security;
drop policy if exists product_alert_baselines_deny_all on public.product_alert_baselines;
create policy product_alert_baselines_deny_all on public.product_alert_baselines
  for all to anon, authenticated
  using (false) with check (false);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public._asuncion_day(p_ts timestamptz default now())
returns date
language sql
stable
as $$
  select (coalesce(p_ts, now()) at time zone 'America/Asuncion')::date;
$$;

create or replace function public._alert_access_ok(p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
begin
  if p_user_id is null then
    return false;
  end if;
  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found then
    return false;
  end if;
  if not rec.alerts_enabled then
    return false;
  end if;
  if rec.status = 'trialing' then
    return rec.trial_ends_at is not null and rec.trial_ends_at > now();
  end if;
  if rec.status = 'active' then
    return rec.current_period_end is null or rec.current_period_end > now();
  end if;
  return false;
end;
$$;

revoke all on function public._alert_access_ok(uuid) from public, anon, authenticated;

create or replace function public._best_price_for_product(p_product_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select min(rp.price_gs)::integer
  from public.product_matches pm
  join public.raw_products rp on rp.id = pm.raw_product_id
  join public.stores s on s.id = rp.store_id
  where pm.product_id = p_product_id
    and pm.confidence >= 0.55
    and rp.in_stock is distinct from false
    and rp.price_gs > 0
    and s.active = true;
$$;

revoke all on function public._best_price_for_product(uuid) from public, anon, authenticated;

create or replace function public._queue_alerts_for_best_change(
  p_product_id uuid,
  p_old_best integer,
  p_new_best integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pct numeric(8, 4);
  v_dir text;
  v_event_id bigint;
  v_day date := public._asuncion_day(now());
  v_name text;
  v_slug text;
  v_queued int := 0;
  r record;
  v_title text;
  v_body text;
  v_dedupe text;
begin
  if p_product_id is null or p_old_best is null or p_new_best is null then
    return jsonb_build_object('ok', false, 'reason', 'missing');
  end if;
  if p_old_best <= 0 or p_new_best <= 0 or p_old_best = p_new_best then
    return jsonb_build_object('ok', false, 'reason', 'no_change');
  end if;

  v_pct := round(((p_new_best - p_old_best)::numeric / p_old_best::numeric) * 100.0, 4);
  if abs(v_pct) < 3.0 then
    -- Still advance baseline so tiny drifts don't accumulate into a surprise jump.
    insert into public.product_alert_baselines (product_id, best_price_gs, updated_at)
    values (p_product_id, p_new_best, now())
    on conflict (product_id) do update set
      best_price_gs = excluded.best_price_gs,
      updated_at = excluded.updated_at;
    return jsonb_build_object('ok', false, 'reason', 'below_threshold', 'pct', v_pct);
  end if;

  v_dir := case when p_new_best < p_old_best then 'down' else 'up' end;

  insert into public.price_change_events (
    product_id, old_best_gs, new_best_gs, pct_change, direction
  ) values (
    p_product_id, p_old_best, p_new_best, v_pct, v_dir
  ) returning id into v_event_id;

  insert into public.product_alert_baselines (product_id, best_price_gs, updated_at)
  values (p_product_id, p_new_best, now())
  on conflict (product_id) do update set
    best_price_gs = excluded.best_price_gs,
    updated_at = excluded.updated_at;

  select name, slug into v_name, v_slug from public.products where id = p_product_id;
  v_name := coalesce(v_name, 'Producto');
  v_slug := coalesce(v_slug, '');

  if v_dir = 'down' then
    v_title := 'Bajó de precio';
    v_body := v_name || ' bajó ' || trim(to_char(abs(v_pct), '9990.0')) ||
      '% · Gs ' || to_char(p_old_best, 'FM999G999G999') ||
      ' → Gs ' || to_char(p_new_best, 'FM999G999G999');
  else
    v_title := 'Subió de precio';
    v_body := v_name || ' subió ' || trim(to_char(abs(v_pct), '9990.0')) ||
      '% · Gs ' || to_char(p_old_best, 'FM999G999G999') ||
      ' → Gs ' || to_char(p_new_best, 'FM999G999G999');
  end if;

  for r in
    select pref.user_id
    from public.alert_product_prefs pref
    join public.user_list_items uli
      on uli.user_id = pref.user_id and uli.product_id = pref.product_id
    where pref.product_id = p_product_id
      and pref.enabled = true
      and public._alert_access_ok(pref.user_id)
  loop
    v_dedupe := r.user_id::text || ':' || p_product_id::text || ':' || v_day::text;
    begin
      insert into public.notification_outbox (
        user_id, product_id, event_id, dedupe_key, title, body, url, status
      ) values (
        r.user_id,
        p_product_id,
        v_event_id,
        v_dedupe,
        v_title,
        left(v_body, 180),
        '/?view=alerts',
        'pending'
      );
      v_queued := v_queued + 1;
    exception when unique_violation then
      -- already notified today for this product
      null;
    end;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'pct', v_pct,
    'direction', v_dir,
    'queued', v_queued
  );
end;
$$;

revoke all on function public._queue_alerts_for_best_change(uuid, integer, integer)
  from public, anon, authenticated;

create or replace function public._evaluate_product_price_alerts(p_product_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new int;
  v_old int;
begin
  if p_product_id is null then
    return jsonb_build_object('ok', false, 'reason', 'missing_product');
  end if;
  v_new := public._best_price_for_product(p_product_id);
  if v_new is null or v_new <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_price');
  end if;

  select best_price_gs into v_old
  from public.product_alert_baselines
  where product_id = p_product_id;

  if v_old is null then
    insert into public.product_alert_baselines (product_id, best_price_gs, updated_at)
    values (p_product_id, v_new, now())
    on conflict (product_id) do update set
      best_price_gs = excluded.best_price_gs,
      updated_at = excluded.updated_at;
    return jsonb_build_object('ok', true, 'baseline_set', v_new);
  end if;

  return public._queue_alerts_for_best_change(p_product_id, v_old, v_new);
end;
$$;

revoke all on function public._evaluate_product_price_alerts(uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Versioned ingest_live_offers (was missing from repo) + price alert hooks
-- ---------------------------------------------------------------------------

create or replace function public.ingest_live_offers(
  p_secret text,
  p_offers jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer jsonb;
  v_slug text;
  v_store text;
  v_ext text;
  v_name text;
  v_price int;
  v_url text;
  v_score real;
  v_product_id uuid;
  v_raw_id uuid;
  v_old_price int;
  v_touched uuid[] := '{}';
  v_upserts int := 0;
  v_pid uuid;
begin
  perform public._assert_cron_secret(p_secret);

  if p_offers is null or jsonb_typeof(p_offers) <> 'array' then
    return jsonb_build_object('ok', false, 'error', 'invalid_offers');
  end if;

  for v_offer in select * from jsonb_array_elements(p_offers)
  loop
    v_slug := left(trim(both from coalesce(v_offer->>'slug', '')), 120);
    v_store := left(trim(both from coalesce(v_offer->>'store_id', '')), 40);
    v_ext := left(trim(both from coalesce(v_offer->>'external_id', '')), 120);
    v_name := left(trim(both from coalesce(v_offer->>'name', '')), 240);
    v_price := floor(coalesce((v_offer->>'price_gs')::numeric, 0))::int;
    v_url := left(trim(both from coalesce(v_offer->>'url', v_offer->>'product_url', '')), 500);
    v_score := least(greatest(coalesce((v_offer->>'match_score')::real, 1.0), 0.0), 1.0);

    if v_slug = '' or v_store = '' or v_ext = '' or v_price <= 0 or v_name = '' then
      continue;
    end if;
    if v_url = '' then
      v_url := 'https://canastapy.com/';
    end if;

    select id into v_product_id from public.products where slug = v_slug;
    if v_product_id is null then
      continue;
    end if;

    select price_gs into v_old_price
    from public.raw_products
    where store_id = v_store and external_id = v_ext;

    insert into public.raw_products (
      store_id, external_id, name, price_gs, url, in_stock, scraped_at
    ) values (
      v_store,
      v_ext,
      v_name,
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

    if v_old_price is not null and v_old_price is distinct from v_price then
      insert into public.price_history (raw_product_id, price_gs, recorded_at)
      values (v_raw_id, v_price, now());
    elsif v_old_price is null then
      insert into public.price_history (raw_product_id, price_gs, recorded_at)
      values (v_raw_id, v_price, now());
    end if;

    -- One winner per store for this product (same as ensure_tracked_product).
    delete from public.product_matches pm
    using public.raw_products rp
    where pm.product_id = v_product_id
      and pm.raw_product_id = rp.id
      and rp.store_id = v_store
      and rp.id is distinct from v_raw_id;

    insert into public.product_matches (product_id, raw_product_id, confidence)
    values (v_product_id, v_raw_id, v_score)
    on conflict (product_id, raw_product_id) do update
      set confidence = greatest(public.product_matches.confidence, excluded.confidence);

    v_upserts := v_upserts + 1;
    if not (v_product_id = any (v_touched)) then
      v_touched := array_append(v_touched, v_product_id);
    end if;
  end loop;

  foreach v_pid in array v_touched
  loop
    perform public._evaluate_product_price_alerts(v_pid);
  end loop;

  return jsonb_build_object(
    'ok', true,
    'upserts', v_upserts,
    'products', coalesce(array_length(v_touched, 1), 0)
  );
end;
$$;

revoke all on function public.ingest_live_offers(text, jsonb) from public;
grant execute on function public.ingest_live_offers(text, jsonb)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Patch ensure_tracked_product to write history + evaluate alerts
-- (full body mirrors 20260724_market_best_store_one_per_store.sql + hooks)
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
  v_old_price int;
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

      delete from public.product_matches pm
      using public.raw_products rp
      where pm.product_id = v_product_id
        and pm.raw_product_id = rp.id
        and rp.store_id = v_store;

      select price_gs into v_old_price
      from public.raw_products
      where store_id = v_store and external_id = v_ext;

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

      if v_old_price is null or v_old_price is distinct from v_price then
        insert into public.price_history (raw_product_id, price_gs, recorded_at)
        values (v_raw_id, v_price, now());
      end if;

      insert into public.product_matches (product_id, raw_product_id, confidence)
      values (v_product_id, v_raw_id, 1.0)
      on conflict (product_id, raw_product_id) do update
        set confidence = greatest(public.product_matches.confidence, excluded.confidence);
    end loop;
  end if;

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
          (select min(rp.price_gs)
           from public.product_matches pm
           join public.raw_products rp on rp.id = pm.raw_product_id
           where pm.product_id = other.id and rp.in_stock is distinct from false),
          2147483647
        ) <= coalesce(
          (select min(rp.price_gs)
           from public.product_matches pm
           join public.raw_products rp on rp.id = pm.raw_product_id
           where pm.product_id = v_product_id and rp.in_stock is distinct from false),
          2147483647
        )
    ) then
      update public.products set list_backed = false where id = v_product_id;
    end if;
  end if;

  perform public._evaluate_product_price_alerts(v_product_id);
  return v_product_id;
end;
$$;

revoke all on function public.ensure_tracked_product(text, text, text, jsonb, text, text, text) from public;
grant execute on function public.ensure_tracked_product(text, text, text, jsonb, text, text, text)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Entitlement / prefs / push RPCs (Worker + user)
-- ---------------------------------------------------------------------------

create or replace function public.get_alert_subscription_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
  v_access boolean;
  v_days int;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found then
    return jsonb_build_object(
      'ok', true,
      'status', 'none',
      'has_access', false,
      'trial_used', false,
      'alerts_enabled', false
    );
  end if;

  -- Expire trial automatically on read.
  if rec.status = 'trialing' and rec.trial_ends_at is not null and rec.trial_ends_at <= now() then
    update public.alert_subscriptions
    set status = 'expired', updated_at = now()
    where user_id = p_user_id;
    rec.status := 'expired';
  end if;
  if rec.status = 'active' and rec.current_period_end is not null and rec.current_period_end <= now() then
    update public.alert_subscriptions
    set status = 'expired', updated_at = now()
    where user_id = p_user_id;
    rec.status := 'expired';
  end if;

  v_access := public._alert_access_ok(p_user_id);
  v_days := case
    when rec.status = 'trialing' and rec.trial_ends_at is not null
      then greatest(0, ceil(extract(epoch from (rec.trial_ends_at - now())) / 86400.0)::int)
    when rec.status = 'active' and rec.current_period_end is not null
      then greatest(0, ceil(extract(epoch from (rec.current_period_end - now())) / 86400.0)::int)
    else 0
  end;

  return jsonb_build_object(
    'ok', true,
    'status', rec.status,
    'has_access', v_access,
    'alerts_enabled', rec.alerts_enabled,
    'trial_used', rec.trial_used,
    'trial_started_at', rec.trial_started_at,
    'trial_ends_at', rec.trial_ends_at,
    'current_period_end', rec.current_period_end,
    'days_remaining', v_days,
    'pagopar_pedido_comercio', rec.pagopar_pedido_comercio,
    'pagopar_hash', rec.pagopar_hash
  );
end;
$$;

create or replace function public.start_alert_trial_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
  v_start timestamptz := now();
  v_end timestamptz := now() + interval '30 days';
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if found then
    if public._alert_access_ok(p_user_id) then
      return jsonb_build_object('ok', true, 'already', true,
        'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id));
    end if;
    if rec.trial_used then
      return jsonb_build_object('ok', false, 'error', 'trial_used',
        'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id));
    end if;
  end if;

  insert into public.alert_subscriptions (
    user_id, status, trial_started_at, trial_ends_at, trial_used, alerts_enabled, updated_at
  ) values (
    p_user_id, 'trialing', v_start, v_end, true, true, now()
  )
  on conflict (user_id) do update set
    status = 'trialing',
    trial_started_at = coalesce(public.alert_subscriptions.trial_started_at, excluded.trial_started_at),
    trial_ends_at = excluded.trial_ends_at,
    trial_used = true,
    alerts_enabled = true,
    updated_at = now()
  where public.alert_subscriptions.trial_used = false;

  -- Enable alerts for all current list items.
  insert into public.alert_product_prefs (user_id, product_id, enabled)
  select p_user_id, uli.product_id, true
  from public.user_list_items uli
  where uli.user_id = p_user_id
  on conflict (user_id, product_id) do update set
    enabled = true,
    updated_at = now();

  return jsonb_build_object(
    'ok', true,
    'already', false,
    'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
  );
end;
$$;

create or replace function public.set_alert_enabled_for_user(
  p_secret text,
  p_user_id uuid,
  p_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  update public.alert_subscriptions
  set alerts_enabled = coalesce(p_enabled, true), updated_at = now()
  where user_id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_subscription');
  end if;
  return public.get_alert_subscription_for_user(p_secret, p_user_id);
end;
$$;

create or replace function public.set_product_alert_for_user(
  p_secret text,
  p_user_id uuid,
  p_product_id uuid,
  p_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_product_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.user_list_items
    where user_id = p_user_id and product_id = p_product_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'not_on_list');
  end if;
  if not public._alert_access_ok(p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'no_access');
  end if;

  insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
  values (p_user_id, p_product_id, coalesce(p_enabled, true), now())
  on conflict (user_id, product_id) do update set
    enabled = excluded.enabled,
    updated_at = now();

  return jsonb_build_object('ok', true, 'product_id', p_product_id, 'enabled', coalesce(p_enabled, true));
end;
$$;

create or replace function public.list_product_alerts_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'product_id', pref.product_id,
        'enabled', pref.enabled,
        'slug', p.slug,
        'name', p.name
      )
      order by pref.created_at
    )
    from public.alert_product_prefs pref
    join public.products p on p.id = pref.product_id
    where pref.user_id = p_user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.register_push_subscription_for_user(
  p_secret text,
  p_user_id uuid,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_endpoint text := left(trim(both from coalesce(p_endpoint, '')), 2000);
  v_p256dh text := left(trim(both from coalesce(p_p256dh, '')), 200);
  v_auth text := left(trim(both from coalesce(p_auth, '')), 100);
  v_hash text;
  v_id uuid;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or v_endpoint = '' or v_p256dh = '' or v_auth = '' then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  v_hash := encode(extensions.digest(v_endpoint, 'sha256'), 'hex');

  insert into public.push_subscriptions (
    user_id, endpoint, endpoint_hash, p256dh, auth, user_agent, updated_at, fail_count
  ) values (
    p_user_id, v_endpoint, v_hash, v_p256dh, v_auth,
    nullif(left(trim(both from coalesce(p_user_agent, '')), 300), ''),
    now(), 0
  )
  on conflict (endpoint_hash) do update set
    user_id = excluded.user_id,
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    user_agent = coalesce(excluded.user_agent, public.push_subscriptions.user_agent),
    updated_at = now(),
    fail_count = 0
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function public.unregister_push_subscription_for_user(
  p_secret text,
  p_user_id uuid,
  p_endpoint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  deleted int;
begin
  perform public._assert_cron_secret(p_secret);
  v_hash := encode(extensions.digest(left(trim(both from coalesce(p_endpoint, '')), 2000), 'sha256'), 'hex');
  delete from public.push_subscriptions
  where user_id = p_user_id and endpoint_hash = v_hash;
  get diagnostics deleted = row_count;
  return jsonb_build_object('ok', true, 'removed', deleted > 0);
end;
$$;

create or replace function public.list_push_subscriptions_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', id,
        'endpoint', endpoint,
        'p256dh', p256dh,
        'auth', auth,
        'fail_count', fail_count
      )
    )
    from public.push_subscriptions
    where user_id = p_user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.claim_notification_outbox(
  p_secret text,
  p_limit int default 40
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 40), 1), 100);
  v_result jsonb;
begin
  perform public._assert_cron_secret(p_secret);

  -- Data-modifying CTE must be a top-level statement (not inside a subquery).
  with due as (
    select id
    from public.notification_outbox
    where status = 'pending'
      and next_attempt_at <= now()
    order by created_at asc
    limit v_limit
    for update skip locked
  ),
  bumped as (
    update public.notification_outbox o
    set attempts = o.attempts + 1,
        next_attempt_at = now() + interval '2 minutes'
    from due
    where o.id = due.id
    returning o.id, o.user_id, o.product_id, o.event_id, o.title, o.body, o.url, o.attempts
  )
  select jsonb_agg(
    jsonb_build_object(
      'id', b.id,
      'user_id', b.user_id,
      'product_id', b.product_id,
      'event_id', b.event_id,
      'title', b.title,
      'body', b.body,
      'url', b.url,
      'attempts', b.attempts,
      'subscriptions', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', ps.id,
            'endpoint', ps.endpoint,
            'p256dh', ps.p256dh,
            'auth', ps.auth
          )
        )
        from public.push_subscriptions ps
        where ps.user_id = b.user_id
          and ps.fail_count < 8
      ), '[]'::jsonb)
    )
  )
  into v_result
  from bumped b;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

create or replace function public.mark_outbox_sent(
  p_secret text,
  p_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  update public.notification_outbox
  set status = 'sent', sent_at = now(), last_error = null
  where id = p_id;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.mark_outbox_failed(
  p_secret text,
  p_id bigint,
  p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempts int;
begin
  perform public._assert_cron_secret(p_secret);
  update public.notification_outbox
  set
    last_error = left(coalesce(p_error, ''), 300),
    status = case when attempts >= 8 then 'failed' else 'pending' end,
    next_attempt_at = now() + (least(attempts, 6) * interval '5 minutes')
  where id = p_id
  returning attempts into v_attempts;
  return jsonb_build_object('ok', true, 'attempts', v_attempts);
end;
$$;

create or replace function public.mark_push_result(
  p_secret text,
  p_subscription_id uuid,
  p_ok boolean,
  p_gone boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  if p_gone then
    delete from public.push_subscriptions where id = p_subscription_id;
    return jsonb_build_object('ok', true, 'removed', true);
  end if;
  if p_ok then
    update public.push_subscriptions
    set last_success_at = now(), fail_count = 0, updated_at = now()
    where id = p_subscription_id;
  else
    update public.push_subscriptions
    set fail_count = fail_count + 1, updated_at = now()
    where id = p_subscription_id;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.prepare_pagopar_checkout_for_user(
  p_secret text,
  p_user_id uuid,
  p_pedido_comercio bigint,
  p_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_pedido_comercio is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  insert into public.alert_subscriptions (
    user_id, status, trial_used, alerts_enabled, pagopar_pedido_comercio, pagopar_hash, updated_at
  ) values (
    p_user_id,
    coalesce((select status from public.alert_subscriptions where user_id = p_user_id), 'expired'),
    coalesce((select trial_used from public.alert_subscriptions where user_id = p_user_id), true),
    coalesce((select alerts_enabled from public.alert_subscriptions where user_id = p_user_id), true),
    p_pedido_comercio,
    nullif(left(trim(both from coalesce(p_hash, '')), 128), ''),
    now()
  )
  on conflict (user_id) do update set
    pagopar_pedido_comercio = excluded.pagopar_pedido_comercio,
    pagopar_hash = coalesce(excluded.pagopar_hash, public.alert_subscriptions.pagopar_hash),
    updated_at = now();

  return jsonb_build_object('ok', true, 'pedido_comercio', p_pedido_comercio);
end;
$$;

create or replace function public.apply_pagopar_payment_for_user(
  p_secret text,
  p_user_id uuid,
  p_idempotency_key text,
  p_pedido_comercio bigint,
  p_hash text,
  p_pagado boolean,
  p_payload jsonb default '{}'::jsonb,
  p_period_days int default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := left(trim(both from coalesce(p_idempotency_key, '')), 200);
  v_existing public.pagopar_events%rowtype;
  v_days int := least(greatest(coalesce(p_period_days, 30), 1), 366);
  v_end timestamptz;
begin
  perform public._assert_cron_secret(p_secret);
  if v_key = '' then
    raise exception 'invalid_idempotency' using errcode = '22023';
  end if;

  select * into v_existing from public.pagopar_events where idempotency_key = v_key;
  if found then
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'status', v_existing.status,
      'subscription', public.get_alert_subscription_for_user(p_secret, coalesce(p_user_id, v_existing.user_id))
    );
  end if;

  insert into public.pagopar_events (
    idempotency_key, user_id, pedido_comercio, hash_pedido, pagado, payload, status
  ) values (
    v_key, p_user_id, p_pedido_comercio,
    nullif(left(trim(both from coalesce(p_hash, '')), 128), ''),
    coalesce(p_pagado, false),
    coalesce(p_payload, '{}'::jsonb),
    'received'
  );

  if not coalesce(p_pagado, false) then
    update public.pagopar_events
    set status = 'ignored', processed_at = now()
    where idempotency_key = v_key;
    if p_user_id is not null then
      update public.alert_subscriptions
      set status = case
            when status = 'active' then 'past_due'
            else status
          end,
          updated_at = now()
      where user_id = p_user_id;
    end if;
    return jsonb_build_object('ok', true, 'pagado', false);
  end if;

  if p_user_id is null then
    update public.pagopar_events
    set status = 'error', error = 'missing_user', processed_at = now()
    where idempotency_key = v_key;
    return jsonb_build_object('ok', false, 'error', 'missing_user');
  end if;

  v_end := now() + make_interval(days => v_days);
  insert into public.alert_subscriptions (
    user_id, status, trial_used, alerts_enabled,
    current_period_end, last_paid_at, pagopar_pedido_comercio, pagopar_hash, updated_at
  ) values (
    p_user_id, 'active', true, true, v_end, now(),
    p_pedido_comercio,
    nullif(left(trim(both from coalesce(p_hash, '')), 128), ''),
    now()
  )
  on conflict (user_id) do update set
    status = 'active',
    alerts_enabled = true,
    current_period_end = greatest(
      coalesce(public.alert_subscriptions.current_period_end, now()),
      now()
    ) + make_interval(days => v_days),
    last_paid_at = now(),
    pagopar_pedido_comercio = excluded.pagopar_pedido_comercio,
    pagopar_hash = excluded.pagopar_hash,
    updated_at = now();

  update public.pagopar_events
  set status = 'processed', processed_at = now()
  where idempotency_key = v_key;

  return jsonb_build_object(
    'ok', true,
    'pagado', true,
    'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
  );
end;
$$;

create or replace function public.find_user_by_pagopar_pedido(
  p_secret text,
  p_pedido_comercio bigint
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
begin
  perform public._assert_cron_secret(p_secret);
  select user_id into v_uid
  from public.alert_subscriptions
  where pagopar_pedido_comercio = p_pedido_comercio
  limit 1;
  return v_uid;
end;
$$;

create or replace function public.list_recent_alerts_for_user(
  p_secret text,
  p_user_id uuid,
  p_limit int default 20
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  perform public._assert_cron_secret(p_secret);
  return coalesce((
    select jsonb_agg(row_json order by created_at desc)
    from (
      select jsonb_build_object(
        'id', o.id,
        'product_id', o.product_id,
        'title', o.title,
        'body', o.body,
        'url', o.url,
        'status', o.status,
        'created_at', o.created_at,
        'sent_at', o.sent_at
      ) as row_json,
      o.created_at
      from public.notification_outbox o
      where o.user_id = p_user_id
      order by o.created_at desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

create or replace function public.expire_alert_subscriptions(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n int := 0;
begin
  perform public._assert_cron_secret(p_secret);
  update public.alert_subscriptions
  set status = 'expired', updated_at = now()
  where (
    (status = 'trialing' and trial_ends_at is not null and trial_ends_at <= now())
    or (status = 'active' and current_period_end is not null and current_period_end <= now())
  );
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'expired', n);
end;
$$;

create or replace function public.purge_old_alert_rows(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e int := 0;
  o int := 0;
begin
  perform public._assert_cron_secret(p_secret);
  delete from public.price_change_events where detected_at < now() - interval '90 days';
  get diagnostics e = row_count;
  delete from public.notification_outbox
  where created_at < now() - interval '60 days'
    and status in ('sent', 'failed', 'cancelled');
  get diagnostics o = row_count;
  return jsonb_build_object('ok', true, 'events', e, 'outbox', o);
end;
$$;

-- Grants
revoke all on function public.get_alert_subscription_for_user(text, uuid) from public;
revoke all on function public.start_alert_trial_for_user(text, uuid) from public;
revoke all on function public.set_alert_enabled_for_user(text, uuid, boolean) from public;
revoke all on function public.set_product_alert_for_user(text, uuid, uuid, boolean) from public;
revoke all on function public.list_product_alerts_for_user(text, uuid) from public;
revoke all on function public.register_push_subscription_for_user(text, uuid, text, text, text, text) from public;
revoke all on function public.unregister_push_subscription_for_user(text, uuid, text) from public;
revoke all on function public.list_push_subscriptions_for_user(text, uuid) from public;
revoke all on function public.claim_notification_outbox(text, int) from public;
revoke all on function public.mark_outbox_sent(text, bigint) from public;
revoke all on function public.mark_outbox_failed(text, bigint, text) from public;
revoke all on function public.mark_push_result(text, uuid, boolean, boolean) from public;
revoke all on function public.prepare_pagopar_checkout_for_user(text, uuid, bigint, text) from public;
revoke all on function public.apply_pagopar_payment_for_user(text, uuid, text, bigint, text, boolean, jsonb, int) from public;
revoke all on function public.find_user_by_pagopar_pedido(text, bigint) from public;
revoke all on function public.list_recent_alerts_for_user(text, uuid, int) from public;
revoke all on function public.expire_alert_subscriptions(text) from public;
revoke all on function public.purge_old_alert_rows(text) from public;

grant execute on function public.get_alert_subscription_for_user(text, uuid) to anon, authenticated, service_role;
grant execute on function public.start_alert_trial_for_user(text, uuid) to anon, authenticated, service_role;
grant execute on function public.set_alert_enabled_for_user(text, uuid, boolean) to anon, authenticated, service_role;
grant execute on function public.set_product_alert_for_user(text, uuid, uuid, boolean) to anon, authenticated, service_role;
grant execute on function public.list_product_alerts_for_user(text, uuid) to anon, authenticated, service_role;
grant execute on function public.register_push_subscription_for_user(text, uuid, text, text, text, text) to anon, authenticated, service_role;
grant execute on function public.unregister_push_subscription_for_user(text, uuid, text) to anon, authenticated, service_role;
grant execute on function public.list_push_subscriptions_for_user(text, uuid) to anon, authenticated, service_role;
grant execute on function public.claim_notification_outbox(text, int) to anon, authenticated, service_role;
grant execute on function public.mark_outbox_sent(text, bigint) to anon, authenticated, service_role;
grant execute on function public.mark_outbox_failed(text, bigint, text) to anon, authenticated, service_role;
grant execute on function public.mark_push_result(text, uuid, boolean, boolean) to anon, authenticated, service_role;
grant execute on function public.prepare_pagopar_checkout_for_user(text, uuid, bigint, text) to anon, authenticated, service_role;
grant execute on function public.apply_pagopar_payment_for_user(text, uuid, text, bigint, text, boolean, jsonb, int) to anon, authenticated, service_role;
grant execute on function public.find_user_by_pagopar_pedido(text, bigint) to anon, authenticated, service_role;
grant execute on function public.list_recent_alerts_for_user(text, uuid, int) to anon, authenticated, service_role;
grant execute on function public.expire_alert_subscriptions(text) to anon, authenticated, service_role;
grant execute on function public.purge_old_alert_rows(text) to anon, authenticated, service_role;

-- When a user with alert access adds a list item, default alert ON.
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
  v_result jsonb;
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
    v_result := jsonb_build_object('ok', true, 'already', true, 'product_id', p_product_id);
  else
    select coalesce(max(sort_order), -1) + 1 into v_order
    from public.user_list_items where user_id = p_user_id;

    insert into public.user_list_items (user_id, product_id, sort_order)
    values (p_user_id, p_product_id, v_order);

    update public.products set list_backed = true where id = p_product_id;
    v_result := jsonb_build_object('ok', true, 'already', false, 'product_id', p_product_id);
  end if;

  if public._alert_access_ok(p_user_id) then
    insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
    values (p_user_id, p_product_id, true, now())
    on conflict (user_id, product_id) do nothing;
  end if;

  return v_result;
end;
$$;

revoke all on function public.add_list_item_for_user(text, uuid, uuid) from public;
grant execute on function public.add_list_item_for_user(text, uuid, uuid)
  to anon, authenticated, service_role;
