-- Kinescope metadata is normalized for synchronization and administration. Course assignments
-- remain in the existing versioned course JSON payload so save_course continues to publish the
-- full/student/public variants atomically and legacy slide-only lessons remain valid.
create table public.kinescope_videos (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{6,100}$'),
  title text not null check (char_length(title) between 1 and 300),
  embed_url text not null check (embed_url ~ '^https://(www\.)?kinescope\.io/embed/[A-Za-z0-9_-]+'),
  thumbnail_url text,
  duration_sec numeric not null default 0 check (duration_sec >= 0),
  project_id text,
  folder_id text,
  status text not null,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  available boolean not null default true,
  last_seen_at timestamptz not null default now(),
  last_seen_sync uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index kinescope_videos_project_folder_idx
  on public.kinescope_videos(project_id, folder_id);
create index kinescope_videos_available_idx on public.kinescope_videos(available);

create table public.kinescope_sync_runs (
  id uuid primary key,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  requested_by uuid not null references public.profiles(id),
  project_id text,
  folder_id text,
  imported_count integer not null default 0,
  unavailable_count integer not null default 0,
  status text not null check (status in ('running', 'success', 'failed')),
  error_message text
);

alter table public.kinescope_videos enable row level security;
alter table public.kinescope_sync_runs enable row level security;

-- Draft course payloads remain visible to administrators only. This tightens the original policy so
-- staged mixed-content edits cannot appear to enrolled students before publication.
drop policy if exists student_courses_read on public.student_courses;
create policy student_courses_read on public.student_courses for select
using (
  public.is_admin()
  or (
    payload->>'publishState' = 'published'
    and public.has_active_course_access(id)
  )
);

create policy kinescope_videos_admin_read on public.kinescope_videos
  for select using (public.is_admin());
create policy kinescope_sync_runs_admin_read on public.kinescope_sync_runs
  for select using (public.is_admin());

revoke all on public.kinescope_videos, public.kinescope_sync_runs from anon, authenticated;
grant select on public.kinescope_videos, public.kinescope_sync_runs to authenticated;

create or replace function public.sync_kinescope_videos(
  p_videos jsonb,
  p_scope_project_id text default null,
  p_scope_folder_id text default null,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_video jsonb;
  v_unavailable integer := 0;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Administrator access required';
  end if;
  if jsonb_typeof(p_videos) <> 'array' or jsonb_array_length(p_videos) > 10000 then
    raise exception 'Invalid Kinescope video payload';
  end if;

  insert into public.kinescope_sync_runs(id, requested_by, project_id, folder_id, status)
  values (p_request_id, auth.uid(), nullif(p_scope_project_id, ''), nullif(p_scope_folder_id, ''), 'running');

  for v_video in select value from jsonb_array_elements(p_videos)
  loop
    if coalesce(v_video->>'id', '') !~ '^[A-Za-z0-9_-]{6,100}$'
       or coalesce(v_video->>'embed_url', '') !~ '^https://(www\.)?kinescope\.io/embed/[A-Za-z0-9_-]+'
    then raise exception 'Invalid Kinescope video metadata'; end if;

    insert into public.kinescope_videos(
      id, title, embed_url, thumbnail_url, duration_sec, project_id, folder_id, status,
      source_created_at, source_updated_at, available, last_seen_at, last_seen_sync, updated_at
    ) values (
      v_video->>'id', left(coalesce(nullif(btrim(v_video->>'title'), ''), 'Untitled video'), 300),
      v_video->>'embed_url', nullif(v_video->>'thumbnail_url', ''),
      greatest(coalesce((v_video->>'duration_sec')::numeric, 0), 0),
      nullif(v_video->>'project_id', ''), nullif(v_video->>'folder_id', ''),
      left(coalesce(v_video->>'status', 'unknown'), 100),
      nullif(v_video->>'source_created_at', '')::timestamptz,
      nullif(v_video->>'source_updated_at', '')::timestamptz,
      true, now(), p_request_id, now()
    )
    on conflict (id) do update set
      title = excluded.title, embed_url = excluded.embed_url,
      thumbnail_url = excluded.thumbnail_url, duration_sec = excluded.duration_sec,
      project_id = excluded.project_id, folder_id = excluded.folder_id, status = excluded.status,
      source_created_at = excluded.source_created_at,
      source_updated_at = excluded.source_updated_at, available = true,
      last_seen_at = now(), last_seen_sync = p_request_id, updated_at = now();
  end loop;

  update public.kinescope_videos set available = false, updated_at = now()
  where last_seen_sync is distinct from p_request_id
    and (p_scope_project_id is null or project_id = p_scope_project_id)
    and (p_scope_folder_id is null or folder_id = p_scope_folder_id);
  get diagnostics v_unavailable = row_count;

  update public.kinescope_sync_runs set
    completed_at = now(), imported_count = jsonb_array_length(p_videos),
    unavailable_count = v_unavailable, status = 'success'
  where id = p_request_id;

  return jsonb_build_object(
    'imported', jsonb_array_length(p_videos),
    'unavailable', v_unavailable
  );
exception when others then
  -- The surrounding transaction rolls back, so callers receive the actual error. Server logs retain
  -- the Kinescope request ID; no existing video or assignment is deleted on failure.
  raise;
end
$$;

revoke all on function public.sync_kinescope_videos(jsonb, text, text, uuid) from public;
grant execute on function public.sync_kinescope_videos(jsonb, text, text, uuid) to authenticated;

