-- 081_menu_log.sql
--
-- What each hall put on the menu, by day and meal, kept for Pulse.
--
-- menu_cache cannot answer "how often was this dish served": it keeps two days,
-- holds a whole parsed page per row, and is service-role only. Pulse needs a
-- long, thin history instead: one row per dish per hall, meal and day. With it,
-- Operations can show how many days a dish was on the menu and what share of
-- plates picked it, which is the overproduction signal Dining cares about.
--
-- Written by /api/dining with the service role each time it scrapes a menu.
-- A rescrape replaces that (university, hall, date), so a menu changed after
-- it was first published does not leave old dishes behind.
--
-- Size: about 3 halls x 150 dishes x 365 days, roughly 160k short rows a year.
-- Nothing here identifies a student.

create table if not exists public.menu_log (
  university  text not null,
  date        date not null,
  hall        text not null,     -- short name, matching meal_history.dining_hall
  meal        text not null check (meal in ('breakfast', 'lunch', 'dinner')),
  item_name   text not null,     -- matching meal_history.items[].name
  station     text,
  primary key (university, date, hall, meal, item_name)
);

create index if not exists menu_log_university_date on public.menu_log (university, date);

-- No policies: only the service role writes or reads the table directly.
-- Admins read it through pulse_menu_appearances below.
alter table public.menu_log enable row level security;

-- Days each dish appeared, per hall and meal, since a date. Returns the dates
-- themselves so Pulse can count plates on exactly those days.
-- Same access rule as get_survey_results: an active admin of that university,
-- or a super admin.
create or replace function public.pulse_menu_appearances(p_university text, p_since date)
returns table (
  item_name  text,
  hall       text,
  meal       text,
  dates      date[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_is_super boolean;
  v_uni      text;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;

  select a.university, a.is_super_admin
    into v_uni, v_is_super
    from public.admin_users a
   where a.user_id = auth.uid() and a.is_active;

  if v_uni is null then raise exception 'unauthorized'; end if;
  if not coalesce(v_is_super, false) and v_uni <> p_university then
    raise exception 'unauthorized';
  end if;

  return query
    select m.item_name, m.hall, m.meal, array_agg(m.date order by m.date)
      from public.menu_log m
     where m.university = p_university
       and m.date >= p_since
       and m.date <= current_date
     group by m.item_name, m.hall, m.meal;
end;
$$;

revoke all on function public.pulse_menu_appearances(text, date) from public, anon;
grant execute on function public.pulse_menu_appearances(text, date) to authenticated;
