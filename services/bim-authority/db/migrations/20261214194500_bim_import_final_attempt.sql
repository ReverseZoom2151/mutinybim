-- Apply before deploying the writer. An attempt is private to the authority.
-- It is neither a finished report nor a grant. Older rows have no attempt.
set local lock_timeout = '5s';

alter table bim.import_runs add column if not exists final_attempt jsonb
  check (final_attempt is null or (
    jsonb_typeof(final_attempt) = 'object'
    and jsonb_typeof(final_attempt->'report') = 'object'
    and octet_length((final_attempt->'report')::text) <= 262144
  ));
