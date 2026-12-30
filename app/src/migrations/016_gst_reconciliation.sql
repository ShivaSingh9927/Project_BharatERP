CREATE TABLE gst_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id uuid NOT NULL REFERENCES firms(id),
  registration_id uuid NOT NULL REFERENCES client_registrations(id),
  period_id uuid NOT NULL REFERENCES accounting_periods(id),
  imported_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  digest text NOT NULL,
  filename text NOT NULL,
  original bytea NOT NULL,
  parsed jsonb NOT NULL,
  UNIQUE (registration_id, period_id, digest)
);

CREATE TABLE gst_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id uuid NOT NULL REFERENCES firms(id),
  statement_id uuid NOT NULL REFERENCES gst_statements(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  books_digest text NOT NULL,
  tolerance_paise bigint NOT NULL CHECK (tolerance_paise >= 0),
  results jsonb NOT NULL,
  UNIQUE (statement_id, books_digest, tolerance_paise)
);

CREATE TABLE gst_review_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  firm_id uuid NOT NULL REFERENCES firms(id),
  run_id uuid NOT NULL REFERENCES gst_runs(id),
  result_index integer NOT NULL CHECK (result_index >= 0),
  user_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL CHECK (action IN ('resolve', 'reopen')),
  comment text NOT NULL CHECK (length(trim(comment)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON gst_review_events (run_id, result_index, id);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['gst_statements', 'gst_runs', 'gst_review_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY firm_isolation ON %I USING (firm_id = current_firm_id()) WITH CHECK (firm_id = current_firm_id())', table_name);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO bharaterp_app', table_name);
  END LOOP;
END $$;
