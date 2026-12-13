-- First-login welcome / plans modal.
-- Server-side flag so the overlay shows once per ACCOUNT (not once per browser).
-- Kept out of alert_subscriptions on purpose: a brand-new user has no
-- subscription row yet, and creating one early would fake a trial/expired state.
-- Pattern: RLS deny-all + SECURITY DEFINER RPCs called by the Worker with CRON_SECRET.

create table if not exists public.user_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  welcome_seen_at timestamptz,
  welcome_seen_variant text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_prefs enable row level security;
drop policy if exists user_prefs_deny_all on public.user_prefs;
create policy user_prefs_deny_all on public.user_prefs
  for all to anon, authenticated
  using (false) with check (false);

create or replace function public.get_user_prefs_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  rec public.user_prefs%rowtype;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  select * into rec from public.user_prefs where user_id = p_user_id;
  if not found then
    return jsonb_build_object(
      'ok', true,
      'welcome_seen_at', null,
      'welcome_seen_variant', null
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'welcome_seen_at', rec.welcome_seen_at,
    'welcome_seen_variant', rec.welcome_seen_variant
  );
end;
$$;

-- Idempotent: the first close wins, so reopening «Ver planes» later never
-- rewrites the original timestamp/variant.
create or replace function public.mark_welcome_seen_for_user(
  p_secret text,
  p_user_id uuid,
  p_variant text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_variant text := nullif(left(coalesce(p_variant, ''), 40), '');
  v_seen timestamptz;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  insert into public.user_prefs (user_id, welcome_seen_at, welcome_seen_variant)
  values (p_user_id, now(), v_variant)
  on conflict (user_id) do update
    set welcome_seen_at = coalesce(user_prefs.welcome_seen_at, excluded.welcome_seen_at),
        welcome_seen_variant = coalesce(user_prefs.welcome_seen_variant, excluded.welcome_seen_variant),
        updated_at = now()
  returning welcome_seen_at into v_seen;

  return jsonb_build_object('ok', true, 'welcome_seen_at', v_seen);
end;
$$;

revoke all on function public.get_user_prefs_for_user(text, uuid) from public;
revoke all on function public.mark_welcome_seen_for_user(text, uuid, text) from public;
grant execute on function public.get_user_prefs_for_user(text, uuid) to anon, authenticated, service_role;
grant execute on function public.mark_welcome_seen_for_user(text, uuid, text) to anon, authenticated, service_role;
