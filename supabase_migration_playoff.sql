-- College Football Playoff side pot. Standalone and idempotent: safe to run
-- more than once, and safe on a database that already has the other tables.
-- Run it in the Supabase SQL editor BEFORE publishing the code that uses it.
--
--   weeks.is_playoff           false for every existing week. A playoff week's
--                              graded game picks count toward the side pot.
--                              Grading and season standings are unchanged.
--   playoff_pot_entries        one row per member per season. `paid` is the
--                              $30 buy-in. No row means not in the pot.
--                              The pot is $300 plus $30 times paid members.
--
-- Existing rows are unaffected: the new column is defaulted, and nothing
-- reads the new table until this code is published.
--
-- Row level security: if supabase_rls_lockdown.sql has already been applied,
-- the new table is locked down here the same way (RLS on, no policies, no
-- grants for anon/authenticated). If it hasn't, running this is still
-- harmless: the lockdown script covers this table too. The new column on
-- `weeks` inherits that table's existing lockdown.

begin;

alter table weeks add column if not exists is_playoff boolean not null default false;

create table if not exists playoff_pot_entries (
  id serial primary key,
  user_id integer not null references users(id) on delete cascade,
  season_year integer not null,
  paid boolean not null default false,
  unique (season_year, user_id)
);

-- The unique constraint leads with season_year, which is how the standings
-- query reads the table. The user_id index covers the foreign key (deletes
-- of a member, and the cascade above).
create index if not exists playoff_pot_entries_user_id_idx on playoff_pot_entries (user_id);

-- Same treatment supabase_rls_lockdown.sql gives every other league table.
-- (Enabling RLS with no policies is safe for the server: service_role bypasses it.)
alter table public.playoff_pot_entries enable row level security;
revoke all privileges on table public.playoff_pot_entries from anon, authenticated;
revoke all privileges on sequence public.playoff_pot_entries_id_seq from anon, authenticated;

commit;
