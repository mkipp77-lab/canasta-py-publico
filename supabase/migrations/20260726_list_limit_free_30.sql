-- Free / trial / non-active-paid Mi lista cap: 40 → 30.
-- Paid status=active (period ok) stays 60; still ignores alerts_enabled.
-- Existing lists with 31–40 items are NOT trimmed; add beyond 30 raises list_full.

create or replace function public._list_item_limit(p_user_id uuid)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
begin
  if p_user_id is null then
    return 30;
  end if;
  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found then
    return 30;
  end if;
  -- Paid perk: active paid period. Independent of alerts_enabled.
  if rec.status = 'active'
     and (rec.current_period_end is null or rec.current_period_end > now()) then
    return 60;
  end if;
  return 30;
end;
$$;

revoke all on function public._list_item_limit(uuid) from public, anon, authenticated;
