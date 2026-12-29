-- Disposable database, all web migrations applied. Run with psql -X -v ON_ERROR_STOP=1.
-- A person's "reviewed up to here" marker on a branch or named copy: one row per person, model and copy, private to the service role.
BEGIN;
DO $test$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.copy_review_markers'::regclass) THEN
    RAISE EXCEPTION 'row-level security is off';
  END IF;
  IF has_table_privilege('anon','public.copy_review_markers','SELECT')
    OR has_table_privilege('authenticated','public.copy_review_markers','SELECT')
    OR has_table_privilege('authenticated','public.copy_review_markers','INSERT')
    OR has_table_privilege('authenticated','public.copy_review_markers','UPDATE') THEN
    RAISE EXCEPTION 'copy review markers exposed to clients';
  END IF;
  IF NOT has_table_privilege('service_role','public.copy_review_markers','INSERT') THEN
    RAISE EXCEPTION 'the service role cannot write copy markers';
  END IF;
END
$test$;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  a text := 'copy-marker-a'; b text := 'copy-marker-b'; m text := 'copy-marker-model';
BEGIN
  INSERT INTO public.users(id,email,display_name) VALUES (a,'ca@example.test','A'),(b,'cb@example.test','B');
  INSERT INTO public.models(id,owner_id,name) VALUES (m,a,'Marked copies');
  INSERT INTO public.copy_review_markers(user_id,model_id,copy_id,version_id,revision)
    VALUES (a,m,'roof','v1',1),(a,m,'garden','v2',2),(b,m,'roof','v3',3);
  -- One marker per person, model and copy: a second write replaces only that one.
  INSERT INTO public.copy_review_markers(user_id,model_id,copy_id,version_id,revision) VALUES (a,m,'roof','v4',4)
    ON CONFLICT (user_id,model_id,copy_id) DO UPDATE SET version_id = excluded.version_id, revision = excluded.revision;
  IF (SELECT count(*) FROM public.copy_review_markers WHERE model_id = m) <> 3
    OR (SELECT version_id FROM public.copy_review_markers WHERE user_id = a AND copy_id = 'roof') <> 'v4'
    OR (SELECT version_id FROM public.copy_review_markers WHERE user_id = a AND copy_id = 'garden') <> 'v2'
    OR (SELECT version_id FROM public.copy_review_markers WHERE user_id = b AND copy_id = 'roof') <> 'v3' THEN
    RAISE EXCEPTION 'markers mixed between people or copies';
  END IF;
  BEGIN
    INSERT INTO public.copy_review_markers(user_id,model_id,copy_id,version_id,revision) VALUES (b,m,'m~roof','v5',5);
    RAISE EXCEPTION 'a full model id was kept as a copy id';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.copy_review_markers(user_id,model_id,copy_id,version_id,revision) VALUES (b,m,'garden','',5);
    RAISE EXCEPTION 'an empty version id was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.copy_review_markers(user_id,model_id,copy_id,version_id,revision) VALUES (b,m,'garden','v6',-1);
    RAISE EXCEPTION 'a negative revision was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- Deleting the person or the model removes their markers.
  DELETE FROM public.users WHERE id = b;
  IF EXISTS (SELECT FROM public.copy_review_markers WHERE user_id = b) THEN RAISE EXCEPTION 'marker outlived its person'; END IF;
  DELETE FROM public.models WHERE id = m;
  IF EXISTS (SELECT FROM public.copy_review_markers WHERE model_id = m) THEN RAISE EXCEPTION 'marker outlived its model'; END IF;
END
$test$;
ROLLBACK;
