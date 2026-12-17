begin;

create table public.practice_replay_history (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  subject text not null,
  reset_at timestamptz not null,
  question_ids text[] not null,
  snapshot jsonb not null,
  primary key (user_id, id)
);

create index practice_replay_history_subject_time on public.practice_replay_history(user_id, subject, reset_at desc, id desc);
alter table public.practice_replay_history enable row level security;
revoke all on public.practice_replay_history from public, anon, authenticated;
grant select on public.practice_replay_history to authenticated;
create policy read_own_replay_history on public.practice_replay_history
  for select to authenticated using ((select auth.uid()) = user_id and (select private.account_active()));

create or replace function public.merge_practice_records(records jsonb, expected_user uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or auth.uid() <> expected_user or expected_user is null then
    raise exception 'Practice account changed' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(expected_user::text, 7416));

  insert into public.practice_records as saved (user_id, record_key, payload, edited_at)
  select expected_user, incoming.record_key, incoming.payload, incoming.edited_at
  from pg_catalog.jsonb_to_recordset(records) as incoming(
    record_key text, payload jsonb, edited_at timestamptz, import_only boolean
  )
  where incoming.import_only is not true
  order by incoming.record_key
  on conflict (user_id, record_key) do update
    set payload = excluded.payload, edited_at = excluded.edited_at
    where excluded.edited_at > saved.edited_at;

  insert into public.practice_records (user_id, record_key, payload, edited_at)
  select expected_user, incoming.record_key, incoming.payload, incoming.edited_at
  from pg_catalog.jsonb_to_recordset(records) as incoming(
    record_key text, payload jsonb, edited_at timestamptz, import_only boolean
  )
  where incoming.import_only is true
  order by incoming.record_key
  on conflict (user_id, record_key) do nothing;
end;
$$;

create function public.reset_practice_subject(expected_user uuid, operation_id uuid, course text, questions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.practice_replay_history;
  targets text[];
  reset_time timestamptz;
  past_answers jsonb;
begin
  if expected_user is null or auth.uid() is distinct from expected_user or not private.account_active() then
    raise exception 'An enabled account is required' using errcode = '42501';
  end if;
  if operation_id is null or course is null or length(btrim(course)) not between 1 and 60
    or pg_catalog.jsonb_typeof(questions) is distinct from 'array' then
    raise exception 'Invalid reset request' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(questions) not between 1 and 5000 or octet_length(questions::text) > 1048576 then
    raise exception 'Invalid number of questions' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(expected_user::text, 7416));
  select h.* into existing from public.practice_replay_history h
    where h.user_id = expected_user and h.id = operation_id;
  if found then
    if existing.subject is distinct from course then
      raise exception 'Reset operation already used for another subject' using errcode = '22023';
    end if;
    return pg_catalog.jsonb_build_object('reset_at', existing.reset_at, 'ids', existing.question_ids);
  end if;

  if exists (
    select 1 from pg_catalog.jsonb_to_recordset(questions) as q(id text)
    left join public.shared_practice_questions s on s.id = q.id
    left join public.practice_records r
      on r.user_id = expected_user and r.record_key = 'answer:' || q.id
    where q.id is null or q.id !~ '^[0-9]{1,32}$'
      or coalesce(case
        when s.id is not null and s.summary is null then 'Java'
        else s.summary ->> 'subject'
      end, nullif(r.payload ->> 'subject', ''), course) is distinct from course
  ) then
    raise exception 'Questions from another subject' using errcode = '22023';
  end if;

  select array(
    select q.id from pg_catalog.jsonb_to_recordset(questions) as q(id text)
    union
    select s.id from public.shared_practice_questions s where s.summary ->> 'subject' = course
    union
    select substring(r.record_key from 8) from public.practice_records r
    left join public.shared_practice_questions s on s.id = substring(r.record_key from 8)
    where r.user_id = expected_user and r.record_key like 'answer:%' and r.payload ->> 'subject' = course
      and (s.id is null or coalesce(s.summary ->> 'subject', 'Java') = course)
  ) into targets;

  select greatest(pg_catalog.clock_timestamp(), max(r.edited_at) + interval '1 millisecond'),
    coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', ids.id,
      'payload', r.payload || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'title', coalesce(r.payload ->> 'title', s.summary ->> 'title', q.title),
        'label', coalesce(r.payload ->> 'label', s.summary ->> 'label', q.label))),
      'edited_at', r.edited_at
    ) order by r.edited_at desc) filter (where r.payload ? 'answer' or r.payload -> 'sampleRun' = 'true'::jsonb), '[]'::jsonb)
  into reset_time, past_answers
  from unnest(targets) as ids(id)
  join public.practice_records r on r.user_id = expected_user and r.record_key = 'answer:' || ids.id
  left join public.shared_practice_questions s on s.id = ids.id
  left join (
    select distinct on (incoming.id) incoming.id, incoming.title, incoming.label
    from pg_catalog.jsonb_to_recordset(questions) as incoming(id text, title text, label text)
    order by incoming.id
  ) q on q.id = ids.id;

  insert into public.practice_replay_history(user_id, id, subject, reset_at, question_ids, snapshot)
    values (expected_user, operation_id, course, reset_time, targets, past_answers);

  -- Keep a timestamped marker so an older device cannot re-upload the cleared answer.
  insert into public.practice_records as saved(user_id, record_key, payload, edited_at)
  select expected_user, 'answer:' || ids.id,
    pg_catalog.jsonb_build_object('reset', true, 'subject', course), reset_time
  from unnest(targets) as ids(id) order by ids.id
  on conflict (user_id, record_key) do update set payload = excluded.payload, edited_at = excluded.edited_at
    where saved.edited_at < excluded.edited_at;

  return pg_catalog.jsonb_build_object('reset_at', reset_time, 'ids', targets);
end;
$$;

revoke all on function public.reset_practice_subject(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.reset_practice_subject(uuid, uuid, text, jsonb) to authenticated;

commit;
