-- 087_pulse_registered_by.sql
--
-- Pulse's registered-student count, as of the end of the window.
--
-- pulse_overview counted every student registered today, whatever window was
-- asked for. For a past custom range (086) that divided the window's active
-- students by people who signed up after it ended, so participation read low.
-- It now counts students whose account existed before the window ended, from
-- auth.users.created_at (profiles has no signup date). Installs likewise use
-- installed_at when it is set.
--
-- 'registeredAsOfEnd' tells the dashboard the count is dated, so the browser
-- fallback, which cannot read auth.users, can say its count is today's.
--
-- Known limits: deleted accounts are gone from auth.users, so past totals run
-- slightly low; a student who changed school counts under their current one.
--
-- Same signature as 086, so a plain replace. Safe to run more than once.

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
    -- An install with no time recorded counts, as it did before.
    select p.id, coalesce(p.is_installed, false)
                 and (p.installed_at is null or p.installed_at < v_end) as installed
      from public.profiles p
     where p.university = p_university and not coalesce(p.research_cohort, false)
  ),
  -- Signed up before the window ended. For 7, 30 and 90 days the window ends
  -- now, so this is everyone. For a past range it leaves out students who
  -- joined later. Only a count leaves this function.
  registered as (
    select s.id, s.installed
      from students s
      join auth.users u on u.id = s.id
     where u.created_at < v_end
  ),
  plates as (
    select mh.user_id, mh.confirmed_at >= v_start as cur
      from public.meal_history mh
      join students s on s.id = mh.user_id
     where mh.confirmed_at >= v_prev and mh.confirmed_at < v_end
  )
  select jsonb_build_object(
    'totalStudents',     (select count(*) from registered),
    'installedStudents', (select count(*) from registered where installed),
    'active',            (select count(distinct user_id) from plates where cur),
    'meals',             (select count(*) from plates where cur),
    'prevActive',        (select count(distinct user_id) from plates where not cur),
    'prevMeals',         (select count(*) from plates where not cur),
    'registeredAsOfEnd', true
  ) into v_out;
  return v_out;
end;
$$;
