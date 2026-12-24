begin;

create or replace function public.draw_frontend_mock_exam(excluded_ids text[] default '{}')
returns table (question jsonb)
language sql volatile security invoker set search_path = ''
as $$
  with exam_plan(kind, quantity, position) as (
    values ('SINGLE_CHOICE', 30, 1), ('MULTIPLE_CHOICE', 20, 2),
           ('TRUE_FALSE', 20, 3), ('PROGRAM_FILL_IN', 3, 4)
  ), drawn as materialized (
    select pick.id, plan.position, pick.shuffle
    from exam_plan plan cross join lateral (
      select q.id, random() as shuffle
      from public.shared_practice_questions q
      where q.summary->>'subject' = '前端技术'
        and q.summary->>'type' = plan.kind
        and q.question->>'type' = plan.kind
        and q.id <> all(coalesce(excluded_ids, '{}'::text[]))
        and case plan.kind
          when 'PROGRAM_FILL_IN' then
            case when jsonb_typeof(q.question->'blankAnswers') = 'array'
              then jsonb_array_length(q.question->'blankAnswers') > 0 else false end
          else
            case when jsonb_typeof(q.question->'answerKeys') = 'array'
              then jsonb_array_length(q.question->'answerKeys') > 0 else false end
        end
      order by shuffle limit plan.quantity
    ) pick
  )
  select case when jsonb_typeof(q.question->'blocks') = 'array'
    then jsonb_set(q.question, '{blocks}', coalesce((
      select jsonb_agg(
        case when block->>'kind' = 'image' and block->>'src' like 'data:image/%'
          then (block - 'src') || '{"deferred":true}'::jsonb
          else block end order by ord)
      from jsonb_array_elements(q.question->'blocks') with ordinality as b(block, ord)
    ), '[]'::jsonb))
    else q.question end
  from drawn join public.shared_practice_questions q on q.id = drawn.id
  order by drawn.position, drawn.shuffle;
$$;

revoke all on function public.draw_frontend_mock_exam(text[]) from public, anon;
grant execute on function public.draw_frontend_mock_exam(text[]) to authenticated;

notify pgrst, 'reload schema';
commit;
