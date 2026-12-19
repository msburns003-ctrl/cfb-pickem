-- Extra contributions to the College Football Playoff side pot.
-- Standalone and idempotent: safe to run more than once. Run it in the
-- Supabase SQL editor BEFORE publishing the code that uses it.
--
--   playoff_pot_entries.extra_amount
--     Whole dollars a member added on top of the $30 buy-in. Default 0 for
--     every existing row, so the pot total stays $300 + $30 × paid members
--     until an admin records an extra. Non-negative.
--
-- Existing rows and the code that is live today are unaffected: the column
-- is additive and defaulted, and nothing reads it until this code is
-- published. Requires playoff_pot_entries (supabase_migration_playoff.sql).
--
-- Row level security is unchanged: playoff_pot_entries already has RLS on,
-- no policies, and no grants for anon or authenticated. A new column
-- inherits that. This file re-asserts the same lockdown so a re-run cannot
-- leave the table more open than the other league tables.

begin;

alter table public.playoff_pot_entries
  add column if not exists extra_amount integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'playoff_pot_entries_extra_amount_check'
      and conrelid = 'public.playoff_pot_entries'::regclass
  ) then
    alter table public.playoff_pot_entries
      add constraint playoff_pot_entries_extra_amount_check check (extra_amount >= 0);
  end if;
end $$;

alter table public.playoff_pot_entries enable row level security;
revoke all privileges on table public.playoff_pot_entries from anon, authenticated;
revoke all privileges on sequence public.playoff_pot_entries_id_seq from anon, authenticated;

commit;
