-- Paid Mi lista cap (60) must follow status=active + unexpired period only.
-- Pausing alert notifications (alerts_enabled=false) must not drop the perk to 40.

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
    return 40;
  end if;
  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found then
    return 40;
  end if;
  -- Paid perk: active paid period. Independent of alerts_enabled.
  if rec.status = 'active'
     and (rec.current_period_end is null or rec.current_period_end > now()) then
    return 60;
  end if;
  return 40;
end;
$$;

revoke all on function public._list_item_limit(uuid) from public, anon, authenticated;
