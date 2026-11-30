-- 082_pulse_scale.sql
--
-- Pulse's numbers, computed in the database.
--
-- Pulse used to read raw rows into the browser: it fetched every student id
-- for the school, put them all into one request (`user_id=in.(...)`), and
-- pulled each matching meal_history row. That stops working at a few hundred
-- students. The request URL outgrows what the API accepts, and PostgREST
-- returns at most 1,000 rows, so anything past that was silently left out of
-- every chart. A pilot at Brandeis means thousands of students and tens of
-- thousands of plates a month.
--
-- These functions return totals only: no student ids, no individual plates.
-- That is also the rule Pulse is meant to keep (dining sees aggregates, never
-- rows). Same access check as get_survey_results: an active admin of that
-- university, or a super admin. Research-cohort students are left out, as the
-- browser path did.
--
-- The arithmetic mirrors src/lib/pulseBuild.js line for line, and
-- scripts/check-pulse-sql.mjs runs both over the same rows to keep them equal.
-- Dates, weekdays and hours use p_tz, the school's time zone.

-- ── Access check ────────────────────────────────────────────────────────────

create or replace function public.pulse_assert_admin(p_university text)
returns void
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
end;
$$;

revoke all on function public.pulse_assert_admin(text) from public, anon, authenticated;

-- ── Overview ────────────────────────────────────────────────────────────────

create or replace function public.pulse_overview(p_university text, p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := now() - make_interval(days => p_days);
  v_prev  timestamptz := now() - make_interval(days => 2 * p_days);
  v_out   jsonb;
begin
  perform public.pulse_assert_admin(p_university);
  if p_days is null or p_days < 1 or p_days > 366 then raise exception 'invalid window'; end if;

  with students as (
    select p.id, coalesce(p.is_installed, false) as installed
      from public.profiles p
     where p.university = p_university and not coalesce(p.research_cohort, false)
  ),
  plates as (
    select mh.user_id, mh.confirmed_at >= v_start as cur
      from public.meal_history mh
      join students s on s.id = mh.user_id
     where mh.confirmed_at >= v_prev
  )
  select jsonb_build_object(
    'totalStudents',     (select count(*) from students),
    'installedStudents', (select count(*) from students where installed),
    'active',            (select count(distinct user_id) from plates where cur),
    'meals',             (select count(*) from plates where cur),
    'prevActive',        (select count(distinct user_id) from plates where not cur),
    'prevMeals',         (select count(*) from plates where not cur)
  ) into v_out;
  return v_out;
end;
$$;

-- ── Dietary needs ───────────────────────────────────────────────────────────

create or replace function public.pulse_dietary(p_university text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  perform public.pulse_assert_admin(p_university);
  select jsonb_build_object(
    'total',       count(*),
    'vegetarian',  count(*) filter (where d.vegetarian),
    'vegan',       count(*) filter (where d.vegan),
    'gluten_free', count(*) filter (where d.gluten_free),
    'dairy_free',  count(*) filter (where d.dairy_free),
    'nut_free',    count(*) filter (where d.nut_free),
    'halal',       count(*) filter (where d.halal),
    'kosher',      count(*) filter (where d.kosher)
  ) into v_out
    from public.dietary_restrictions d
    join public.profiles p on p.id = d.user_id
   where p.university = p_university and not coalesce(p.research_cohort, false);
  return v_out;
end;
$$;

-- ── Meal analytics ──────────────────────────────────────────────────────────

create or replace function public.pulse_meal_analytics(
  p_university text,
  p_days       integer,
  p_tz         text default 'America/New_York'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := now() - make_interval(days => p_days);
  v_prev  timestamptz := now() - make_interval(days => 2 * p_days);
  v_since date        := ((now() - make_interval(days => p_days)) at time zone p_tz)::date;
  v_today date        := (now() at time zone p_tz)::date;
  v_out   jsonb;
begin
  perform public.pulse_assert_admin(p_university);
  if p_days is null or p_days < 1 or p_days > 366 then raise exception 'invalid window'; end if;

  with plates as (
    select mh.id, mh.user_id, mh.meal_date, mh.dining_hall,
           mh.confirmed_at >= v_start                               as cur,
           (mh.confirmed_at at time zone p_tz)                     as local_ts,
           coalesce(mh.meal_type, mh.items -> 0 ->> 'meal')         as meal,
           coalesce(mh.dining_hall, 'Unattributed')                 as hall,
           case when jsonb_typeof(mh.items) = 'array' then mh.items else '[]'::jsonb end as items
      from public.meal_history mh
      join public.profiles p on p.id = mh.user_id
     where p.university = p_university
       and not coalesce(p.research_cohort, false)
       and mh.confirmed_at >= v_prev
  ),
  items as (
    select pl.id, pl.cur, pl.hall, pl.meal, pl.meal_date, pl.dining_hall,
           it ->> 'name' as name,
           -- servingsOf(): a finite number of at least 1, floored, else 1.
           case
             when jsonb_typeof(it -> 'servings') in ('number', 'string')
              and (it ->> 'servings') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
              and (it ->> 'servings')::numeric >= 1
             then floor((it ->> 'servings')::numeric)
             else 1
           end as s,
           -- Only a number counts as a report; anything else is unmeasured.
           case when jsonb_typeof(it -> 'consumed') = 'number'
                then least(greatest((it ->> 'consumed')::numeric, 0), 1) end as eaten,
           case when jsonb_typeof(it -> 'nutrition' -> 'calories') = 'number'
                then (it -> 'nutrition' ->> 'calories')::numeric else 0 end as kcal
      from plates pl
      cross join lateral jsonb_array_elements(pl.items) it
     where jsonb_typeof(it -> 'name') = 'string' and it ->> 'name' <> ''
  ),
  -- Waste, per window: per dish, per hall and in total.
  waste_dish as (
    select cur, name,
           count(*)                         as takes,
           sum(s)                           as servings,
           sum(s * eaten)                   as eaten,
           sum(s * (1 - eaten))             as wasted,
           sum(s * (1 - eaten) * kcal)      as wasted_kcal
      from items where eaten is not null
     group by cur, name
  ),
  waste_hall as (
    select cur, hall, name, sum(s * (1 - eaten)) as wasted
      from items where eaten is not null
     group by cur, hall, name
  ),
  waste_json as (
    select w.cur, jsonb_build_object(
      'platesMeasured', (select count(distinct i.id) from items i where i.cur = w.cur and i.eaten is not null),
      'platesTotal',    (select count(*) from plates pl where pl.cur = w.cur),
      'items', coalesce((select jsonb_agg(jsonb_build_object(
                  'name', d.name, 'takes', d.takes, 'servings', d.servings,
                  'eaten', d.eaten, 'wasted', d.wasted, 'wastedKcal', d.wasted_kcal))
                from waste_dish d where d.cur = w.cur), '[]'::jsonb),
      'hallItems', coalesce((select jsonb_object_agg(h.hall, h.by_name) from (
                  select hall, jsonb_object_agg(name, wasted) as by_name
                    from waste_hall where cur = w.cur group by hall) h), '{}'::jsonb)
    ) as j
      from (values (true), (false)) as w(cur)
  )
  select jsonb_build_object(
    'engagement', coalesce((
      select jsonb_agg(jsonb_build_object('date', d, 'meals', meals, 'users', users) order by d)
        from (select to_char(local_ts, 'YYYY-MM-DD') as d, count(*) as meals, count(distinct user_id) as users
                from plates where cur group by 1) e), '[]'::jsonb),

    'mealSplit', (
      select jsonb_build_object(
        'breakfast', count(*) filter (where meal = 'breakfast'),
        'lunch',     count(*) filter (where meal = 'lunch'),
        'dinner',    count(*) filter (where meal = 'dinner'))
        from plates where cur),

    'topItems', coalesce((
      select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, name)
        from (select name, sum(s) as n from items where cur group by name
               order by n desc, name limit 10) t), '[]'::jsonb),

    'waste',     (select j from waste_json where cur),
    'prevWaste', (select j from waste_json where not cur),

    'dishes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', name, 'hall', hall, 'meal', meal,
               'servings', servings, 'measured', measured, 'eaten', eaten, 'wasted', wasted))
        from (select name, hall, meal,
                     sum(s)                                          as servings,
                     coalesce(sum(s) filter (where eaten is not null), 0)   as measured,
                     coalesce(sum(s * eaten), 0)                     as eaten,
                     coalesce(sum(s * (1 - eaten)), 0)               as wasted
                from items where cur group by name, hall, meal) x), '[]'::jsonb),

    'forecastCounts', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', wd, 'meal', meal, 'hall', hall, 'plates', n))
        from (select extract(dow from local_ts)::int as wd, meal, hall, count(*) as n
                from plates where cur and meal is not null group by 1, 2, 3) f), '[]'::jsonb),

    'traffic', coalesce((
      select jsonb_agg(jsonb_build_object('hall', hall, 'hour', hr, 'n', n))
        from (select hall, extract(hour from local_ts)::int as hr, count(*) as n
                from plates where cur group by 1, 2) t), '[]'::jsonb),

    'dowCounts', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', wd, 'meals', n))
        from (select extract(dow from local_ts)::int as wd, count(*) as n
                from plates where cur group by 1) w), '[]'::jsonb),

    'halls', coalesce((
      select jsonb_agg(jsonb_build_object(
               'hall', h.hall, 'meals', h.meals, 'students', h.students,
               'taken', coalesce(m.taken, 0), 'eaten', coalesce(m.eaten, 0)))
        from (select hall, count(*) as meals, count(distinct user_id) as students
                from plates where cur group by hall) h
        left join (select hall, sum(s) as taken, sum(s * eaten) as eaten
                     from items where cur and eaten is not null group by hall) m using (hall)), '[]'::jsonb),

    -- Null when the menu log has nothing in this window, so Operations shows
    -- its "fills in once the menu log is running" state.
    'menu', (
      with served as (
        select m.item_name, m.hall, m.meal, m.date
          from public.menu_log m
         where m.university = p_university and m.date >= v_since and m.date <= v_today
      ),
      slot_plates as (
        select meal_date, dining_hall, meal, count(*) as n
          from plates where cur and meal is not null and meal_date is not null and dining_hall is not null
         group by 1, 2, 3
      ),
      slot_picks as (
        select meal_date, dining_hall, meal, name, count(distinct id) as n
          from items where cur and meal is not null and meal_date is not null and dining_hall is not null
         group by 1, 2, 3, 4
      )
      select jsonb_agg(jsonb_build_object(
               'name', x.item_name, 'hall', x.hall, 'meal', x.meal,
               'services', x.services, 'plates', x.plates, 'picks', x.picks))
        from (select sv.item_name, sv.hall, sv.meal,
                     count(*)                   as services,
                     coalesce(sum(sp.n), 0)     as plates,
                     coalesce(sum(pk.n), 0)     as picks
                from served sv
                left join slot_plates sp
                  on sp.meal_date = sv.date and sp.dining_hall = sv.hall and sp.meal = sv.meal
                left join slot_picks pk
                  on pk.meal_date = sv.date and pk.dining_hall = sv.hall and pk.meal = sv.meal
                 and pk.name = sv.item_name
               group by sv.item_name, sv.hall, sv.meal) x)
  ) into v_out;

  return v_out;
end;
$$;

revoke all on function public.pulse_overview(text, integer)              from public, anon;
revoke all on function public.pulse_dietary(text)                        from public, anon;
revoke all on function public.pulse_meal_analytics(text, integer, text)  from public, anon;
grant execute on function public.pulse_overview(text, integer)             to authenticated;
grant execute on function public.pulse_dietary(text)                       to authenticated;
grant execute on function public.pulse_meal_analytics(text, integer, text) to authenticated;
