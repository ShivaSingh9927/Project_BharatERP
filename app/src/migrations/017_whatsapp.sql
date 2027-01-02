CREATE TABLE whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id uuid NOT NULL REFERENCES firms(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  phone_number_id text NOT NULL,
  provider_id text NOT NULL,
  sender text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  message_type text NOT NULL,
  body text,
  media_id text,
  filename text,
  mime_type text,
  sent_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_by uuid REFERENCES users(id),
  UNIQUE (firm_id, client_id, phone_number_id, provider_id)
);
CREATE INDEX whatsapp_inbox_idx ON whatsapp_messages (firm_id,client_id,phone_number_id,sent_at DESC);
ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY firm_isolation ON whatsapp_messages USING (firm_id = current_firm_id()) WITH CHECK (firm_id = current_firm_id());
GRANT SELECT, INSERT ON whatsapp_messages TO bharaterp_app;
