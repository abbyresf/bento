-- 086_pulse_custom_range.sql
--
-- Lets Pulse show any date range, not only the last 7, 30 or 90 days.
--
-- pulse_overview and pulse_meal_analytics gain p_start and p_end. With both
-- null they behave exactly as in 082: the last p_days days up to now. With
-- them set, the window is [p_start, p_end), and the comparison window is the
-- same length directly before it. Plates after p_end are now left out; before,
-- the window always ended at now() so there were none.
--
-- get_admin_suggestions gains the same two arguments.
--
-- Adding arguments with defaults to an existing function makes a second
-- overload, and a call with the old arguments then matches both. So the old
-- signatures are dropped first. Safe to run more than once.

drop function if exists public.pulse_overview(text, integer);
drop function if exists public.pulse_meal_analytics(text, integer, text);
drop function if exists public.get_admin_suggestions(text, integer);

-- ── Overview ────────────────────────────────────────────────────────────────

create or replace function public.pulse_overview(
  p_university text,
  p_days       integer,
  p_start      timestamptz default null,
  p_end        timestamptz default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_end   timestamptz := coalesce(p_end, now());
  v_start timestamptz := coalesce(p_start, v_end - make_interval(days => p_days));
  v_prev  timestamptz := v_start - (v_end - v_start);
  v_out   jsonb;
begin
  perform public.pulse_assert_admin(p_university);
  if p_start is null and (p_days is null or p_days < 1 or p_days > 366) then raise exception 'invalid window'; end if;
  if v_end <= v_start or v_end - v_start > interval '367 days' then raise exception 'invalid window'; end if;

  with students as (
    select p.id, coalesce(p.is_installed, false) as installed
      from public.profiles p
     where p.university = p_university and not coalesce(p.research_cohort, false)
  ),
  plates as (
    select mh.user_id, mh.confirmed_at >= v_start as cur
      from public.meal_history mh
      join students s on s.id = mh.user_id
     where mh.confirmed_at >= v_prev and mh.confirmed_at < v_end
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

-- ── Meal analytics ──────────────────────────────────────────────────────────

create or replace function public.pulse_meal_analytics(
  p_university text,
  p_days       integer,
  p_tz         text default 'America/New_York',
  p_start      timestamptz default null,
  p_end        timestamptz default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_end   timestamptz := coalesce(p_end, now());
  v_start timestamptz := coalesce(p_start, v_end - make_interval(days => p_days));
  v_prev  timestamptz := v_start - (v_end - v_start);
  v_since date        := (v_start at time zone p_tz)::date;
  -- The last day in the window. A custom range ends at midnight after its
  -- last day, so step back a moment to land on that day, not the next.
  v_today date        := ((v_end - interval '1 microsecond') at time zone p_tz)::date;
  v_out   jsonb;
begin
  perform public.pulse_assert_admin(p_university);
  if p_start is null and (p_days is null or p_days < 1 or p_days > 366) then raise exception 'invalid window'; end if;
  if v_end <= v_start or v_end - v_start > interval '367 days' then raise exception 'invalid window'; end if;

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
       and mh.confirmed_at < v_end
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

-- ── Suggestions ─────────────────────────────────────────────────────────────
-- As in 017, plus the window.

create or replace function public.get_admin_suggestions(
  p_university text,
  p_days       integer     default null,
  p_start      timestamptz default null,
  p_end        timestamptz default null
)
returns table(
  id              uuid,
  content         text,
  emphasize_count integer,
  flag_count      integer,
  created_at      timestamptz
)
language plpgsql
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
   where a.user_id = auth.uid()
     and a.is_active = true;

  if not found then raise exception 'unauthorized'; end if;
  if not v_is_super and v_uni != p_university then raise exception 'unauthorized'; end if;

  return query
  select s.id, s.content, s.emphasize_count, s.flag_count, s.created_at
    from public.suggestions s
   where s.is_hidden = false
     and s.university = p_university
     and (p_start is not null or p_days is null or s.created_at >= now() - (p_days || ' days')::interval)
     and (p_start is null or s.created_at >= p_start)
     and (p_end   is null or s.created_at <  p_end)
   order by s.emphasize_count desc
   limit 10;
end;
$$;

revoke all on function public.pulse_overview(text, integer, timestamptz, timestamptz)             from public, anon;
revoke all on function public.pulse_meal_analytics(text, integer, text, timestamptz, timestamptz) from public, anon;
revoke all on function public.get_admin_suggestions(text, integer, timestamptz, timestamptz)      from public, anon;
grant execute on function public.pulse_overview(text, integer, timestamptz, timestamptz)             to authenticated;
grant execute on function public.pulse_meal_analytics(text, integer, text, timestamptz, timestamptz) to authenticated;
grant execute on function public.get_admin_suggestions(text, integer, timestamptz, timestamptz)      to authenticated;
