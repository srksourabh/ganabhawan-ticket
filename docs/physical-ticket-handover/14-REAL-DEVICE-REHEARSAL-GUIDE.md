# 14 · Real-device rehearsal guide (for testers)

> **REHEARSAL ONLY — NOT VALID FOR ACTUAL ENTRY OR COLLECTION.**
> You are testing a practice copy of the system with made-up customers. Nothing you do here
> affects real tickets, real customers, real money or the real website.

**What you need:** an Android phone with Chrome and/or an iPhone with Safari, connected to the
**same Wi-Fi** as the organiser's computer; the printed rehearsal cards (or the card images on a
second screen); the sign-in details the organiser gives you; about 45 minutes.

**What the organiser does first** (technical, see `rehearsal/README.md`):
`npm run rehearsal:reset`, then `npx tsx scripts/rehearsal/serve.ts`. The server prints the exact
address, e.g. `https://192.168.1.20:3443/gate/login`. Print `rehearsal/rehearsal-tickets.pdf`.
The organiser hands each tester a **scanner** sign-in (email + password from
`rehearsal/.local/staff-credentials.txt`); the organiser keeps the **admin** sign-in.
Passwords change every time the kit is regenerated. Never write them on the printed cards.

Write down the result of each step (✅ / ❌ + a short note + phone model). A photo of the phone
screen is welcome — but do not photograph the sign-in details.

---

### Step 1 — Trust the rehearsal certificate (once per phone)

The practice server uses its own temporary security certificate. Install it so the camera works.

- **Android (Chrome):** the organiser sends you `rehearsal-ca.crt` (from
  `rehearsal/.local/https/`). Open *Settings → Security & privacy → More security settings →
  Encryption & credentials → Install a certificate → CA certificate* and choose the file.
  (Menu names vary a little by brand.)
- **iPhone (Safari):** AirDrop or email the file to the iPhone, open it, then *Settings →
  General → VPN & Device Management →* install the downloaded profile. Then *Settings → General →
  About → Certificate Trust Settings →* switch **on** full trust for
  “Ganabhawan Rehearsal Local CA (temporary)”.

✅ Expected: no warning page when you open the address in step 2.
**After the rehearsal, remove the certificate** (same menus → remove / delete profile).

### Step 2 — Open the sign-in page

Type the address the organiser gives you, exactly, including `https://` and `:3443`, e.g.
`https://192.168.1.20:3443/gate/login`.
✅ Expected: “Gate Staff Login”, with a padlock in the address bar.

### Step 3 — Sign in as a scanner

Enter the scanner email and password. ✅ Expected: you land on the physical ticket handover page.
❌ Report if the button is hidden behind the cookie banner, or the keyboard covers the fields.

### Step 4 — Scanner is OFF: nothing can be collected yet

The scanner starts switched off (the normal setting). Try to scan any card.
✅ Expected: “Scanning and email search are unavailable until an administrator opens physical ticket collection.” The Handover Dashboard still opens.

### Step 5 — Admin switches the scanner ON (organiser, on the computer or a phone)

Sign in at `…/admin/login` with the admin details → **Scanner Management** → turn the scanner
**ON** with a short reason (“Rehearsal”). ✅ Expected: the dashboard shows it ON, with your name
and the time. Testers refresh their page.

### Step 6 — Allow the camera (rear camera)

On the **Scan & Handover** tab, tap **📷 Scan Ticket QR Code**. The phone asks for camera permission: allow it.
✅ Expected: the **rear** camera opens (not the selfie camera). If it shows the front camera,
use the **Camera** list under the picture (it marks the rear camera “(rear)”) and report it.
- Android Chrome: if you pressed “Block” by mistake: tap the padlock → *Permissions → Camera → Allow*.
- iPhone Safari: *Settings → Safari → Camera → Allow*, or the “aA” menu → *Website Settings*.

### Step 7 — Customer A (one ticket)

Scan card **A**. ✅ Expected: the customer’s name, **1 ticket available to collect** (Front Block,
Rehearsal Play One). Confirm handover. ✅ A receipt number appears. Scan card A again:
✅ “already handed over” with the earlier receipt — nothing can be collected twice.

### Step 8 — Customers B, C, D, E, J (several items from one QR)

| Card | ✅ Expected after one scan |
|---|---|
| B | 5 tickets across three programmes. Hand over **only 2**, confirm; scan again → 3 remaining |
| C | 3 tickets for the same programme |
| D | 1 **All Together** pass, shown as **one** item |
| E | 2 daily tickets **and** 1 All Together pass (3 items) |
| J | 2 tickets (an older-style ticket bought 60 days ago) |

Also try: two testers scan **the same customer** at the same time and both press confirm →
✅ only one succeeds; the other sees it was already handed over.

### Step 9 — Customers F, G, H, I (must be refused)

| Card | ✅ Expected |
|---|---|
| F | Refused: the QR is no longer valid (booking cancelled) — no customer details shown |
| G | Refused: refunded — do not hand over |
| H | Refused: internal test booking (no real payment) |
| I | Refused: payment needs administrator verification |

Nothing from F–I may ever be collectable. ❌ Report immediately if any can be handed over.

### Step 10 — Door scanner (programme entry)

Open `…/gate/admission`. Choose **Rehearsal Play One**. Use the camera (or paste the code).
✅ A, B, C, D, J: **ADMITTED** the first time, **DENIED** the second time.
✅ E’s card is a Play Two ticket: **DENIED** at Play One. F–I: never admitted.
(Play One accepts entry from 60 minutes before its start until 15 minutes after; if every card
says “outside the allowed time window”, ask the organiser to regenerate the kit.)

### Step 11 — Difficult conditions

Repeat a few scans with: screen brightness low and high; the card held 15 cm and 50 cm away;
the card tilted and upside down; glare from a ceiling light; a card shown on another phone’s
screen; a crumpled or folded printout. Note which ones fail and how many tries it took.
✅ Expected: a code either reads correctly or not at all — it never shows the wrong customer.

### Step 12 — Admin checks, then everything off

Admin: the **Handover Dashboard** and **Handover Logs** show every scan and handover from the
testers, with staff names and times; **Export CSV** works. Then:
- switch the scanner **OFF** → testers’ scans are refused again;
- testers **sign out**; the organiser stops the server (Ctrl+C) and runs `npm run rehearsal:reset`
  if another round follows;
- everyone removes the rehearsal certificate from their phone (step 1).

---

**Report back:** phone model and OS version, browser, results for steps 1–12, and anything
confusing on screen. These results are what “real-device verification” means in
`18-RELEASE-READINESS-CHECKLIST.md`; until they are in, that item stays open.
