# 25 · One QR retrieves every purchase: verification

## Finding

**Implemented; was insufficiently tested. No code change needed.** Existing tests covered two
bookings for one customer; five independent bookings were never exercised.

## Why it works (source)

1. `lookupByQr` (`src/lib/handover.ts:308`) resolves the scanned QR's digest to its ticket and that
   ticket's booking owner, `bookings.user_id` (line 316).
2. It then loads **all** units of that account: `loadUnits(db, { customerId })` →
   `UNITS_SQL … WHERE b.user_id=$1` (lines 109–128). Nothing restricts the list to the scanned
   booking, checkout, programme or date.
3. One account per customer: guest checkout reuses the account by `lower(contact)`
   (`src/lib/auth.ts:218`), sign-in resolves by contact, and `users.contact` is UNIQUE
   (migration 0001). Repeat purchases therefore land on the same account.
4. Eligibility is still per ticket (shared rule, `src/lib/ticket-eligibility.ts`): ineligible tickets
   are shown with the reason but cannot be selected; the 3 historical unverified-payment bookings stay
   blocked.
5. No cross-customer exposure: the list is filtered by the owner of the scanned ticket; a handover
   request naming another customer's tickets is refused (`NOT_THIS_CUSTOMER`).

## Tests (`tests/integration-handover-repeat-purchases.test.ts`)

| Scenario | Result |
|---|---|
| 5 separate bookings (5 payments) for 5 programmes, one in a different zone: each of the 5 QR codes, and the email lookup, return the same 5 tickets; each shows its own booking reference, zone, status *Not Yet Handed Over*; grouped by programme | pass |
| Select one, then Select All (only the remaining 4) | pass |
| Separate checkouts on different dates (one 20 days earlier) + one 3-line cart checkout (2 programmes, 2 zones, quantities 1/2/3): the early QR and a cart QR return the same 8 tickets | pass |
| Several daily tickets for one programme, several programmes, two All Together passes: 6 items, passes listed separately, one item each with their programmes | pass |
| Another customer's tickets never appear and cannot be handed over through this lookup | pass |

Screenshot: `print-and-repeat-screenshots/04-one-qr-five-programmes.png` (real UI, simulated camera,
synthetic customer *Riya Mukherjee*: Macbeth 2.0, Pratham Partha, Raktakarabi, Bisarjan,
Muktadhara — five bookings, 5 / 0 / 5).
