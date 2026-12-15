# 15 · Historical QR compatibility report

**Scope:** will the QR codes customers already hold — in confirmation emails sent through Resend,
on the ticket page, in downloaded or printed PDFs — work at the new handover desk and at the door?

**Short answer: yes, by construction and by test — with one honest limit.** The limit: no genuine
customer email was opened or tested. Only **synthetic fixtures in the same format** were tested,
on local databases. No real token was regenerated, no QR invalidated, no email resent, no booking
identifier changed, and no production handover performed.

## 1. What a ticket QR contains (and always has)

| Property | Value | Since |
|---|---|---|
| QR payload | the raw credential token, nothing else (no URL, no prefix, no JSON) | initial commit `084b464` (2026-09-06) |
| Token | `randomBytes(32).toString('base64url')` → 43 characters `[A-Za-z0-9_-]` | `084b464` |
| Stored as | `credentials.digest` = sha256 hex of the token; `encrypted_token` = AES-256-GCM | `084b464` |
| Looked up by | `hash(scanned text, trimmed)` → `credentials.digest` (door and desk alike) | door `084b464`; desk 0014 |

Evidence: `src/lib/security.ts` `token()`, `hash()`, `encrypt()`, `decrypt()` are byte-identical
to the initial commit (`git diff 084b464 -- src/lib/security.ts` changes only unrelated
functions). Every `QRCode.toDataURL/toBuffer` call in history encodes `decrypt(encrypted_token)`
(`git log -G "toDataURL|toBuffer"`: `084b464`, `b27d244`, `10934f8`). There is therefore **one
historical format**; nothing older needs a compatibility shim, and none was added.

## 2. Where customers hold a QR

| Place | Rendering | Path in code |
|---|---|---|
| Confirmation email (Resend) | `<img>` linking to `/api/ticket-qr/<ticket id + HMAC>`; 400 px, margin 2 | `src/lib/ticket-email.ts`, `app/api/ticket-qr/[code]/route.ts` (since `10934f8`, 2026-10-23) |
| Ticket page / pass | data URL, 480 px, margin 1 | `src/lib/tickets.ts` `ticketPass()` (since `b27d244`) |
| PDF download / print | PNG embedded in the PDF, 200 px, margin 1 | `src/lib/tickets.ts` `ticketPdf()` (since `084b464`) |

The email image link is served live from the ticket's **current ACTIVE credential**, so an old
email shows the same code as the ticket page, and stops showing one if the ticket is cancelled.
Emails sent before `10934f8` (2026-10-23) were plain text with a link to the ticket page
(`/tickets/<booking id>`, `confirmationLinks()`), not a QR image; those customers open the page (or
its PDF) and see the same code.

## 3. Tests (synthetic historical-format fixtures)

`tests/integration-historical-qr.test.ts` — 5 tests, all passing:

1. Purchases made through the real purchase code, then back-dated 90 days: tokens are 43-char
   base64url, digests sha256 hex — the historical format.
2. For daily tickets **and** an All Together pass, the image from the ticket page, from the email
   link and at PDF size each **decodes to exactly the token issued at purchase**; the PDF
   generator runs; a tampered email-link code returns 404.
3. **One QR retrieves all of the customer’s tickets** at the desk (scanning a daily ticket or the
   pass shows 2 daily + 1 pass); a code with stray spaces/newline from a scanner still matches.
4. The historical daily ticket and pass are **admitted** at the door, once per programme.
5. Lookups, page renders and PDF renders change **nothing** in `credentials` or ticket references.

The rehearsal kit adds customer **J**: a 60-day-old purchase whose card is the **email-link
image** itself; verified through the real lookup and admission code (2 collectable, admitted).

`tests/qr-reliability.test.ts` and `tests/qr-decode.test.ts` cover decoding at all three app sizes
and under poor conditions (doc 13 §10).

## 4. What remains unverified

- **Genuine historical emails** were not opened, scanned or tested (by design: no production
  access, no resend). Recommended owner check before the event, read-only: with the customer’s
  consent (or on an organiser’s own real purchase), open one real confirmation email per sales
  period on a phone and confirm the QR image still loads and matches the QR on the ticket page.
  Real tickets cannot be scanned on the rehearsal server (they do not exist there), and nothing
  should be handed over in production as a test.
- **Email clients that block remote images** (some Outlook and corporate settings) show no QR
  until “show images” is tapped; the customer can always open the ticket page or the PDF.
- **Real phone cameras** — see doc 14.
