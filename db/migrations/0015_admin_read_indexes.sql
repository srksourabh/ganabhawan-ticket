-- 0015: indexes for the admin read paths. ADDITIVE ONLY: no table, column, row or
-- constraint is changed or removed; no data is written.

-- Indexes for the confirming-payment and refund lookups (ticket-eligibility.ts
--   CONFIRMING_PAYMENT_LATERAL / REFUNDED_SQL). Without them every ticket in the
--   festival-wide summary sequentially scanned `payments` (cost tickets × payments),
--   which made Scanner Management and the handover summary time out (503) as sales grew.
--   Both tables are small; a plain CREATE INDEX holds a brief write lock on them.
CREATE INDEX IF NOT EXISTS payments_booking ON payments(booking_id);
CREATE INDEX IF NOT EXISTS refunds_booking ON refunds(booking_id);
