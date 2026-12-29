-- The private "reviewed up to here" marker on a branch or named copy. Like Main's, it is not a model record and is never shared or exported.
CREATE TABLE IF NOT EXISTS public.copy_review_markers (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  copy_id TEXT NOT NULL CHECK (copy_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  version_id TEXT NOT NULL CHECK (length(version_id) BETWEEN 1 AND 160),
  revision BIGINT NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (user_id, model_id, copy_id)
);
CREATE INDEX IF NOT EXISTS copy_review_markers_model ON public.copy_review_markers (model_id, copy_id);
ALTER TABLE public.copy_review_markers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.copy_review_markers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.copy_review_markers TO service_role;
