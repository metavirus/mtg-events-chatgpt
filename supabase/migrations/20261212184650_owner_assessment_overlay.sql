create table podhop_internal.assessment_owner (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table podhop_internal.assessment_owner enable row level security;
revoke all on podhop_internal.assessment_owner from public, anon, authenticated;

create function podhop_internal.read_owner_assessments()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when exists (
    select 1 from podhop_internal.assessment_owner a
    join auth.sessions s on s.user_id = a.user_id
    where a.user_id = (select auth.uid())
      and s.id::text = (select auth.jwt()->>'session_id')
  ) then jsonb_build_object(
    'venues', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'assessment', assessment, 'assessment_notes', assessment_notes,
      'planning_summary', planning_summary)) from public.venues), '[]'::jsonb),
    'evaluations', coalesce((select jsonb_agg(to_jsonb(e)) from public.evaluations e), '[]'::jsonb)
  ) end
$$;
revoke all on function podhop_internal.read_owner_assessments() from public, anon, authenticated;
grant usage on schema podhop_internal to authenticated;
grant execute on function podhop_internal.read_owner_assessments() to authenticated;

create function public.owner_assessment_overlay()
returns jsonb
language sql stable security invoker set search_path = ''
as $$ select podhop_internal.read_owner_assessments() $$;
revoke all on function public.owner_assessment_overlay() from public, anon, authenticated;
grant execute on function public.owner_assessment_overlay() to authenticated;
