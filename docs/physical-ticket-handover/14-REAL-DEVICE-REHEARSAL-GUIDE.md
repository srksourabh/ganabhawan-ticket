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
The organiser hands each tester **their own scanner** sign-in (five exist:
`rehearsal.scanner1@example.test` … `scanner5`, passwords in `rehearsal/.local/staff-credentials.txt`);
the organiser keeps the **admin** sign-in. One account per phone, so the logs show who did what.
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

Scan card **A**. ✅ Expected: the customer’s name, **QR Successfully Scanned** and **Physical Tickets
Not Yet Handed Over** (1 ticket, Front Block, Rehearsal Play One). **Do not confirm yet.** A second
tester scans card A on another phone: ✅ **QR Previously Scanned** (who/when) and still **Not Yet Handed
Over** — scanning alone hands nothing over. Now confirm on one phone. ✅ A `PH-…` reference and **All
Physical Tickets Handed Over**. Scan card A again: ✅ **Already Handed Over — All Physical Tickets Have
Already Been Collected**, button greyed out.

### Step 8 — Customers B, C, D, E, J (several items from one QR)

| Card | ✅ Expected after one scan |
|---|---|
| B | 5 tickets across three programmes. Hand over **only 2**, confirm → **Partially Handed Over**; scan again → handed-over tickets show a filled ✓ “Already Handed Over”, 3 remaining. Tap one: it shows an outlined ✓ “Selected for Handover” (different from handed over) |
| C | 3 tickets for the same programme |
| D | 1 **All Together** pass, shown as **one** item |
| E | 2 daily tickets **and** 1 All Together pass (3 items) |
| J | 2 tickets (an older-style ticket bought 60 days ago) |

**Several desks at once** (as many phones as you have, each signed in as a different scanner):
- Two testers scan **the same customer** (card C), both **Select All**, and press confirm at the same
  moment → ✅ exactly one sees “Handed Over Successfully”; the other sees **Collection Conflict: Already
  Handed Over** and “Nothing was handed over”. The dashboard shows one handover and one conflict.
- Meanwhile other testers serve **different customers** (E, J, D) → ✅ all succeed; nobody waits.
- Each tester opens **Handover Dashboard** → ✅ everyone’s activity appears (within 30 seconds).

### Step 9 — Customers F, G, H, I (must be refused)

| Card | ✅ Expected |
|---|---|
| F | Refused: the QR is no longer valid (booking cancelled) — no customer details shown |
| G | Refused: refunded — do not hand over |
| H | Refused: internal test booking (no real payment) |
| I | Refused: payment needs administrator verification |

Nothing from F–I may ever be collectable. ❌ Report immediately if any can be handed over.

### Step 10 — The door: physical ticket only

Open `…/gate/admission`. ✅ Expected: **Entry by physical ticket only** and a button back to the
handover desk; there is no way to scan or paste a QR. Customers enter with their printed ticket.
Also check the bottom of the handover screen: ✅ “Entry to the auditorium is by physical ticket only…”.
Switching the scanner OFF (step 12) must **not** make door QR entry available.

### Step 11 — Difficult conditions

Repeat a few scans with: screen brightness low and high; the card held 15 cm and 50 cm away;
the card tilted and upside down; glare from a ceiling light; a card shown on another phone’s
screen; a crumpled or folded printout. Note which ones fail and how many tries it took.
✅ Expected: a code either reads correctly or not at all — it never shows the wrong customer.

### Step 12 — Admin checks, then everything off

Admin: the **Handover Dashboard** and **Handover Logs** show every scan and handover from the
testers, with staff names and times; **Export CSV** works. Press **Print Logs** on a phone (staff
dashboard) and on the computer (admin logs): the print dialog / Save as PDF shows only the report,
every matching record, headings on each page.

*Later purchase (optional):* after a customer's tickets are all collected, the organiser buys more
for the same customer on the rehearsal server's site (same email). Scanning the customer's
**original** QR must show the old tickets as Already Handed Over and only the new ones selectable;
collect them and check the logs show two separate handovers (doc 26).

Then:
- switch the scanner **OFF** → testers’ scans are refused again;
- testers **sign out**; the organiser stops the server (Ctrl+C) and runs `npm run rehearsal:reset`
  if another round follows;
- everyone removes the rehearsal certificate from their phone (step 1).

---

**Report back:** phone model and OS version, browser, results for steps 1–12, and anything
confusing on screen. These results are what “real-device verification” means in
`18-RELEASE-READINESS-CHECKLIST.md`; until they are in, that item stays open.
