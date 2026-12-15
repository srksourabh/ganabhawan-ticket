-- 0014: physical ticket handover, scanner management and online booking controls.
-- Additive only: four NEW tables and their indexes. No existing table, column, row, key,
-- sequence or constraint is changed; bookings, tickets, QR credentials, payments, refunds,
-- pools, admissions and audit_events stay exactly as they are.
-- Defaults keep today's behaviour until an administrator changes something:
--   * physical ticket handover starts DISABLED (enable it after the rehearsal);
--   * online booking, daily sales and season sales start OPEN (the existing server settings
--     ALLOW_PUBLIC_SALES and SEASON_TICKET_SALES_ENABLED still apply on top, unchanged).
-- No historical handover is created: every existing ticket starts "not yet collected".
-- Physical handover is a separate event from programme admission (admissions is untouched).
-- Reverse with db/rollback/0014_down.sql.

-- One row of operational switches, changed from the admin panel (operations-settings.ts).
CREATE TABLE IF NOT EXISTS operations_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  handover_enabled boolean NOT NULL DEFAULT false,
  handover_changed_at timestamptz,
  handover_changed_by uuid REFERENCES users(id),
  handover_changed_by_name text,
  online_booking_open boolean NOT NULL DEFAULT true,
  daily_booking_open boolean NOT NULL DEFAULT true,
  season_booking_open boolean NOT NULL DEFAULT true,
  sales_changed_at timestamptz,
  sales_changed_by uuid REFERENCES users(id),
  sales_changed_by_name text,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO operations_settings(id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- A physical handover transaction: one confirmation by one staff member for one customer.
CREATE TABLE IF NOT EXISTS physical_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES users(id),
  customer_name text NOT NULL DEFAULT '',
  customer_email text NOT NULL DEFAULT '',
  method text NOT NULL CHECK (method IN ('QR', 'EMAIL')),
  verification text CHECK (verification IS NULL OR verification IN ('QR_CODE', 'BOOKING_REFERENCE', 'CONFIRMATION_SHOWN')),
  verification_reference text,
  lookup_event_id uuid,
  staff_id uuid NOT NULL REFERENCES users(id),
  staff_name text NOT NULL DEFAULT '',
  staff_role text NOT NULL DEFAULT '',
  -- Client-generated idempotency key, bound to the request it was first used for (request_digest).
  request_id uuid NOT NULL UNIQUE,
  request_digest text NOT NULL,
  daily_quantity int NOT NULL DEFAULT 0 CHECK (daily_quantity >= 0),
  season_quantity int NOT NULL DEFAULT 0 CHECK (season_quantity >= 0),
  total_quantity int NOT NULL CHECK (total_quantity > 0 AND total_quantity = daily_quantity + season_quantity),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS physical_handovers_customer ON physical_handovers(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS physical_handovers_staff ON physical_handovers(staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS physical_handovers_time ON physical_handovers(created_at DESC);

-- One physical collection unit handed over. unit_key 'TICKET' = the whole purchased ticket
-- (one daily ticket, or one All Together pass): the default fulfilment policy. A per-programme
-- policy for season passes would use the programme's show id as unit_key instead, without
-- touching entitlements. UNIQUE(ticket_id, unit_key) is the final guarantee that no unit is
-- ever handed over twice, whatever the client, device or timing.
CREATE TABLE IF NOT EXISTS physical_handover_items (
  handover_id uuid NOT NULL REFERENCES physical_handovers(id),
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  unit_key text NOT NULL DEFAULT 'TICKET',
  booking_id uuid NOT NULL REFERENCES bookings(id),
  booking_reference text NOT NULL,
  ticket_reference text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('DAILY', 'SEASON')),
  product_name text NOT NULL DEFAULT '',
  zone text NOT NULL DEFAULT '',
  show_id uuid,
  programme_title text NOT NULL DEFAULT '',
  starts_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (handover_id, ticket_id, unit_key),
  CONSTRAINT physical_handover_items_once UNIQUE (ticket_id, unit_key)
);
CREATE INDEX IF NOT EXISTS physical_handover_items_booking ON physical_handover_items(booking_id);

-- The single, centralised log of scanner and handover activity (and of scanner/sales switch
-- changes). Every staff member, device, the scanner dashboard and the admin logs read this one
-- table. Names, emails and staff names are copied at the time of the event, so renaming or
-- deactivating an account never rewrites history. No QR token, password or payment id is stored.
CREATE TABLE IF NOT EXISTS scan_handover_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_type text NOT NULL CHECK (event_type IN (
    'QR_SCAN_SUCCESS', 'QR_SCAN_INVALID', 'QR_SCAN_DUPLICATE',
    'EMAIL_LOOKUP_SUCCESS', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS',
    'HANDOVER_SUCCESS', 'HANDOVER_DUPLICATE_BLOCKED', 'HANDOVER_FAILED', 'HANDOVER_INELIGIBLE',
    'SCANNER_ENABLED', 'SCANNER_DISABLED', 'SALES_OPENED', 'SALES_CLOSED')),
  status text NOT NULL CHECK (status IN ('SUCCESS', 'FAILED', 'BLOCKED', 'INFO')),
  method text CHECK (method IS NULL OR method IN ('QR', 'EMAIL', 'ADMIN')),
  customer_id uuid REFERENCES users(id),
  customer_name text,
  customer_email text,
  booking_references text[] NOT NULL DEFAULT '{}',
  ticket_ids uuid[] NOT NULL DEFAULT '{}',
  ticket_references text[] NOT NULL DEFAULT '{}',
  ticket_types text[] NOT NULL DEFAULT '{}',
  programme_names text[] NOT NULL DEFAULT '{}',
  season_names text[] NOT NULL DEFAULT '{}',
  zones text[] NOT NULL DEFAULT '{}',
  quantity int NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  daily_quantity int NOT NULL DEFAULT 0 CHECK (daily_quantity >= 0),
  season_quantity int NOT NULL DEFAULT 0 CHECK (season_quantity >= 0),
  lookup_event_id uuid,
  scanned_at timestamptz,
  handover_id uuid REFERENCES physical_handovers(id),
  handover_reference text,
  staff_id uuid REFERENCES users(id),
  staff_name text,
  staff_role text,
  setting text,
  target_label text,
  previous_value boolean,
  new_value boolean,
  reason text,
  request_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scan_handover_events_time ON scan_handover_events(created_at DESC, seq DESC);
CREATE INDEX IF NOT EXISTS scan_handover_events_type ON scan_handover_events(event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS scan_handover_events_staff ON scan_handover_events(staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS scan_handover_events_customer ON scan_handover_events(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS scan_handover_events_handover ON scan_handover_events(handover_id);
CREATE INDEX IF NOT EXISTS scan_handover_events_bookings ON scan_handover_events USING gin (booking_references);
CREATE INDEX IF NOT EXISTS scan_handover_events_tickets ON scan_handover_events USING gin (ticket_references);
