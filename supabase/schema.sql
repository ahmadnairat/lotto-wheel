-- ============================================================================
-- Team Splitter Wheel — Supabase schema
-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run (idempotent).
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.sessions (
  id          text primary key,
  title       text not null,
  teams       jsonb not null,
  bag         jsonb not null default '[]'::jsonb,
  admin_pin   text,
  created_at  timestamptz default now()
);

create table if not exists public.participants (
  id               uuid primary key default gen_random_uuid(),
  session_id       text not null references public.sessions(id) on delete cascade,
  display_name     text not null,
  normalized_name  text not null,
  team_name        text not null,
  created_at       timestamptz default now(),
  unique (session_id, normalized_name)
);

create index if not exists participants_session_idx on public.participants (session_id);

-- ---------------------------------------------------------------------------
-- Row Level Security
--   * sessions: anon can read only non-secret columns (admin_pin and bag stay hidden)
--   * participants: anon can read (used to show "your team" and the admin breakdown)
--   * all writes go through the SECURITY DEFINER RPCs below
-- ---------------------------------------------------------------------------
alter table public.sessions enable row level security;
alter table public.participants enable row level security;

revoke all on table public.sessions from anon, authenticated;
revoke all on table public.participants from anon, authenticated;
grant select (id, title, teams, created_at) on table public.sessions to anon, authenticated;
grant select on table public.participants to anon, authenticated;

drop policy if exists "sessions_public_read" on public.sessions;
create policy "sessions_public_read" on public.sessions
  for select to anon, authenticated using (true);

drop policy if exists "participants_public_read" on public.participants;
create policy "participants_public_read" on public.participants
  for select to anon, authenticated using (true);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.normalize_name(p_name text)
returns text
language sql
immutable
as $$
  select lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'));
$$;

-- Internal PIN check. Raises if the session has a PIN and the supplied one differs.
create or replace function public.assert_admin_pin(p_session_id text, p_admin_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pin text;
  v_found boolean;
begin
  select true, admin_pin into v_found, v_pin from public.sessions where id = p_session_id;
  if not coalesce(v_found, false) then
    raise exception 'SESSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_pin is not null and v_pin <> '' and coalesce(p_admin_pin, '') <> v_pin then
    raise exception 'INVALID_ADMIN_PIN' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- assign_team: atomic, race-free shuffled-bag round-robin with unique names
-- ---------------------------------------------------------------------------
create or replace function public.assign_team(p_session_id text, p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_display     text;
  v_normalized  text;
  v_teams       jsonb;
  v_bag         jsonb;
  v_existing    public.participants%rowtype;
  v_team        text;
begin
  v_display := regexp_replace(btrim(coalesce(p_display_name, '')), '\s+', ' ', 'g');
  v_normalized := lower(v_display);
  if v_normalized = '' then
    raise exception 'NAME_REQUIRED' using errcode = '22023';
  end if;
  if length(v_display) > 80 then
    raise exception 'NAME_TOO_LONG' using errcode = '22023';
  end if;

  -- Serialize every assignment within this session. Concurrent callers wait here.
  select teams, bag into v_teams, v_bag
  from public.sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'SESSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Already assigned (e.g. opened from another device)? Return saved team, bag untouched.
  select * into v_existing
  from public.participants
  where session_id = p_session_id and normalized_name = v_normalized;

  if found then
    return jsonb_build_object(
      'team_name', v_existing.team_name,
      'display_name', v_existing.display_name,
      'already_assigned', true
    );
  end if;

  if jsonb_typeof(v_teams) <> 'array' or jsonb_array_length(v_teams) < 2 then
    raise exception 'NO_TEAMS' using errcode = '22023';
  end if;

  -- Keep only bag entries that are still valid team names.
  if v_bag is null or jsonb_typeof(v_bag) <> 'array' then
    v_bag := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(b.val order by b.ord), '[]'::jsonb) into v_bag
    from jsonb_array_elements(v_bag) with ordinality as b(val, ord)
    where v_teams @> jsonb_build_array(b.val);
  end if;

  -- Refill the bag with all teams in random order when empty.
  if jsonb_array_length(v_bag) = 0 then
    select coalesce(jsonb_agg(to_jsonb(t.val) order by random()), '[]'::jsonb) into v_bag
    from jsonb_array_elements_text(v_teams) as t(val);
  end if;

  -- Pop the first team.
  v_team := v_bag ->> 0;
  select coalesce(jsonb_agg(b.val order by b.ord), '[]'::jsonb) into v_bag
  from jsonb_array_elements(v_bag) with ordinality as b(val, ord)
  where b.ord > 1;

  update public.sessions set bag = v_bag where id = p_session_id;

  insert into public.participants (session_id, display_name, normalized_name, team_name)
  values (p_session_id, v_display, v_normalized, v_team);

  return jsonb_build_object(
    'team_name', v_team,
    'display_name', v_display,
    'already_assigned', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- upsert_session: create or edit a session
--   p_admin_pin      : current PIN (required if the session already has one)
--   p_new_admin_pin  : null = keep existing PIN, '' = remove PIN, other = set PIN
-- ---------------------------------------------------------------------------
create or replace function public.upsert_session(
  p_session_id text,
  p_title text,
  p_teams jsonb,
  p_admin_pin text default null,
  p_new_admin_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id      text := btrim(coalesce(p_session_id, ''));
  v_title   text := btrim(coalesce(p_title, ''));
  v_teams   jsonb;
  v_exists  boolean;
  v_pin     text;
  v_old     jsonb;
begin
  if v_id = '' or v_id !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'INVALID_SESSION_ID' using errcode = '22023';
  end if;
  if v_title = '' then
    v_title := v_id;
  end if;

  -- Clean team names: trim, drop empties, reject duplicates (case-insensitive).
  if p_teams is null or jsonb_typeof(p_teams) <> 'array' then
    raise exception 'INVALID_TEAMS' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x.name) order by x.ord), '[]'::jsonb) into v_teams
  from (
    select regexp_replace(btrim(t.val), '\s+', ' ', 'g') as name, t.ord
    from jsonb_array_elements_text(p_teams) with ordinality as t(val, ord)
  ) x
  where x.name <> '';

  if jsonb_array_length(v_teams) < 2 then
    raise exception 'NEED_TWO_TEAMS' using errcode = '22023';
  end if;
  if (select count(distinct lower(e)) from jsonb_array_elements_text(v_teams) e) <> jsonb_array_length(v_teams) then
    raise exception 'DUPLICATE_TEAM_NAMES' using errcode = '22023';
  end if;

  -- Lock row if it exists (serialize with assign_team).
  select true, admin_pin, teams into v_exists, v_pin, v_old
  from public.sessions where id = v_id for update;

  if coalesce(v_exists, false) then
    if v_pin is not null and v_pin <> '' and coalesce(p_admin_pin, '') <> v_pin then
      raise exception 'INVALID_ADMIN_PIN' using errcode = '42501';
    end if;

    update public.sessions
    set title = v_title,
        teams = v_teams,
        -- If the team list changed, empty the bag so the next round uses the new list.
        bag = case when v_old = v_teams then bag else '[]'::jsonb end,
        admin_pin = case
          when p_new_admin_pin is null then admin_pin
          when btrim(p_new_admin_pin) = '' then null
          else btrim(p_new_admin_pin)
        end
    where id = v_id;

    -- Participants whose team was renamed/removed keep their record; the admin can reset if needed.
  else
    insert into public.sessions (id, title, teams, bag, admin_pin)
    values (
      v_id, v_title, v_teams, '[]'::jsonb,
      nullif(btrim(coalesce(p_new_admin_pin, '')), '')
    );
  end if;

  return public.get_session_public(v_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Public session info (no PIN, no bag)
-- ---------------------------------------------------------------------------
create or replace function public.get_session_public(p_session_id text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', s.id,
    'title', s.title,
    'teams', s.teams,
    'has_pin', (s.admin_pin is not null and s.admin_pin <> ''),
    'created_at', s.created_at
  )
  from public.sessions s
  where s.id = p_session_id;
$$;

-- ---------------------------------------------------------------------------
-- get_session_details: admin view with participants (PIN protected when set)
-- ---------------------------------------------------------------------------
create or replace function public.get_session_details(p_session_id text, p_admin_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  perform public.assert_admin_pin(p_session_id, p_admin_pin);

  select jsonb_build_object(
    'id', s.id,
    'title', s.title,
    'teams', s.teams,
    'has_pin', (s.admin_pin is not null and s.admin_pin <> ''),
    'created_at', s.created_at,
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'display_name', p.display_name,
        'normalized_name', p.normalized_name,
        'team_name', p.team_name,
        'created_at', p.created_at
      ) order by p.created_at, p.display_name)
      from public.participants p
      where p.session_id = s.id
    ), '[]'::jsonb)
  ) into v_result
  from public.sessions s
  where s.id = p_session_id;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- reset_session_participants: clear all assignments and the bag
-- ---------------------------------------------------------------------------
create or replace function public.reset_session_participants(p_session_id text, p_admin_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.assert_admin_pin(p_session_id, p_admin_pin);
  perform 1 from public.sessions where id = p_session_id for update;

  delete from public.participants where session_id = p_session_id;
  update public.sessions set bag = '[]'::jsonb where id = p_session_id;

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- lookup_participant: used on refresh to verify a saved assignment still exists
-- ---------------------------------------------------------------------------
create or replace function public.lookup_participant(p_session_id text, p_display_name text)
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select jsonb_build_object(
    'display_name', p.display_name,
    'normalized_name', p.normalized_name,
    'team_name', p.team_name
  )
  from public.participants p
  where p.session_id = p_session_id
    and p.normalized_name = public.normalize_name(p_display_name);
$$;

-- ---------------------------------------------------------------------------
-- Grants: only the public RPCs are callable by the anon key
-- ---------------------------------------------------------------------------
revoke all on function public.assert_admin_pin(text, text) from public, anon, authenticated;
revoke all on function public.normalize_name(text) from public;

grant execute on function public.assign_team(text, text) to anon, authenticated;
grant execute on function public.upsert_session(text, text, jsonb, text, text) to anon, authenticated;
grant execute on function public.get_session_public(text) to anon, authenticated;
grant execute on function public.get_session_details(text, text) to anon, authenticated;
grant execute on function public.reset_session_participants(text, text) to anon, authenticated;
grant execute on function public.lookup_participant(text, text) to anon, authenticated;

-- Optional: enable realtime for the admin breakdown (ignored if already added).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'participants'
  ) then
    alter publication supabase_realtime add table public.participants;
  end if;
exception when undefined_object then
  null;
end $$;
