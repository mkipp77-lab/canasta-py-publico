-- Admin panel: anonymous presence tracking + list users / set subscription.
-- Pattern: RLS deny-all + SECURITY DEFINER RPCs gated by _assert_cron_secret.
-- Worker verifies JWT + admin email before calling these RPCs.

-- ---------------------------------------------------------------------------
-- Lightweight presence (hashed visitor fingerprint; no raw IP stored)
-- ---------------------------------------------------------------------------

create table if not exists public.app_presence (
  day date not null,
  visitor_hash text not null,
  user_id uuid references auth.users (id) on delete set null,
  hit_count int not null default 1 check (hit_count > 0),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (day, visitor_hash)
);

create index if not exists app_presence_day_idx
  on public.app_presence (day desc);

create index if not exists app_presence_user_idx
  on public.app_presence (user_id)
  where user_id is not null;

alter table public.app_presence enable row level security;
drop policy if exists app_presence_deny_all on public.app_presence;
create policy app_presence_deny_all on public.app_presence
  for all to anon, authenticated
  using (false) with check (false);

-- Upsert one hit for Asunción calendar day.
create or replace function public.record_app_presence(
  p_secret text,
  p_visitor_hash text,
  p_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text := left(lower(trim(both from coalesce(p_visitor_hash, ''))), 64);
  v_day date := (now() at time zone 'America/Asuncion')::date;
  v_uid uuid := p_user_id;
begin
  perform public._assert_cron_secret(p_secret);
  if v_hash is null or length(v_hash) < 16 then
    raise exception 'invalid_hash' using errcode = '22023';
  end if;

  -- Ignore bogus user ids that are not registered.
  if v_uid is not null and not exists (select 1 from auth.users u where u.id = v_uid) then
    v_uid := null;
  end if;

  insert into public.app_presence as ap (
    day, visitor_hash, user_id, hit_count, first_seen_at, last_seen_at
  ) values (
    v_day, v_hash, v_uid, 1, now(), now()
  )
  on conflict (day, visitor_hash) do update set
    hit_count = ap.hit_count + 1,
    last_seen_at = now(),
    -- Prefer retaining a linked user_id once known.
    user_id = coalesce(ap.user_id, excluded.user_id);

  return jsonb_build_object(
    'ok', true,
    'day', v_day,
    'visitor_hash', v_hash
  );
end;
$$;

-- Daily aggregates + recent anonymous-ish activity for admin.
create or replace function public.list_admin_activity_for_secret(
  p_secret text,
  p_days int default 14
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days int := least(greatest(coalesce(p_days, 14), 1), 90);
  v_from date := (now() at time zone 'America/Asuncion')::date - (v_days - 1);
  v_days_json jsonb;
  v_recent jsonb;
  v_totals jsonb;
begin
  perform public._assert_cron_secret(p_secret);

  select coalesce(jsonb_agg(row_to_json(d)::jsonb order by d.day desc), '[]'::jsonb)
  into v_days_json
  from (
    select
      ap.day,
      count(*)::int as unique_visitors,
      count(*) filter (where ap.user_id is null)::int as unique_anon,
      count(*) filter (where ap.user_id is not null)::int as unique_registered,
      coalesce(sum(ap.hit_count), 0)::int as hits
    from public.app_presence ap
    where ap.day >= v_from
    group by ap.day
  ) d;

  select coalesce(jsonb_agg(row_to_json(r)::jsonb order by r.last_seen_at desc), '[]'::jsonb)
  into v_recent
  from (
    select
      ap.day,
      left(ap.visitor_hash, 12) as visitor_hash_prefix,
      (ap.user_id is null) as is_anon,
      ap.hit_count,
      ap.first_seen_at,
      ap.last_seen_at
    from public.app_presence ap
    where ap.day >= v_from
      and ap.user_id is null
    order by ap.last_seen_at desc
    limit 80
  ) r;

  select jsonb_build_object(
    'days', v_days,
    'from', v_from,
    'unique_visitors', coalesce(sum(ap.hit_bucket), 0)::int,
    'unique_anon', coalesce(sum(ap.anon_bucket), 0)::int,
    'unique_registered', coalesce(sum(ap.reg_bucket), 0)::int,
    'hits', coalesce(sum(ap.hits), 0)::int
  )
  into v_totals
  from (
    select
      count(*)::int as hit_bucket,
      count(*) filter (where user_id is null)::int as anon_bucket,
      count(*) filter (where user_id is not null)::int as reg_bucket,
      coalesce(sum(hit_count), 0)::int as hits
    from public.app_presence
    where day >= v_from
  ) ap;

  return jsonb_build_object(
    'ok', true,
    'totals', v_totals,
    'by_day', v_days_json,
    'recent_anon', v_recent
  );
end;
$$;

-- Registered users + subscription summary (safe fields only).
create or replace function public.list_admin_users_for_secret(
  p_secret text,
  p_limit int default 200
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_users jsonb;
  v_count int;
begin
  perform public._assert_cron_secret(p_secret);

  select count(*)::int into v_count from auth.users;

  select coalesce(jsonb_agg(row_to_json(u)::jsonb order by u.created_at desc), '[]'::jsonb)
  into v_users
  from (
    select
      au.id,
      lower(trim(both from coalesce(au.email, ''))) as email,
      au.created_at,
      au.last_sign_in_at,
      au.email_confirmed_at is not null as email_confirmed,
      sub.status as sub_status,
      sub.trial_used,
      sub.trial_started_at,
      sub.trial_ends_at,
      sub.current_period_end,
      sub.alerts_enabled,
      sub.last_paid_at,
      sub.alert_pct_threshold,
      sub.updated_at as sub_updated_at,
      (
        select count(*)::int
        from public.push_subscriptions ps
        where ps.user_id = au.id
      ) as push_device_count,
      (
        select count(*)::int
        from public.user_list_items uli
        where uli.user_id = au.id
      ) as list_item_count
    from auth.users au
    left join public.alert_subscriptions sub on sub.user_id = au.id
    order by au.created_at desc
    limit v_limit
  ) u;

  return jsonb_build_object(
    'ok', true,
    'total_users', v_count,
    'users', v_users
  );
end;
$$;

-- Admin activate (+N days) / deactivate subscription after manual payment verify.
create or replace function public.admin_set_subscription_for_user(
  p_secret text,
  p_user_id uuid,
  p_action text,
  p_days int default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action text := lower(trim(both from coalesce(p_action, '')));
  v_days int := least(greatest(coalesce(p_days, 30), 1), 90);
  v_end timestamptz := now() + make_interval(days => v_days);
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  if v_action = 'activate' then
    insert into public.alert_subscriptions (
      user_id, status, trial_used, alerts_enabled,
      current_period_end, last_paid_at, updated_at
    ) values (
      p_user_id, 'active', true, true, v_end, now(), now()
    )
    on conflict (user_id) do update set
      status = 'active',
      trial_used = true,
      alerts_enabled = true,
      current_period_end = excluded.current_period_end,
      last_paid_at = now(),
      updated_at = now();

    insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
    select p_user_id, uli.product_id, true, now()
    from public.user_list_items uli
    where uli.user_id = p_user_id
    on conflict (user_id, product_id) do update set
      enabled = true,
      updated_at = now();

  elsif v_action = 'deactivate' then
    insert into public.alert_subscriptions (
      user_id, status, trial_used, alerts_enabled,
      current_period_end, updated_at
    ) values (
      p_user_id, 'expired', true, false, now() - interval '1 hour', now()
    )
    on conflict (user_id) do update set
      status = 'expired',
      alerts_enabled = false,
      current_period_end = now() - interval '1 hour',
      trial_ends_at = least(
        coalesce(public.alert_subscriptions.trial_ends_at, now()),
        now() - interval '1 hour'
      ),
      updated_at = now();
  else
    return jsonb_build_object('ok', false, 'error', 'invalid_action');
  end if;

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'days', case when v_action = 'activate' then v_days else null end,
    'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
  );
end;
$$;

revoke all on function public.record_app_presence(text, text, uuid) from public;
revoke all on function public.list_admin_activity_for_secret(text, int) from public;
revoke all on function public.list_admin_users_for_secret(text, int) from public;
revoke all on function public.admin_set_subscription_for_user(text, uuid, text, int) from public;

grant execute on function public.record_app_presence(text, text, uuid)
  to anon, authenticated, service_role;
grant execute on function public.list_admin_activity_for_secret(text, int)
  to anon, authenticated, service_role;
grant execute on function public.list_admin_users_for_secret(text, int)
  to anon, authenticated, service_role;
grant execute on function public.admin_set_subscription_for_user(text, uuid, text, int)
  to anon, authenticated, service_role;
