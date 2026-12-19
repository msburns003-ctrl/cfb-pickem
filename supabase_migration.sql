-- CFB Pick'em schema (Postgres / Supabase)
-- The Express server is the only client of these tables. It connects with
-- the Supabase secret key (SUPABASE_SERVICE_ROLE_KEY), which bypasses row
-- level security. The browser never talks to Supabase.
--
-- Do not disable row level security. The lockdown script is
-- supabase_rls_lockdown.sql and must be run only after the live server is
-- using that secret key. Re-running this file does not turn RLS off.

create table if not exists users (
  id serial primary key,
  name text not null,
  email text not null unique,
  password_hash text not null,
  is_admin boolean not null default false,
  auth_token text,
  must_change_password boolean not null default true
);

create table if not exists weeks (
  id serial primary key,
  season_year integer not null,
  week_number integer not null,
  label text not null,
  pick_deadline text not null,
  money_game_count integer not null default 2,
  status text not null default 'setup' check (status in ('setup','open','locked','graded')),
  payout_amount double precision,
  payout_paid boolean not null default false,
  money_games_assigned boolean not null default false,
  upset_pick_enabled boolean not null default true,
  lock_of_week_enabled boolean not null default false,
  prop_lock_time text,
  is_playoff boolean not null default false
);

create table if not exists games (
  id serial primary key,
  week_id integer not null references weeks(id),
  source_fixture_id text,
  away_team text not null,
  home_team text not null,
  away_rank integer,
  home_rank integer,
  favorite_team text not null,
  spread double precision not null,
  kickoff text not null,
  broadcast text,
  pick_type text not null check (pick_type in ('SU','ATS')),
  is_selected boolean not null default false,
  sort_order integer not null default 0,
  status text not null default 'scheduled' check (status in ('scheduled','final')),
  away_score integer,
  home_score integer,
  winner text,
  ats_result text check (ats_result in ('favorite','underdog','push')),
  is_money_game boolean not null default false,
  point_value integer check (point_value is null or point_value between 1 and 10)
);

create table if not exists picks (
  id serial primary key,
  game_id integer not null references games(id),
  user_id integer not null references users(id),
  selected_team text not null,
  is_correct boolean,
  points_earned integer,
  is_lock boolean not null default false,
  submitted_at text not null,
  unique (game_id, user_id)
);

create table if not exists upset_picks (
  id serial primary key,
  week_id integer not null references weeks(id),
  user_id integer not null references users(id),
  game_id integer not null references games(id),
  underdog_team text not null,
  favorite_team text not null,
  spread double precision not null,
  result text not null default 'pending' check (result in ('pending','win','loss','push')),
  points_earned integer not null default 0,
  submitted_at text not null,
  unique (week_id, user_id)
);

create table if not exists props (
  id serial primary key,
  week_id integer not null references weeks(id),
  game_id integer references games(id), -- context only; props lock at the week's prop lock time
  player_name text not null,
  team text,
  stat_label text not null,
  line double precision not null,
  points integer not null default 1,
  sort_order integer not null default 0,
  actual_value double precision,
  result text not null default 'pending' check (result in ('pending','over','under','push')),
  source text
);

create table if not exists prop_picks (
  id serial primary key,
  prop_id integer not null references props(id),
  user_id integer not null references users(id),
  selection text not null check (selection in ('over','under')),
  is_correct boolean,
  points_earned integer,
  submitted_at text not null,
  unique (prop_id, user_id)
);

-- Week-level settings and Lock of the Week. Run this on an existing database
-- BEFORE publishing the code that uses it (safe to run more than once).
-- Defaults keep every earlier week exactly as it was: upset pick on, lock off.
alter table weeks add column if not exists upset_pick_enabled boolean not null default true;
alter table weeks add column if not exists lock_of_week_enabled boolean not null default false;
alter table picks add column if not exists is_lock boolean not null default false;
alter table weeks add column if not exists prop_lock_time text;
-- Playoff weeks (false = a regular week). Also in supabase_migration_playoff.sql.
alter table weeks add column if not exists is_playoff boolean not null default false;
-- Per-game point values (null = legacy: 2 for a money game, else 1).
-- Also in supabase_migration_point_value.sql (standalone).
alter table games add column if not exists point_value integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'games_point_value_check') then
    alter table games add constraint games_point_value_check check (point_value is null or point_value between 1 and 10);
  end if;
end $$;
-- Player props: see also supabase_migration_props.sql (standalone, same SQL).

-- RLS is intentionally not disabled here. See supabase_rls_lockdown.sql.

-- Cristo-Ball (season-long preseason predictions)
create table if not exists cristo_ball_entries (
  id serial primary key,
  user_id integer not null references users(id),
  season_year integer not null,
  picks jsonb not null default '{}'::jsonb,
  season_answers jsonb not null default '{}'::jsonb,
  choice_picks jsonb not null default '{}'::jsonb,
  win_total_picks jsonb not null default '{}'::jsonb,
  national_champ_pick text,
  playoff_picks jsonb not null default '[]'::jsonb,
  tiebreaker_guess integer,
  points_earned integer,
  points_breakdown jsonb,
  submitted_at timestamptz not null,
  updated_at timestamptz not null,
  unique (user_id, season_year)
);

create table if not exists cristo_ball_results (
  id serial primary key,
  season_year integer not null unique,
  actual_picks jsonb not null default '{}'::jsonb,
  actual_season_answers jsonb not null default '{}'::jsonb,
  actual_choice_picks jsonb not null default '{}'::jsonb,
  actual_win_totals jsonb not null default '{}'::jsonb,
  actual_national_champ text,
  actual_playoff_teams jsonb not null default '[]'::jsonb,
  actual_tiebreaker integer,
  graded_at timestamptz
);

-- Playoff side pot buy-in, one row per member per season. See
-- supabase_migration_playoff.sql (standalone, same SQL, plus the lockdown).
-- extra_amount is extra dollars on top of the $30 buy-in; see
-- supabase_migration_playoff_extra.sql.
create table if not exists playoff_pot_entries (
  id serial primary key,
  user_id integer not null references users(id) on delete cascade,
  season_year integer not null,
  paid boolean not null default false,
  extra_amount integer not null default 0,
  unique (season_year, user_id)
);

alter table playoff_pot_entries add column if not exists extra_amount integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'playoff_pot_entries_extra_amount_check'
      and conrelid = 'public.playoff_pot_entries'::regclass
  ) then
    alter table playoff_pot_entries
      add constraint playoff_pot_entries_extra_amount_check check (extra_amount >= 0);
  end if;
end $$;

create index if not exists playoff_pot_entries_user_id_idx on playoff_pot_entries (user_id);

-- RLS is intentionally not disabled here. See supabase_rls_lockdown.sql.
