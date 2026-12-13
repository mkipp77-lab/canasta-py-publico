-- Anonymous presence: coarse, privacy-safe device summary per visitor+day.
-- The Worker parses the User-Agent into "OS · Browser" (e.g. "Android · Chrome")
-- and passes only that short string — never the raw UA or IP.

alter table public.app_presence
  add column if not exists device_summary text;

-- Signature changes (new p_device param): drop the old 3-arg overload first so
-- PostgREST named-arg dispatch can never hit an ambiguous pair.
drop function if exists public.record_app_presence(text, text, uuid);

create or replace function public.record_app_presence(
  p_secret text,
  p_visitor_hash text,
  p_user_id uuid default null,
  p_device text default null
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
  v_device text := nullif(left(trim(both from coalesce(p_device, '')), 40), '');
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
    day, visitor_hash, user_id, device_summary, hit_count, first_seen_at, last_seen_at
  ) values (
    v_day, v_hash, v_uid, v_device, 1, now(), now()
  )
  on conflict (day, visitor_hash) do update set
    hit_count = ap.hit_count + 1,
    last_seen_at = now(),
    -- Prefer retaining a linked user_id once known.
    user_id = coalesce(ap.user_id, excluded.user_id),
    device_summary = coalesce(excluded.device_summary, ap.device_summary);

  return jsonb_build_object(
    'ok', true,
    'day', v_day,
    'visitor_hash', v_hash
  );
end;
$$;

-- recent_anon now includes the coarse device summary (old rows → null → "—").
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
      ap.device_summary,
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

revoke all on function public.record_app_presence(text, text, uuid, text) from public;
revoke all on function public.list_admin_activity_for_secret(text, int) from public;

grant execute on function public.record_app_presence(text, text, uuid, text)
  to anon, authenticated, service_role;
grant execute on function public.list_admin_activity_for_secret(text, int)
  to anon, authenticated, service_role;
