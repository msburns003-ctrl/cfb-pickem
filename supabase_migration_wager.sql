-- Wager game support (Army-Navy wager pick). Standalone and idempotent: safe to
-- run more than once. Run it in the Supabase SQL editor BEFORE publishing the
-- code that uses it.
--
--   games.is_wager_game  false for every existing game. A wager game scores
--                        +wager when the pick is right and -wager when it is
--                        wrong (0 on a push), instead of the game's point value.
--   picks.wager          null for every existing pick. 1-5 points risked on a
--                        wager game. Null on a wager game counts as 1.
--
-- Existing rows and the code that is live today are unaffected: both columns are
-- additive, nullable or defaulted, and nothing reads them yet.
--
-- Row level security is unchanged: `games` and `picks` are already covered by
-- supabase_rls_lockdown.sql (RLS on, no policies, no grants for anon or
-- authenticated), and new columns inherit that. No new tables, so nothing to lock down.

begin;

alter table games add column if not exists is_wager_game boolean not null default false;
alter table picks add column if not exists wager integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'picks_wager_check') then
    alter table picks
      add constraint picks_wager_check check (wager is null or wager between 1 and 5);
  end if;
end $$;

commit;
