alter table public.assignment_runs
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by_user_id uuid;

alter table public.assignment_runs
  drop constraint if exists assignment_runs_status_check;

alter table public.assignment_runs
  add constraint assignment_runs_status_check
  check (status in ('queued', 'running', 'completed', 'failed', 'approved'));
