-- Per-game point values. Standalone and idempotent: safe to run more than once.
-- Run it in the Supabase SQL editor BEFORE publishing the code that uses it.
-- Null (the default for every existing game) keeps the old rule: 2 points for a
-- money game, otherwise 1, so earlier weeks grade exactly as before.
--
-- Row level security is unchanged: `games` is already covered by
-- supabase_rls_lockdown.sql, and a new column inherits it.

begin;

alter table games add column if not exists point_value integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'games_point_value_check') then
    alter table games
      add constraint games_point_value_check check (point_value is null or point_value between 1 and 10);
  end if;
end $$;

commit;
