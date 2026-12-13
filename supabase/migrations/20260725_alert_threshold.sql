-- Configurable alert threshold (paid perk).
-- Active subscribers pick 3/5/10/15%; trials stay on the fixed 3% minimum.
-- The per-user gate lives in _queue_alerts_for_best_change: events/baselines
-- are still recorded from the global 3% floor, the threshold only filters who
-- gets a notification queued.

alter table public.alert_subscriptions
  add column if not exists alert_pct_threshold numeric(5, 2) not null default 3
    check (alert_pct_threshold between 1 and 50);

create or replace function public.set_alert_threshold_for_user(
  p_secret text,
  p_user_id uuid,
  p_pct numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;
  if p_pct is null or p_pct not in (3, 5, 10, 15) then
    return jsonb_build_object('ok', false, 'error', 'invalid_pct');
  end if;

  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found
     or rec.status <> 'active'
     or (rec.current_period_end is not null and rec.current_period_end <= now())
  then
    return jsonb_build_object('ok', false, 'error', 'requires_subscription');
  end if;

  update public.alert_subscriptions
  set alert_pct_threshold = p_pct, updated_at = now()
  where user_id = p_user_id;

  return jsonb_build_object(
    'ok', true,
    'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
  );
end;
$$;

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
      'alerts_enabled', false,
      'alert_pct_threshold', 3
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
    'alert_pct_threshold', coalesce(rec.alert_pct_threshold, 3),
    'pagopar_pedido_comercio', rec.pagopar_pedido_comercio,
    'pagopar_hash', rec.pagopar_hash
  );
end;
$$;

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
  -- Global floor (3%): below it nobody can be notified, so skip the event too.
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
    select
      pref.user_id,
      -- Paid subscribers use their chosen threshold; everyone else the 3% floor.
      case when sub.status = 'active' then coalesce(sub.alert_pct_threshold, 3) else 3 end as thr
    from public.alert_product_prefs pref
    join public.user_list_items uli
      on uli.user_id = pref.user_id and uli.product_id = pref.product_id
    join public.alert_subscriptions sub
      on sub.user_id = pref.user_id
    where pref.product_id = p_product_id
      and pref.enabled = true
      and public._alert_access_ok(pref.user_id)
  loop
    if abs(v_pct) < r.thr then
      continue;
    end if;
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

revoke all on function public.set_alert_threshold_for_user(text, uuid, numeric) from public;
grant execute on function public.set_alert_threshold_for_user(text, uuid, numeric) to anon, authenticated, service_role;
