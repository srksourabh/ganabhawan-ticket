-- 0016: Physical Ticket Collection Register: one permanent number per booking line.
-- ADDITIVE ONLY: a new sequence, table and trigger; no existing object or row is changed.
--    Assigned once to each CONFIRMED booking (oldest first, by booking time then reference:
--    the order of the admin Booking Sheet) from a sequence, under an advisory lock, the first
--    time a register is prepared after the booking was confirmed. Never renumbered, never
--    reused (a sequence value is never handed out twice), never deleted (append-only), and
--    kept if the booking is later cancelled or refunded. Nothing is assigned by this migration.
CREATE SEQUENCE IF NOT EXISTS collection_register_seq AS bigint START 1;

CREATE TABLE IF NOT EXISTS collection_register_numbers (
  booking_id uuid PRIMARY KEY REFERENCES bookings(id),
  seq bigint NOT NULL UNIQUE DEFAULT nextval('collection_register_seq'),
  assigned_at timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE collection_register_seq OWNED BY collection_register_numbers.seq;

CREATE OR REPLACE FUNCTION collection_register_numbers_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'collection_register_numbers is append-only: register numbers are permanent';
END;
$$;

DROP TRIGGER IF EXISTS collection_register_numbers_append_only ON collection_register_numbers;
CREATE TRIGGER collection_register_numbers_append_only
  BEFORE UPDATE OR DELETE ON collection_register_numbers
  FOR EACH ROW EXECUTE FUNCTION collection_register_numbers_append_only();
