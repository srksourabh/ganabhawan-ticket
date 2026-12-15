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
   Two coloured panels tell you where the customer stands (doc 19 has pictures):
   - **QR Successfully Scanned** (first time) or **QR Previously Scanned** (with how many times,
     when and by whom). *Scanning never hands anything over*: a previously scanned customer can
     still collect every ticket that is not yet handed over.
   - **Physical Tickets Not Yet Handed Over**, **Physical Tickets Partially Handed Over**
     (Total · Handed over · Remaining) or **Already Handed Over — All Physical Tickets Have Already
     Been Collected** (the **Handover Physically** button is greyed out; hand over nothing).
4. The tickets are grouped by programme; season passes are listed separately. Each ticket shows one status:
   - **Not Yet Handed Over** — empty box. Tap to select.
   - **Selected for Handover** — outlined green square ✓ on white, dashed label. Selected is *not* handed over yet.
   - **Already Handed Over** — filled round green ✓ on green, with time, staff name and `PH-…` reference. Cannot be selected.
   - **Ineligible** — red ✕ with the reason. Do not hand these over.
   **Select All** selects only eligible tickets that are not yet handed over; **Clear Selection** clears it.
5. Check the summary: "N tickets selected for physical handover." Give the customer exactly those printed tickets.
6. Press **Handover Physically** → read the dialog: "Confirm that you have physically handed over the selected tickets to the customer." → **Confirm Handover**.
7. **Physical Tickets Handed Over Successfully** shows the `PH-…` reference, whether the customer now has
   **All Physical Tickets Handed Over** or is **Partially Handed Over**, total eligible / handed over / remaining,
   and the date and time (IST). Then **Scan Next Customer**.

### A customer who bought more than once

- Scan **any one** of the customer's QR codes: every ticket and pass on their account appears,
  whichever booking, programme, zone or date it was bought in, each with its own booking reference.
- If they bought more **after** collecting earlier tickets, the screen shows **QR Previously Scanned**
  and **Physical Tickets Partially Handed Over**: the earlier tickets show *Already Handed Over* (with
  their original time, staff and `PH-…` reference) and the new ones *Not Yet Handed Over*. Select
  the new ones (or **Select All**, which only picks uncollected tickets) and hand them over as usual.
  This creates a new handover; the earlier one is not changed.
- A purchase still waiting for payment does not appear as collectable until the payment is confirmed.
- If the customer bought something while your screen was open, press **Refresh** to see it. Only the
  tickets you selected are ever handed over.

## Hand over by customer email

Use when the customer cannot show a QR code.

1. Type the exact email in **Search by Customer Email** → search.
2. If several customers use that email, you are asked for a **booking reference** — ask the customer for it.
3. Select tickets as above. Before **Handover Physically** is enabled, record how you checked the customer: **Customer gave a booking reference** (type it) or **Customer showed the booking confirmation**.

## Messages you may see

| Message | What to do |
|---|---|
| **QR Previously Scanned** (with count, who/when) | This customer was looked up before. Remaining tickets are still selectable. |
| **Already Handed Over — All Physical Tickets Have Already Been Collected** | Hand over nothing. Show the customer the time and staff name if asked. |
| **Collection Conflict: Already Handed Over** | Another desk handed over some of the tickets you selected while your screen was open. **Nothing** from your selection was recorded; the list has been refreshed. Re-check the remaining tickets with the customer and select again. |
| **No tickets eligible for physical collection** | Do not hand over. Refer the customer to the administrator. |
| **QR code not recognised** | Not a valid ticket. Try email search or refer to the administrator. |
| **Connection interrupted. Handover status could not be confirmed. Please check the dashboard or retry before handing over additional tickets.** | Press **Retry Handover** (safe: it can never record twice) or check the dashboard. Do not hand over more tickets until the status is confirmed. |
| A ticket became handed over on another device | The screen refreshes and shows it as handed over; nothing was recorded twice. |

## Handover Dashboard

Shows every scan and handover by every staff member, newest first, refreshed automatically every 30 seconds. The **Event** column says what happened (first scan, scanned again, partial or complete handover, conflict, …) and **Collection status** says "X of Y handed over · Z remaining" at that moment. Tick **My Handovers** to see only yours. Expand a row to see each ticket. Filter by date, customer, booking reference or programme.

**Print Logs** prints (or saves as PDF) a report of every record matching the filters you set,
including *My Handovers* — not only the page on screen. Your browser's print dialog opens; choose a
printer or *Save as PDF*. Printing changes nothing. If more than 2,000 records match, you are asked to
narrow the filters (for example to today's date).

## Entry to the auditorium: physical ticket only

Customers enter with the **printed ticket** you hand over. The customer QR code is **not** accepted at the
door: `/gate/admission` shows "Entry by physical ticket only" and the server refuses QR admission from
any device. Send anyone without a physical ticket to the handover desk. Handing over physical tickets
never admits anyone; scanning a QR never hands anything over. (Doc 21.)
