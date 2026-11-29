-- Run in Supabase SQL editor or via Supabase CLI. Public browser key only; all user tables have RLS.
create extension if not exists pgcrypto;

create table public.heater_systems (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  city text not null check (city in ('haifa','tel_aviv','jerusalem','beer_sheva','eilat')),
  household_users_count integer check (household_users_count between 1 and 30),
  capacity_l numeric check (capacity_l between 20 and 2000),
  capacity_origin text not null check (capacity_origin in ('user_known','household_prior','unknown')),
  constraint known_capacity_has_value check (capacity_origin <> 'user_known' or capacity_l is not null),
  heater_power_w numeric not null default 2500 check (heater_power_w between 0 and 10000),
  collector_area_m2 numeric not null default 1.4 check (collector_area_m2 between 0 and 20),
  pipe_wait_seconds integer not null default 25 check (pipe_wait_seconds between 0 and 600),
  initial_report text not null default 'unknown' check (initial_report in ('cold','low','some','abundant','unknown')),
  state_observed_at timestamptz not null default now(),
  configuration_type text not null default 'regular' check (configuration_type in ('regular','unknown','other')),
  shade text not null default 'unknown' check (shade in ('none','partial','unknown')),
  cleanliness text not null default 'unknown' check (cleanliness in ('normal','suspected','unknown')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(owner_user_id)
);

create table public.usage_events (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  type text not null check (type in ('shower','electric','other')),
  status text not null check (status in ('planned','confirmed','assumed','skipped')),
  window_start_utc timestamptz not null,
  window_end_utc timestamptz,
  duration_min numeric not null check (duration_min > 0 and duration_min <= 240),
  source text not null default 'user' check (source in ('user','recurrence','import')),
  recurrence_occurrence_key text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (window_end_utc is null or window_end_utc >= window_start_utc),
  unique (heater_id, recurrence_occurrence_key)
);
create index usage_events_time_idx on public.usage_events(heater_id, window_start_utc);

create table public.recurrence_rules (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  type text not null check (type in ('shower','electric','other')),
  weekdays integer[] not null check (cardinality(weekdays) between 1 and 7
    and weekdays <@ array[0,1,2,3,4,5,6]::integer[]),
  local_window_start time not null,
  local_window_end time not null,
  duration_min numeric not null check (duration_min > 0 and duration_min <= 240),
  effective_from date not null, effective_until date,
  excluded_dates date[] not null default '{}',
  created_at timestamptz not null default now(),
  check (local_window_end >= local_window_start),
  check (effective_until is null or effective_until >= effective_from)
);

create table public.predictions (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  target_at timestamptz not null,
  input_snapshot jsonb not null,
  output_snapshot jsonb not null,
  model_version text not null,
  created_at timestamptz not null default now()
);
create index predictions_recent_idx on public.predictions(heater_id, created_at desc);

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  prediction_id uuid references public.predictions(id) on delete set null,
  category text not null check (category in ('cold_at_start','ran_out_midway','almost_enough','enough','lots_left')),
  note text check (length(note) <= 1000),
  created_at timestamptz not null default now()
);

create table public.initial_state_observations (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  report text not null check (report in ('cold','low','some','abundant','unknown')),
  observed_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.calibration_sessions (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  start_report text not null check (start_report in ('cold','low','some','abundant','unknown')),
  heating_minutes numeric not null check (heating_minutes between 0 and 240),
  shower_minutes numeric not null check (shower_minutes between 0 and 240),
  feedback_category text not null check (feedback_category in ('cold_at_start','ran_out_midway','almost_enough','enough','lots_left')),
  created_at timestamptz not null default now()
);

create table public.model_parameter_versions (
  id uuid primary key default gen_random_uuid(),
  heater_id uuid not null references public.heater_systems(id) on delete cascade,
  params jsonb not null, reason text not null, accepted boolean not null default true,
  created_at timestamptz not null default now()
);

-- Every table's INSERT and SELECT/UPDATE/DELETE policies enforce the owning auth.uid().
create or replace function public.owns_heater(target uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists(select 1 from public.heater_systems where id = target and owner_user_id = (select auth.uid()))
$$;
revoke all on function public.owns_heater(uuid) from public, anon, authenticated;
grant execute on function public.owns_heater(uuid) to authenticated;

alter table public.heater_systems enable row level security;
create policy heater_read on public.heater_systems for select to authenticated using (owner_user_id = (select auth.uid()));
create policy heater_insert on public.heater_systems for insert to authenticated with check (owner_user_id = (select auth.uid()));
create policy heater_update on public.heater_systems for update to authenticated using (owner_user_id = (select auth.uid())) with check (owner_user_id = (select auth.uid()));
create policy heater_delete on public.heater_systems for delete to authenticated using (owner_user_id = (select auth.uid()));

do $$ declare tbl text; begin
  foreach tbl in array array['usage_events','recurrence_rules','predictions','feedback',
    'initial_state_observations','calibration_sessions','model_parameter_versions'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('create policy %I on public.%I for select to authenticated using (public.owns_heater(heater_id))', tbl || '_read', tbl);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.owns_heater(heater_id))', tbl || '_insert', tbl);
    execute format('create policy %I on public.%I for update to authenticated using (public.owns_heater(heater_id)) with check (public.owns_heater(heater_id))', tbl || '_update', tbl);
    execute format('create policy %I on public.%I for delete to authenticated using (public.owns_heater(heater_id))', tbl || '_delete', tbl);
  end loop;
end $$;

-- Prevent cross-owner links from feedback to another user's prediction.
create or replace function public.validate_feedback_prediction() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.prediction_id is not null and not exists (
    select 1 from public.predictions p where p.id = new.prediction_id and p.heater_id = new.heater_id
  ) then raise exception 'Prediction belongs to a different heater'; end if;
  return new;
end $$;
create trigger feedback_prediction_owner before insert or update on public.feedback
for each row execute function public.validate_feedback_prediction();
revoke all on function public.validate_feedback_prediction() from public, anon, authenticated;

create or replace function public.record_initial_state(target_heater uuid, new_report text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if new_report not in ('cold','low','some','abundant','unknown') then
    raise exception 'Invalid initial report';
  end if;
  update public.heater_systems set initial_report = new_report,
    state_observed_at = now(), updated_at = now()
    where id = target_heater and owner_user_id = (select auth.uid());
  if not found then raise exception 'Heater not found'; end if;
  insert into public.initial_state_observations (heater_id, report, observed_at)
    values (target_heater, new_report, now());
end $$;
revoke all on function public.record_initial_state(uuid, text) from public, anon, authenticated;
grant execute on function public.record_initial_state(uuid, text) to authenticated;

-- Grants control table reachability; RLS controls the rows reached.
revoke all on public.heater_systems, public.usage_events, public.recurrence_rules,
  public.predictions, public.feedback, public.initial_state_observations,
  public.calibration_sessions, public.model_parameter_versions from public, anon;
grant select, insert, update, delete on public.heater_systems, public.usage_events,
  public.recurrence_rules, public.predictions, public.feedback,
  public.initial_state_observations, public.calibration_sessions,
  public.model_parameter_versions to authenticated;
