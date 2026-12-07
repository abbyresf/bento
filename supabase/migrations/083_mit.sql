-- MIT (Bon Appétit).
--
-- Menus, ratings and profiles already carry a free-text `university` ('mit'), so the only thing in the database
-- that lists schools is the menu health log's check constraint. This widens it. It only widens, so it is safe to
-- apply before MIT is launched.
--
-- 'rutgers' is listed too. The unapplied Rutgers migration (077, formerly 070_rutgers) rewrites this same
-- constraint, so whichever runs last decides the list. Add 'mit' to 077 before it is applied.
--
-- Independent of the other migrations. Safe to run more than once.

alter table public.menu_health_log drop constraint if exists menu_health_log_university_check;
alter table public.menu_health_log
  add constraint menu_health_log_university_check
  check (university in ('brandeis', 'tufts', 'bu', 'rutgers', 'mit'));
