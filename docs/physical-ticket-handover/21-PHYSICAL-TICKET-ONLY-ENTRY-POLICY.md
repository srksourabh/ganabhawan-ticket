# 21 · Physical-ticket-only entry policy

**Policy:** customers enter the auditorium with the printed physical ticket they collected. The
customer QR code is used only at the handover desk and is **not** accepted for entry.

## How it is enforced

- `src/lib/env.ts` `entryPolicy()` reads the server environment variable `ENTRY_POLICY`.
  - unset, empty or any other value → `PHYSICAL_TICKET_ONLY` (**fail closed**)
  - exactly `digital-qr` (trimmed, any case) → `DIGITAL_QR`
- `src/lib/admission.ts` `admit()` — after the staff role check, before anything is read or written —
  throws `423 DIGITAL_ADMISSION_DISABLED` unless the policy is `DIGITAL_QR`. Every route that admits
  goes through `admit()`, so a direct API request (`POST /api/admission/scan`) is refused too; the
  admission page notice is a convenience, not the protection.
- `/gate/admission` shows **Entry by physical ticket only** and a link to the handover desk (also if the
  status cannot be loaded). The handover screen footer says entry is by physical ticket only.

## What is deliberately *not* there

- No admin or staff switch: the policy is not in `operations_settings`, so nobody can change it from
  the app. Changing it needs a deployment configuration change (ops).
- Not tied to the scanner switch: switching physical ticket scanning **off does not** turn QR entry on.
- No new migration; existing admission code and records are preserved unchanged (switching back to
  `digital-qr` keeps every earlier admission record, and duplicate-entry protection still works).
- No customer booking, payment or inventory data is touched.

## Configuration

| Environment | Value |
|---|---|
| Production | **leave `ENTRY_POLICY` unset** |
| Rehearsal server (`scripts/rehearsal/serve.ts`) | pinned to empty (physical only) |
| Integration tests of the admission engine | `digital-qr` in `useLiveStagingEnv`; the default is tested in `tests/integration-entry-policy.test.ts` |

To return to QR entry (management decision only): set `ENTRY_POLICY=digital-qr` in the Worker
configuration and redeploy; unset it to go back.

## Evidence

- `tests/integration-entry-policy.test.ts` (4): default/fail-closed parsing; every role refused with
  nothing written and the sales snapshot unchanged; scanner off ≠ admission on; `digital-qr` admits and a
  duplicate is denied; switching back keeps the record.
- `tests/e2e/gate.spec.ts` (5): notice shown, no token input or scan button; API with a genuine ticket →
  423; fabricated code → 423; handover footer.
- Six-browser run: `POST /api/admission/scan` from a signed-in scanner → 423 `DIGITAL_ADMISSION_DISABLED`;
  screenshot `final-workflow-screenshots/10-door-physical-ticket-only.png`.
