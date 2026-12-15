-- SideShots schema. Applied to project gjbqdiyverxyvjpffova on 2026-12-15.
create extension if not exists pgcrypto with schema extensions;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  theme text not null default 'vice',
  created_at timestamptz not null default now()
);

create table public.quests (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'Unnamed spot',
  game text not null default '',
  area text not null default '',
  code text not null default '',
  notes text not null default '',
  url text not null default '',
  steps jsonb not null default '[]'::jsonb,
  loot jsonb not null default '[]'::jsonb,
  imgs text[] not null default '{}',          -- storage paths in the "shots" bucket
  post text,                                  -- groups quests that came from the same screenshot
  post_title text not null default '',
  done boolean not null default false,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index quests_user_idx on public.quests(user_id, created_at desc);

create table public.shares (
  token text primary key default translate(encode(extensions.gen_random_bytes(12),'base64'),'+/=','-_'),
  owner uuid not null unique default auth.uid() references auth.users(id) on delete cascade,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default current_date,
  shots int not null default 0,
  primary key (user_id, day)
);

alter table public.profiles enable row level security;
alter table public.quests enable row level security;
alter table public.shares enable row level security;
alter table public.ai_usage enable row level security;

create policy "own profile read" on public.profiles for select to authenticated using ((select auth.uid()) = id);
create policy "own profile insert" on public.profiles for insert to authenticated with check ((select auth.uid()) = id);
create policy "own profile update" on public.profiles for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "own quests read" on public.quests for select to authenticated using ((select auth.uid()) = user_id);
create policy "own quests insert" on public.quests for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own quests update" on public.quests for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own quests delete" on public.quests for delete to authenticated using ((select auth.uid()) = user_id);

create policy "own share read" on public.shares for select to authenticated using ((select auth.uid()) = owner);
create policy "own share insert" on public.shares for insert to authenticated with check ((select auth.uid()) = owner);
create policy "own share update" on public.shares for update to authenticated using ((select auth.uid()) = owner) with check ((select auth.uid()) = owner);
create policy "own share delete" on public.shares for delete to authenticated using ((select auth.uid()) = owner);

create policy "own usage read" on public.ai_usage for select to authenticated using ((select auth.uid()) = user_id);

create function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
create trigger quests_touch before update on public.quests for each row execute function public.touch_updated_at();

create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'display_name',''), split_part(new.email,'@',1)));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Read-only board for a share link. Works for signed-out visitors.
create function public.get_shared_board(p_token text) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'owner', s.owner,
    'name', coalesce(p.display_name, 'A friend'),
    'theme', coalesce(p.theme, 'vice'),
    'quests', coalesce((select json_agg(json_build_object(
        'id', q.id, 'title', q.title, 'game', q.game, 'area', q.area, 'code', q.code, 'notes', q.notes, 'url', q.url,
        'steps', q.steps, 'loot', q.loot, 'imgs', q.imgs, 'post', q.post, 'post_title', q.post_title,
        'done', q.done, 'created_at', q.created_at) order by q.created_at desc)
      from public.quests q where q.user_id = s.owner), '[]'::json))
  from public.shares s left join public.profiles p on p.id = s.owner
  where s.token = p_token and s.active
$$;
revoke all on function public.get_shared_board(text) from public;
grant execute on function public.get_shared_board(text) to anon, authenticated;

create function public.is_shared_owner(p_owner text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shares s where s.active and s.owner::text = p_owner)
$$;
revoke all on function public.is_shared_owner(text) from public;
grant execute on function public.is_shared_owner(text) to anon, authenticated;

-- Daily AI cap, bumped by the read-shot edge function with the caller's JWT.
create function public.bump_ai_usage_v2(p_shots int, p_limit int) returns int
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); n int;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if p_shots < 1 or p_shots > 10 then raise exception 'bad shot count'; end if;
  insert into public.ai_usage(user_id, day, shots) values (uid, current_date, p_shots)
  on conflict (user_id, day) do update set shots = public.ai_usage.shots + excluded.shots
  returning shots into n;
  if n > p_limit then
    update public.ai_usage set shots = shots - p_shots where user_id = uid and day = current_date;
    return -1;
  end if;
  return n;
end $$;
revoke all on function public.bump_ai_usage_v2(int,int) from public;
grant execute on function public.bump_ai_usage_v2(int,int) to authenticated;

-- Screenshots: private bucket, one folder per user, readable by anyone while the owner shares.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shots', 'shots', false, 10485760, array['image/jpeg','image/png','image/webp']);

create policy "shots owner read" on storage.objects for select to authenticated
  using (bucket_id = 'shots' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "shots shared read v2" on storage.objects for select to anon, authenticated
  using (bucket_id = 'shots' and public.is_shared_owner((storage.foldername(name))[1]));
create policy "shots owner insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'shots' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "shots owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'shots' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Supabase grants new functions to anon/authenticated by default; keep only the intended ones.
revoke execute on function public.bump_ai_usage_v2(int,int) from anon;
revoke execute on function public.handle_new_user() from anon, authenticated;
revoke execute on function public.touch_updated_at() from anon, authenticated;
