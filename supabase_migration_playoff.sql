-- College Football Playoff side pot. Standalone and idempotent: safe to run
-- more than once, and safe on a database that already has the other tables.
-- Run it in the Supabase SQL editor BEFORE publishing the code that uses it.
--
--   weeks.is_playoff           false for every existing week. A playoff week's
--                              graded game picks count toward the side pot.
--                              Grading and season standings are unchanged.
--   playoff_pot_entries        one row per member per season. `paid` is the
--                              $30 buy-in. No row means not in the pot.
--                              `extra_amount` is extra dollars on top of that
--                              buy-in (default 0). The pot is $300 plus $30
--                              times paid members plus those extras.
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
  extra_amount integer not null default 0,
  unique (season_year, user_id)
);

-- Existing databases already have the table from an earlier run of this
-- file. Adding the column here is a no-op once it exists. The standalone
-- supabase_migration_playoff_extra.sql does the same ALTER for a database
-- that already ran the original playoff migration.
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
