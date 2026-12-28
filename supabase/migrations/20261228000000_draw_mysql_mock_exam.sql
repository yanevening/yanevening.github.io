begin;

create or replace function public.draw_practice_mock_exam(exam_subject text, excluded_ids text[] default '{}')
returns table (question jsonb)
language sql volatile security invoker set search_path = ''
as $$
  with exam_plan(subject, kind, quantity, position, topic) as (
    values ('Java', 'TRUE_FALSE', 20, 1, null), ('Java', 'SINGLE_CHOICE', 20, 2, null),
           ('Java', 'PROGRAM_FILL_IN', 2, 3, null),
           ('前端技术', 'SINGLE_CHOICE', 30, 1, null), ('前端技术', 'MULTIPLE_CHOICE', 20, 2, null),
           ('前端技术', 'TRUE_FALSE', 20, 3, null), ('前端技术', 'PROGRAM_FILL_IN', 3, 4, null),
           ('MySQL', 'TRUE_FALSE', 10, 1, null), ('MySQL', 'SINGLE_CHOICE', 10, 2, null),
           ('MySQL', 'PROGRAM_FILL_IN', 1, 3, 'procedure'),
           ('MySQL', 'PROGRAM_FILL_IN', 1, 4, 'trigger'),
           ('MySQL', 'COMPREHENSIVE', 1, 5, 'er-model'),
           ('MySQL', 'COMPREHENSIVE', 1, 6, 'transaction'),
           ('MySQL', 'COMPREHENSIVE', 1, 7, 'cascade')
  ), drawn as materialized (
    select pick.id, plan.position, pick.shuffle
    from exam_plan plan cross join lateral (
      select q.id, random() as shuffle
      from public.shared_practice_questions q
      where plan.subject = exam_subject and q.summary->>'subject' = plan.subject
        and q.summary->>'type' = plan.kind
        and q.question->>'type' = plan.kind
        and (plan.topic is null or q.question->>'examTopic' = plan.topic)
        and q.id <> all(coalesce(excluded_ids, '{}'::text[]))
        and case plan.kind
          when 'PROGRAM_FILL_IN' then
            case when jsonb_typeof(q.question->'blankAnswers') = 'array'
              then jsonb_array_length(q.question->'blankAnswers') > 0 else false end
          when 'COMPREHENSIVE' then
            nullif(btrim(q.question->>'explanation'),'') is not null
              or case when jsonb_typeof(q.question->'explanationBlocks') = 'array'
                then jsonb_array_length(q.question->'explanationBlocks') > 0 else false end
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

revoke all on function public.draw_practice_mock_exam(text, text[]) from public, anon;
grant execute on function public.draw_practice_mock_exam(text, text[]) to authenticated;

notify pgrst, 'reload schema';
commit;
