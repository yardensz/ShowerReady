-- Optional approximate coordinates. Clients round to 0.01 degrees before storing.
alter table public.heater_systems
  add column latitude_approx numeric,
  add column longitude_approx numeric,
  add constraint approximate_location_pair check
    ((latitude_approx is null and longitude_approx is null) or
     (latitude_approx between 29 and 34 and longitude_approx between 34 and 36));
