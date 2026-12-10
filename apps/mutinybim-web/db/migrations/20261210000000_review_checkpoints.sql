-- Checkpoints are private application preferences, not shareable model records.
CREATE TABLE IF NOT EXISTS public.review_checkpoints (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 200),
  kind TEXT NOT NULL CHECK (kind IN ('reviewed','actioned')),
  version_id TEXT NOT NULL CHECK (length(version_id) BETWEEN 1 AND 160),
  revision BIGINT NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (user_id, model_id, scope_id, kind)
);
CREATE INDEX IF NOT EXISTS review_checkpoints_model ON public.review_checkpoints (model_id);
ALTER TABLE public.review_checkpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.review_checkpoints FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.review_checkpoints TO service_role;
