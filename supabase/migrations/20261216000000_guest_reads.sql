-- Screenshot reads for players without an account, limited per network and in total per day.
create table public.guest_usage (
  key text not null,
  day date not null default current_date,
  shots int not null default 0,
  primary key (key, day)
);
alter table public.guest_usage enable row level security; -- no policies: only the service role touches it

create function public.bump_guest_usage(p_key text, p_shots int, p_limit int, p_total int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare n int; t int;
begin
  if p_shots < 1 or p_shots > 10 then return false; end if;
  select coalesce(sum(shots), 0) into t from public.guest_usage where day = current_date;
  if t + p_shots > p_total then return false; end if;
  insert into public.guest_usage(key, day, shots) values (p_key, current_date, p_shots)
  on conflict (key, day) do update set shots = public.guest_usage.shots + excluded.shots
  returning shots into n;
  if n > p_limit then
    update public.guest_usage set shots = shots - p_shots where key = p_key and day = current_date;
    return false;
  end if;
  return true;
end $$;
revoke all on function public.bump_guest_usage(text,int,int,int) from public, anon, authenticated;
grant execute on function public.bump_guest_usage(text,int,int,int) to service_role;
