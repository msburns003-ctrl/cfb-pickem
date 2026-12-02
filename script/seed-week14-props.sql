-- Week 14 player props (NOT run automatically; run by hand in the Supabase SQL
-- editor after supabase_migration_props.sql, once Week 14's games are imported).
-- 1 point each. Source: FanDuel lines checked Dec 2, 2026 8:30am ET.
--
-- The week is found by season_year = 2026 and week_number = 14; each prop's
-- game (display context only) by its team names in that week's games. A game
-- that isn't found leaves game_id null. Safe to run twice: a prop already in
-- the week with the same player and stat is skipped.
--
-- Props lock together at the week's prop lock time. Unless an admin sets one,
-- that is the earliest kickoff of the week's selected games (Fri Dec 4, 6:00 PM
-- ET, Jacksonville State @ Liberty, 2026-12-04T23:00:00Z).

insert into props (week_id, game_id, player_name, team, stat_label, line, points, sort_order, source)
select w.id, g.id, v.player_name, v.team, v.stat_label, v.line, 1, v.sort_order,
       'FanDuel, checked Dec 2, 2026 8:30am ET'
from weeks w
cross join (values
  (1, 'Arch Manning',   'Texas',   'Passing Yards',   194.5, 'Texas',      'Georgia'),
  (2, 'Malachi Toney',  'Miami',   'Receiving Yards',  85.5, 'Wake Forest', 'Miami'),
  (3, 'Charlie Becker', 'Indiana', 'Receiving Yards',  89.5, 'UCLA',       'Indiana'),
  (4, 'Gunner Stockton','Georgia', 'Passing Yards',   220.5, 'Texas',      'Georgia'),
  (5, 'Devon Dampier',  'Utah',    'Passing Yards',   231.5, 'Texas Tech', 'Utah')
) as v(sort_order, player_name, team, stat_label, line, away_team, home_team)
left join games g on g.week_id = w.id and g.away_team = v.away_team and g.home_team = v.home_team
where w.season_year = 2026 and w.week_number = 14
  and not exists (
    select 1 from props p
    where p.week_id = w.id and p.player_name = v.player_name and p.stat_label = v.stat_label
  );

-- Check afterwards (every row should show a game):
-- select p.sort_order, p.player_name, p.stat_label, p.line, g.away_team || ' @ ' || g.home_team as game
-- from props p left join games g on g.id = p.game_id
-- join weeks w on w.id = p.week_id and w.season_year = 2026 and w.week_number = 14
-- order by p.sort_order;
