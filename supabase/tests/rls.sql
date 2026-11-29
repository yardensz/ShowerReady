-- Execute against a database with 202611290001_initial applied.
-- Every fixture is rolled back, including the two temporary auth users.
begin;
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'showerready-rls-a@example.invalid'),
  ('22222222-2222-4222-8222-222222222222', 'showerready-rls-b@example.invalid');
insert into public.heater_systems (id, owner_user_id, city, capacity_origin, capacity_l) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'haifa', 'user_known', 120),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'haifa', 'user_known', 120);
insert into public.usage_events (heater_id, type, status, window_start_utc, duration_min) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'shower', 'confirmed', now(), 10),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'shower', 'confirmed', now(), 10);
insert into public.predictions (id, heater_id, target_at, input_snapshot, output_snapshot, model_version)
values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  now(), '{}', '{}', 'test');

set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
do $$ begin
  if (select count(*) from public.heater_systems) <> 1 then raise exception 'Cross-owner heater read'; end if;
  if (select count(*) from public.usage_events) <> 1 then raise exception 'Cross-owner event read'; end if;
  if (select count(*) from public.predictions) <> 0 then raise exception 'Cross-owner prediction read'; end if;
  if (select count(*) from public.heater_systems where owner_user_id =
    '22222222-2222-4222-8222-222222222222') <> 0 then raise exception 'Cross-owner filter read'; end if;
  if (select count(*) from public.usage_events where heater_id =
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') <> 0 then raise exception 'Cross-owner URL guess'; end if;
end $$;

-- UPDATE and DELETE return no affected rows under RLS for another owner.
do $$ declare changed integer; begin
  update public.heater_systems set city = 'eilat' where id =
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  get diagnostics changed = row_count;
  if changed <> 0 then raise exception 'Cross-owner heater update'; end if;
  delete from public.usage_events where heater_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  get diagnostics changed = row_count;
  if changed <> 0 then raise exception 'Cross-owner event deletion'; end if;
end $$;

do $$ declare err text; begin
  begin
    insert into public.usage_events (heater_id, type, status, window_start_utc, duration_min)
      values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'shower', 'confirmed', now(), 10);
    raise exception 'Cross-owner event insert was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.feedback (heater_id, prediction_id, category)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'enough');
    raise exception 'Cross-owner prediction link was accepted';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'Prediction belongs to a different heater' then raise; end if;
  end;
end $$;

-- A user's own re-anchor works; the other user's row remains invisible.
select public.record_initial_state('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'low');
do $$ begin
  if (select initial_report from public.heater_systems where id =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 'low' then raise exception 'Own re-anchor failed'; end if;
  if (select count(*) from public.initial_state_observations) <> 1 then
    raise exception 'Unexpected observations'; end if;
end $$;

-- The second user sees exactly their own row.
set local request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
do $$ begin
  if (select count(*) from public.heater_systems) <> 1 then raise exception 'User B heater visibility'; end if;
  if (select count(*) from public.usage_events) <> 1 then raise exception 'User B event visibility'; end if;
end $$;
rollback;
