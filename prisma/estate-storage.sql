CREATE TABLE IF NOT EXISTS public.estate_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object')
);

CREATE TABLE IF NOT EXISTS public.estate_reset_history (
  revision bigint PRIMARY KEY,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object')
);

REVOKE ALL ON public.estate_state, public.estate_reset_history FROM PUBLIC;

CREATE TABLE IF NOT EXISTS public.estate_login_attempts (
  username_key text PRIMARY KEY,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  locked_until bigint NOT NULL
);

REVOKE ALL ON public.estate_login_attempts FROM PUBLIC;

CREATE TABLE IF NOT EXISTS public.estate_backup_history (
  id text PRIMARY KEY,
  backup_id text NOT NULL,
  operation_type text NOT NULL CHECK (operation_type IN ('BACKUP_CREATE', 'BACKUP_DOWNLOAD', 'BACKUP_VALIDATE', 'RESTORE_MERGE', 'RESTORE_UPDATE_MERGE', 'RESTORE_FULL')),
  performed_by text NOT NULL,
  performed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  file_size_bytes bigint NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
  total_records integer NOT NULL DEFAULT 0 CHECK (total_records >= 0),
  record_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  restoration_mode text,
  status text NOT NULL CHECK (status IN ('SUCCESS', 'FAILED')),
  error_summary text
);

REVOKE ALL ON public.estate_backup_history FROM PUBLIC;
