-- Historical tab: past seasons (2014-2025) imported from the league's old Google Sheets.
-- Standalone and idempotent: safe to run more than once, and safe on a database
-- that already has the other tables. Run it in the Supabase SQL editor BEFORE
-- publishing the code that reads it (the app also tolerates the tables being
-- absent: the History page just shows "not available yet").
-- Then run script/seed-history.sql to load the data. Nothing in the app runs either file.
--
-- Row level security: same treatment supabase_rls_lockdown.sql gives every other
-- league table. RLS on, no policies, no grants for anon/authenticated. Only the
-- server (secret / service_role key, which bypasses RLS) reads these tables, which
-- matches how users, weeks, picks and the rest work. There are no public read policies.
--
-- Extensible: weekly data for more seasons (2016-2022 once found) is just more rows
-- in historical_weekly_scores. No schema change needed.

begin;

-- One row per past season. status 'no_season' marks a year nobody played (2020, COVID).
create table if not exists historical_seasons (
  season_year integer primary key,
  status text not null default 'final' check (status in ('final','no_season')),
  has_weekly boolean not null default false,
  source text,
  note text
);

-- One row per person who ever played, including former players with no app account.
-- user_id links to a current member when there is one.
create table if not exists historical_players (
  id serial primary key,
  display_name text not null unique,
  user_id integer references users(id),
  notes text
);

-- Old spellings and nicknames that map to a player (Mike R -> Little Mike, Luke -> Juke).
create table if not exists player_aliases (
  alias text primary key,
  player_id integer not null references historical_players(id)
);

-- Final standings: one row per player per season.
create table if not exists historical_results (
  id serial primary key,
  season_year integer not null references historical_seasons(season_year),
  player_id integer not null references historical_players(id),
  source_name text, -- the name exactly as the old sheet spelled it
  rank integer not null,
  regular_season_points integer,
  playoff_points integer, -- null when the old sheet did not split it out
  total_points integer not null,
  withdrawn boolean not null default false,
  payout double precision,
  unique (season_year, player_id)
);

-- Weekly points where the old sheets have them (2015, 2023-2025). A week a player
-- did not play has no row.
create table if not exists historical_weekly_scores (
  id serial primary key,
  season_year integer not null references historical_seasons(season_year),
  week_number integer not null,
  player_id integer not null references historical_players(id),
  points integer not null,
  unique (season_year, week_number, player_id)
);

create index if not exists historical_results_player_idx on historical_results(player_id);
create index if not exists historical_weekly_player_idx on historical_weekly_scores(player_id);

alter table public.historical_seasons enable row level security;
alter table public.historical_players enable row level security;
alter table public.player_aliases enable row level security;
alter table public.historical_results enable row level security;
alter table public.historical_weekly_scores enable row level security;
revoke all privileges on table public.historical_seasons, public.historical_players, public.player_aliases, public.historical_results, public.historical_weekly_scores from anon, authenticated;
revoke all privileges on sequence public.historical_players_id_seq, public.historical_results_id_seq, public.historical_weekly_scores_id_seq from anon, authenticated;

commit;
