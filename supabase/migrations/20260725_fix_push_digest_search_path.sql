-- Fix push register/unregister: digest() lives in extensions schema.
-- SECURITY DEFINER funcs with search_path=public could not resolve digest(),
-- so iOS/Android permission succeeded but device never saved.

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
  v_hash := encode(
    extensions.digest(left(trim(both from coalesce(p_endpoint, '')), 2000), 'sha256'),
    'hex'
  );
  delete from public.push_subscriptions
  where user_id = p_user_id and endpoint_hash = v_hash;
  get diagnostics deleted = row_count;
  return jsonb_build_object('ok', true, 'removed', deleted > 0);
end;
$$;

revoke all on function public.register_push_subscription_for_user(text, uuid, text, text, text, text) from public;
revoke all on function public.unregister_push_subscription_for_user(text, uuid, text) from public;
grant execute on function public.register_push_subscription_for_user(text, uuid, text, text, text, text)
  to anon, authenticated, service_role;
grant execute on function public.unregister_push_subscription_for_user(text, uuid, text)
  to anon, authenticated, service_role;
