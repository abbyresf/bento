-- UC Berkeley (Cal Dining).
--
-- Widens the menu health log's school check, the only list of schools in the database, as 067, 083 and 084
-- did. It only widens, so it is safe to apply before Berkeley is launched. The school id is 'uc-berkeley',
-- the one src/data/universities.js has always used.
--
-- The unapplied Rutgers migration (077, formerly 070_rutgers) rewrites this same constraint. Give it this
-- whole list before it is applied.
--
-- Independent of the other migrations. Safe to run more than once.

alter table public.menu_health_log drop constraint if exists menu_health_log_university_check;
alter table public.menu_health_log
  add constraint menu_health_log_university_check
  check (university in ('brandeis', 'tufts', 'bu', 'rutgers', 'mit', 'emerson', 'stonehill', 'uc-berkeley'));
