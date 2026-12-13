-- Push notifications open the Alertas tab (not the product page).
-- Product drill-down stays one tap away from the in-app feed.

update public.notification_outbox
set url = '/?view=alerts'
where url like '/?p=%' or url = '/?view=mylist' or url = '/';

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
      null;
    end;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'direction', v_dir,
    'pct', v_pct,
    'queued', v_queued,
    'slug', v_slug
  );
end;
$$;

create or replace function public.demo_enqueue_alert_for_user(
  p_secret text,
  p_user_id uuid,
  p_product_id uuid default null,
  p_direction text default 'down',
  p_pct numeric default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product_id uuid := p_product_id;
  v_name text;
  v_slug text;
  v_dir text := case when lower(coalesce(p_direction, 'down')) = 'up' then 'up' else 'down' end;
  v_pct numeric := greatest(abs(coalesce(p_pct, 5)), 3);
  v_old int;
  v_new int;
  v_event_id bigint;
  v_outbox_id bigint;
  v_title text;
  v_body text;
  v_dedupe text;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  if not public._alert_access_ok(p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'no_access');
  end if;

  if v_product_id is null then
    select uli.product_id into v_product_id
    from public.user_list_items uli
    where uli.user_id = p_user_id
    order by uli.sort_order, uli.created_at
    limit 1;
  end if;

  if v_product_id is null then
    return jsonb_build_object('ok', false, 'error', 'empty_list');
  end if;

  if not exists (
    select 1 from public.user_list_items
    where user_id = p_user_id and product_id = v_product_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'not_on_list');
  end if;

  insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
  values (p_user_id, v_product_id, true, now())
  on conflict (user_id, product_id) do update set
    enabled = true,
    updated_at = now();

  select name, slug into v_name, v_slug from public.products where id = v_product_id;
  v_name := coalesce(v_name, 'Producto demo');
  v_slug := coalesce(v_slug, '');

  v_old := coalesce(public._best_price_for_product(v_product_id), 10000);
  if v_dir = 'down' then
    v_new := greatest(100, floor(v_old * (1 - v_pct / 100.0))::int);
    v_title := 'Bajó de precio (demo)';
  else
    v_new := floor(v_old * (1 + v_pct / 100.0))::int;
    v_title := 'Subió de precio (demo)';
  end if;

  insert into public.price_change_events (
    product_id, old_best_gs, new_best_gs, pct_change, direction
  ) values (
    v_product_id, v_old, v_new,
    case when v_dir = 'down' then -v_pct else v_pct end,
    v_dir
  ) returning id into v_event_id;

  v_body := v_name || ' ' ||
    case when v_dir = 'down' then 'bajó ' else 'subió ' end ||
    trim(to_char(v_pct, '9990.0')) || '% · demo · Gs ' ||
    to_char(v_old, 'FM999G999G999') || ' → Gs ' || to_char(v_new, 'FM999G999G999');

  v_dedupe := 'demo:' || p_user_id::text || ':' || v_product_id::text || ':' ||
    extract(epoch from now())::bigint::text;

  insert into public.notification_outbox (
    user_id, product_id, event_id, dedupe_key, title, body, url, status
  ) values (
    p_user_id,
    v_product_id,
    v_event_id,
    v_dedupe,
    v_title,
    left(v_body, 180),
    '/?view=alerts',
    'pending'
  ) returning id into v_outbox_id;

  return jsonb_build_object(
    'ok', true,
    'product_id', v_product_id,
    'slug', v_slug,
    'name', v_name,
    'direction', v_dir,
    'old_best_gs', v_old,
    'new_best_gs', v_new,
    'event_id', v_event_id,
    'outbox_id', v_outbox_id
  );
end;
$$;
