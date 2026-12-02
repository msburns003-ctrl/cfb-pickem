-- Player props + week-level prop lock time. Standalone and idempotent: safe to
-- run more than once, and safe on a database that already has other tables.
-- Run it in the Supabase SQL editor BEFORE publishing the code that uses it.
-- Earlier weeks are untouched: they simply have no props.
--
-- Row level security: if supabase_rls_lockdown.sql has already been applied,
-- the two new tables are locked down here the same way (RLS on, no policies,
-- no grants for anon/authenticated). If it hasn't been applied yet, running
-- this is still harmless: the lockdown script will cover these tables too.

begin;

alter table weeks add column if not exists prop_lock_time text;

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

-- Same treatment supabase_rls_lockdown.sql gives every other league table.
-- (Enabling RLS with no policies is safe for the server: service_role bypasses it.)
alter table public.props enable row level security;
alter table public.prop_picks enable row level security;
revoke all privileges on table public.props, public.prop_picks from anon, authenticated;
revoke all privileges on sequence public.props_id_seq, public.prop_picks_id_seq from anon, authenticated;

commit;
