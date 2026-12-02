-- Keep protected quiz answer keys in sync whenever an administrator saves a course.
-- The student payload intentionally omits correctIndex and explanation, so grading
-- must read these values from a server-only table.
create table if not exists public.quiz_answer_keys (
  course_id text not null,
  lesson_id text not null,
  correct_indexes jsonb not null check (jsonb_typeof(correct_indexes) = 'array'),
  explanations jsonb not null check (jsonb_typeof(explanations) = 'array'),
  updated_at timestamptz not null default now(),
  primary key (course_id, lesson_id)
);

alter table public.quiz_answer_keys enable row level security;
revoke all on table public.quiz_answer_keys from anon, authenticated;

create or replace function public.sync_course_quiz_answer_keys()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Rebuild this course's keys as a unit so deleted questions and lessons cannot
  -- leave stale grading data behind.
  delete from public.quiz_answer_keys where course_id = new.id;

  insert into public.quiz_answer_keys (
    course_id,
    lesson_id,
    correct_indexes,
    explanations,
    updated_at
  )
  select
    new.id,
    lesson->>'id',
    jsonb_agg((question->>'correctIndex')::integer order by question_number),
    jsonb_agg(coalesce(question->>'explanation', '') order by question_number),
    now()
  from jsonb_array_elements(new.payload->'sections') as section,
    lateral jsonb_array_elements(section->'lessons') as lesson,
    lateral jsonb_array_elements(lesson->'quiz') with ordinality
      as quiz_question(question, question_number)
  group by lesson->>'id'
  having count(*) > 0;

  return new;
end
$$;

drop trigger if exists sync_course_quiz_answer_keys on public.courses;
create trigger sync_course_quiz_answer_keys
after insert or update of payload on public.courses
for each row execute function public.sync_course_quiz_answer_keys();

-- Repair courses that were saved before the trigger existed.
insert into public.quiz_answer_keys (
  course_id,
  lesson_id,
  correct_indexes,
  explanations,
  updated_at
)
select
  course.id,
  lesson->>'id',
  jsonb_agg((question->>'correctIndex')::integer order by question_number),
  jsonb_agg(coalesce(question->>'explanation', '') order by question_number),
  now()
from public.courses as course,
  lateral jsonb_array_elements(course.payload->'sections') as section,
  lateral jsonb_array_elements(section->'lessons') as lesson,
  lateral jsonb_array_elements(lesson->'quiz') with ordinality
    as quiz_question(question, question_number)
group by course.id, lesson->>'id'
having count(*) > 0
on conflict (course_id, lesson_id) do update set
  correct_indexes = excluded.correct_indexes,
  explanations = excluded.explanations,
  updated_at = excluded.updated_at;

revoke all on function public.sync_course_quiz_answer_keys() from public;

