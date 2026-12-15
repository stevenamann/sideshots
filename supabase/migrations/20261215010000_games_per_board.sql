-- One board per game, each with its own theme. Applied 2026-12-15.
create table public.games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  theme text not null default 'classic',
  created_at timestamptz not null default now(),
  opened_at timestamptz not null default now()
);
create index games_user_idx on public.games(user_id, opened_at desc);
alter table public.games enable row level security;
create policy "own games read" on public.games for select to authenticated using ((select auth.uid()) = user_id);
create policy "own games insert" on public.games for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own games update" on public.games for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own games delete" on public.games for delete to authenticated using ((select auth.uid()) = user_id);

alter table public.quests add column game_id uuid references public.games(id) on delete cascade;
create index quests_game_idx on public.quests(game_id);

-- Existing quests were moved into one board per distinct quest.game (see project history).

create function public.get_shared_games(p_token text) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'owner', s.owner,
    'name', coalesce(p.display_name, 'A friend'),
    'games', coalesce((select json_agg(json_build_object('id', g.id, 'name', g.name, 'theme', g.theme) order by g.opened_at desc)
      from public.games g where g.user_id = s.owner), '[]'::json),
    'quests', coalesce((select json_agg(json_build_object(
        'id', q.id, 'game_id', q.game_id, 'title', q.title, 'game', q.game, 'area', q.area, 'code', q.code, 'notes', q.notes, 'url', q.url,
        'steps', q.steps, 'loot', q.loot, 'imgs', q.imgs, 'post', q.post, 'post_title', q.post_title,
        'done', q.done, 'created_at', q.created_at) order by q.created_at desc)
      from public.quests q where q.user_id = s.owner), '[]'::json))
  from public.shares s left join public.profiles p on p.id = s.owner
  where s.token = p_token and s.active
$$;
revoke all on function public.get_shared_games(text) from public;
grant execute on function public.get_shared_games(text) to anon, authenticated;
