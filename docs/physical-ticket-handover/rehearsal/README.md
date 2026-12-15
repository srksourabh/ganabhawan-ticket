# QR rehearsal kit

> **REHEARSAL ONLY — NOT VALID FOR ACTUAL ENTRY OR COLLECTION.**
> Everything here lives in a throwaway local database called `rehearsal_*`. It never touches
> production. Production inventory, sales, revenue, payments and customers are not affected.

The step-by-step guide for testers is
[`../14-REAL-DEVICE-REHEARSAL-GUIDE.md`](../14-REAL-DEVICE-REHEARSAL-GUIDE.md). This page is for the
person who prepares the kit.

## What gets generated (not committed — regenerated on every run)

| Path | Contents |
|---|---|
| `qr/customer-a-single-daily.png` … `qr/customer-j-historical-format.png` | One labelled QR card per fictional customer |
| `rehearsal-tickets.pdf` | The same 10 cards, one per A4 page, ready to print |
| `rehearsal-reference.md` | Booking reference, email, ticket count, scenario and expected result per customer |
| `.local/staff-credentials.txt` | Synthetic staff sign-ins with **new random passwords each run** |
| `.local/https/` | A temporary local certificate authority and the server certificate (30 days) |

These paths are listed in `.gitignore`. Never commit them: the QR images contain working tokens
for the rehearsal database, and `.local/` holds passwords.

## Customers

| | Scenario | Expected at the handover desk |
|---|---|---|
| A | One daily ticket | Collect 1 |
| B | Five daily tickets across three programmes | One scan shows all 5; collect some (partial), scan again, collect the rest |
| C | Three tickets, same programme | Collect 3 |
| D | One All Together pass | The pass is one unit, collected once |
| E | Two daily tickets + one All Together pass | One scan shows 3 items |
| F | Booking cancelled | Refused: QR no longer valid |
| G | Booking refunded | Refused: refunded |
| H | Development (local) payment | Refused: no real payment |
| I | Payment without a verified mode | Refused: needs verification |
| J | Historical-format ticket (60 days old, QR from the email image link) | Collect 2 |

**At the door** every card is refused: entry is by **physical ticket only** (doc 21). The rehearsal
server runs with the production default (`ENTRY_POLICY` unset), so `/gate/admission` shows the
notice and its API refuses QR codes. That refusal is what to check there.

**Several desks at once:** the kit creates one admin and **five scanner accounts**
(`rehearsal.scanner1@…` to `rehearsal.scanner5@…`), one per phone or browser. The reference sheet
suggests who serves whom, and how to make two desks collide on the same customer.

Eligible customers (A–E, J) have **synthetic live-mode payments**. They were made through the
app's real purchase code with an in-process stand-in for Razorpay, so no real order or charge
exists. All names are fictional and every email address ends in `@example.test`, so no email can
ever reach a real person (and the generator sends none).

Zones are shown as **Front Block**, **Second Block** and **First Floor**. Play One starts about
45 minutes after you generate the kit. Handover stays possible until a programme ends, so
generate again on the day if the kit is older than a few hours.

## Commands

You need: Node 22+, a local PostgreSQL on `127.0.0.1`, Google Chrome (for rendering the cards),
and OpenSSL (Git for Windows includes it).

```sh
# 1. Point at a LOCAL database whose name starts with rehearsal_ (it will be created/replaced).
export REHEARSAL_CONFIRM=isolated-local-rehearsal
export REHEARSAL_DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:5432/rehearsal_ganabhawan'
unset DATABASE_URL DIRECT_DATABASE_URL

# 2. Create (or wipe and recreate) the rehearsal database and generate the kit.
npm run rehearsal:reset

# 3. Re-seed in place (keeps the database, wipes its rows, new tokens and passwords).
npm run rehearsal:generate

# 4. Serve it to phones on the same Wi-Fi over HTTPS (Ctrl+C to stop).
npx tsx scripts/rehearsal/serve.ts
#    prints: https://<this computer's LAN IP>:3443/gate/login
```

PowerShell users: `$env:REHEARSAL_CONFIRM='isolated-local-rehearsal'` and so on, then
`Remove-Item Env:DATABASE_URL, Env:DIRECT_DATABASE_URL -ErrorAction SilentlyContinue`.

To reset after a rehearsal (all handovers, admissions and logs gone, new QR codes): run
`npm run rehearsal:reset` again. There is deliberately **no** reset feature in the application
itself; production handovers can never be undone this way.

## Safety checks (all must pass before anything is written)

`scripts/rehearsal/guard.ts`, tested in `tests/rehearsal-guard.test.ts`:

1. `REHEARSAL_CONFIRM=isolated-local-rehearsal` must be set. `NODE_ENV` is not relied on.
2. `REHEARSAL_DATABASE_URL` must be a `postgres://` URL on `127.0.0.1`, `localhost` or `::1`, name a
   database `rehearsal_<name>`, and mention no hosted provider (Neon, AWS, Supabase …).
3. The shell must not be a production or deployment environment (`DEPLOY_ENV=production|staging`,
   `NODE_ENV=production`, `APP_MODE=live`, Cloudflare or Vercel variables), and any
   `DATABASE_URL`/`DIRECT_DATABASE_URL` in the shell must be local too.
4. After connecting, the server must report that database name and a loopback address, and the
   database must contain the `rehearsal_environment_marker` table that only `--reset` creates.

The generator and the server then set `DATABASE_URL` and `DIRECT_DATABASE_URL` to the rehearsal
database themselves, so `.env.local` (which may name production) is never used for the database,
and they override every external service: no Razorpay secrets (purchases are refused with
`CONFIG_INVALID`), no email or SMS keys, placeholder Clerk keys.

## The rehearsal server

`scripts/rehearsal/serve.ts` runs `next dev` with HTTPS on this computer's **private LAN address
only** (it never binds `0.0.0.0` and opens no tunnel). It is configured like the live site so
tickets are judged exactly as in production, but it cannot sell anything. Staff must sign in; the
scanner starts **off** (the production default) and an admin turns it on from the dashboard.

Verified on 2026-12-10 from this computer over CA-verified HTTPS (the same API calls the phone
pages make): staff sign-in, scanner-off refusal, admin turning the scanner on, one QR showing all
five of customer B's tickets, a partial handover with receipt, refusal of H and of a fabricated
QR, the admin log, and refused purchases. **Not yet verified on a real Android or iPhone camera**:
that is the purpose of the guide.
