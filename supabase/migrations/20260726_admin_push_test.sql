-- Admin-only test Web Push enqueue + immediate claim.
-- The Worker authenticates the hard admin email before calling this secret-gated RPC.

alter table public.notification_outbox
  alter column product_id drop not null;

alter table public.notification_outbox
  add column if not exists kind text not null default 'price_alert';

alter table public.notification_outbox
  drop constraint if exists notification_outbox_kind_check;

alter table public.notification_outbox
  add constraint notification_outbox_kind_check
  check (kind in ('price_alert', 'admin_test'));

create or replace function public.admin_enqueue_push_test_for_secret(
  p_secret text,
  p_scope text,
  p_user_id uuid default null,
  p_email text default null,
  p_title text default 'Prueba de alertas CanastaPY',
  p_body text default 'Mensaje de prueba desde Admin.'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(trim(both from coalesce(p_scope, '')));
  v_user_id uuid := p_user_id;
  v_title text := left(trim(both from coalesce(p_title, '')), 80);
  v_body text := left(trim(both from coalesce(p_body, '')), 180);
  v_target_ids uuid[] := '{}'::uuid[];
  v_targets int := 0;
  v_devices int := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public._assert_cron_secret(p_secret);

  if v_scope not in ('user', 'all') then
    return jsonb_build_object('ok', false, 'error', 'invalid_scope');
  end if;
  if v_title = '' or v_body = '' then
    return jsonb_build_object('ok', false, 'error', 'invalid_message');
  end if;

  if v_scope = 'user' then
    if v_user_id is null and trim(both from coalesce(p_email, '')) <> '' then
      select au.id into v_user_id
      from auth.users au
      where lower(trim(both from coalesce(au.email, ''))) =
        lower(trim(both from p_email))
      limit 1;
    end if;
    if v_user_id is null
      or not exists (select 1 from auth.users au where au.id = v_user_id)
    then
      return jsonb_build_object('ok', false, 'error', 'user_not_found');
    end if;
    v_target_ids := array[v_user_id];
    v_targets := 1;
  else
    select coalesce(array_agg(t.user_id order by t.user_id), '{}'::uuid[])
    into v_target_ids
    from (
      select distinct ps.user_id
      from public.push_subscriptions ps
    ) t;
    v_targets := coalesce(array_length(v_target_ids, 1), 0);
  end if;

  select count(*)::int into v_devices
  from public.push_subscriptions ps
  where ps.user_id = any(v_target_ids);

  if v_devices = 0 then
    return jsonb_build_object(
      'ok', false,
      'error', 'no_push_subscriptions',
      'scope', v_scope,
      'targets', v_targets,
      'devices', 0,
      'items', '[]'::jsonb
    );
  end if;

  with inserted as (
    insert into public.notification_outbox (
      user_id,
      product_id,
      event_id,
      kind,
      dedupe_key,
      title,
      body,
      url,
      status,
      attempts,
      next_attempt_at
    )
    select
      uid,
      null,
      null,
      'admin_test',
      'admin-test:' || uid::text || ':' || gen_random_uuid()::text,
      v_title,
      v_body,
      '/',
      'pending',
      1,
      now() + interval '2 minutes'
    from unnest(v_target_ids) uid
    where exists (
      select 1 from public.push_subscriptions ps where ps.user_id = uid
    )
    returning id, user_id, product_id, event_id, kind, title, body, url, attempts
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'user_id', i.user_id,
      'product_id', i.product_id,
      'event_id', i.event_id,
      'kind', i.kind,
      'title', i.title,
      'body', i.body,
      'url', i.url,
      'attempts', i.attempts,
      'subscriptions', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', ps.id,
            'endpoint', ps.endpoint,
            'p256dh', ps.p256dh,
            'auth', ps.auth
          )
          order by ps.created_at
        )
        from public.push_subscriptions ps
        where ps.user_id = i.user_id
      ), '[]'::jsonb)
    )
    order by i.id
  ), '[]'::jsonb)
  into v_items
  from inserted i;

  return jsonb_build_object(
    'ok', true,
    'scope', v_scope,
    'targets', v_targets,
    'devices', v_devices,
    'items', v_items
  );
end;
$$;

revoke all on function public.admin_enqueue_push_test_for_secret(
  text, text, uuid, text, text, text
) from public;

grant execute on function public.admin_enqueue_push_test_for_secret(
  text, text, uuid, text, text, text
) to anon, authenticated, service_role;
