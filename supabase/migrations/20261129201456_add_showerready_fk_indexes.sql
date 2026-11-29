create index calibration_sessions_heater_recent_idx
  on public.calibration_sessions(heater_id, created_at desc);
create index feedback_heater_recent_idx
  on public.feedback(heater_id, created_at desc);
create index feedback_prediction_idx
  on public.feedback(prediction_id) where prediction_id is not null;
create index initial_state_observations_heater_recent_idx
  on public.initial_state_observations(heater_id, observed_at desc);
create index model_parameter_versions_heater_recent_idx
  on public.model_parameter_versions(heater_id, created_at desc);
create index recurrence_rules_heater_idx
  on public.recurrence_rules(heater_id);
