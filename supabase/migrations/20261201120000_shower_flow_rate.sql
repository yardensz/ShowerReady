-- Optional measured showerhead flow. Existing heaters retain the former 6 L/min assumption.
alter table public.heater_systems
  add column shower_flow_l_min numeric not null default 6
  check (shower_flow_l_min between 1 and 30);
