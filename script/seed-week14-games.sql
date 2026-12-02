-- Week 14 game setup (NOT run automatically; run by hand in the Supabase SQL
-- editor after supabase_migration_point_value.sql, once Week 14's games are
-- imported). Safe to run more than once: it only sets fixed values.
--
--   * every game in the week is picked against the spread (pick_type = 'ATS')
--   * no money games (money_game_count = 0)
--   * 3 points: Texas @ Georgia (SEC), Wake Forest @ Miami (ACC),
--     Texas Tech @ Utah (Big 12), UCLA @ Indiana (Big Ten)
--   * 2 points: every other game in the week
--   * no bonus upset pick, Lock of the Week on
--
-- Games are matched by team names (the same spelling as the props seed). If a
-- 3-point game isn't found it quietly becomes a 2-point game, so check the
-- result at the end: exactly four rows should show 3.
--
-- Nothing here touches picks or scores. If the week has already been graded,
-- the lock setting can't be turned on through the app, and regrading would
-- re-score it: run this before picks open.

begin;

update weeks
set money_game_count = 0,
    upset_pick_enabled = false,
    lock_of_week_enabled = true,
    money_games_assigned = false
where season_year = 2026 and week_number = 14;

update games g
set pick_type = 'ATS',
    is_money_game = false,
    point_value = case
      when (g.away_team, g.home_team) in (
        ('Texas', 'Georgia'),
        ('Wake Forest', 'Miami'),
        ('Texas Tech', 'Utah'),
        ('UCLA', 'Indiana')
      ) then 3
      else 2
    end
from weeks w
where g.week_id = w.id and w.season_year = 2026 and w.week_number = 14;

commit;

-- Result: every game with its type and value (selected games are the slate).
select g.id, g.away_team || ' @ ' || g.home_team as game, g.is_selected, g.pick_type, g.point_value, g.is_money_game
from games g
join weeks w on w.id = g.week_id and w.season_year = 2026 and w.week_number = 14
order by g.is_selected desc, g.point_value desc, g.kickoff, g.sort_order;

-- And the week's settings:
select week_number, money_game_count, upset_pick_enabled, lock_of_week_enabled, money_games_assigned
from weeks where season_year = 2026 and week_number = 14;
