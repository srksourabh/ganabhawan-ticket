# 05 — Scanner Staff Operating Guide

## Sign in

1. Open `/gate/login` on the collection phone or tablet.
2. Use the email and password you already have. Wait until the button says **Login** (not "Loading…").
3. The top of the screen shows **Collection open** or **Collection closed** and **Signed in as <your name>**.

If it says "Physical ticket collection is currently closed. Please contact the administrator.", you cannot hand over tickets. You can still open **Handover Dashboard**.

## Hand over tickets with the QR code

1. **Scan & Handover** tab → **Scan Ticket QR Code**. Allow the camera. The rear camera is used; choose another under **Camera** if needed (remembered on this device).
2. Hold the customer's QR code (any one of their tickets) inside the frame. Reading stops automatically after one code.
3. Check the customer's **name and email** on screen.
4. The tickets are grouped by programme; season passes are listed separately.
   - Green-bordered tickets are ready. Tap to select — a green ✓ appears. **Select All** / **Clear Selection** are available.
   - Grey ✓ = already handed over (with time and staff name).
   - Red ✕ = not eligible (reason shown). Do not hand these over.
5. Check the summary: "N tickets selected for physical handover." Give the customer exactly those printed tickets.
6. Press **Handover Physically** → read the dialog: "Confirm that you have physically handed over the selected tickets to the customer." → **Confirm Handover**.
7. **Physical Tickets Handed Over Successfully** shows the `PH-…` reference. Then **Scan Next Customer**.

## Hand over by customer email

Use when the customer cannot show a QR code.

1. Type the exact email in **Search by Customer Email** → search.
2. If several customers use that email, you are asked for a **booking reference** — ask the customer for it.
3. Select tickets as above. Before **Handover Physically** is enabled, record how you checked the customer: **Customer gave a booking reference** (type it) or **Customer showed the booking confirmation**.

## Messages you may see

| Message | What to do |
|---|---|
| **Already Scanned** (with who/when) | This customer was looked up before. Remaining tickets are still selectable. |
| **All Physical Tickets Already Handed Over** | Hand over nothing. Show the customer the time and staff name if asked. |
| **No tickets eligible for physical collection** | Do not hand over. Refer the customer to the administrator. |
| **QR code not recognised** | Not a valid ticket. Try email search or refer to the administrator. |
| **Connection interrupted. Handover status could not be confirmed. Please check the dashboard or retry before handing over additional tickets.** | Press **Retry Handover** (safe: it can never record twice) or check the dashboard. Do not hand over more tickets until the status is confirmed. |
| A ticket became handed over on another device | The screen refreshes and shows it as handed over; nothing was recorded twice. |

## Handover Dashboard

Shows every handover by every staff member, newest first, refreshed automatically. Tick **My Handovers** to see only yours. Expand a row to see each ticket. Filter by date, customer, booking reference or programme.

## Programme admission

Door scanning for programme entry is separate: **Programme admission (door scanning)** link → `/gate/admission`. Handing over physical tickets never admits anyone to a programme.
