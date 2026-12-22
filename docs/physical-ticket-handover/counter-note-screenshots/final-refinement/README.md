# Programme closure: counter note and mobile layout (final refinement)

Real browser screenshots of a **local server with synthetic test data**. The programmes, names and
prices shown (₹600 / ₹400 / ₹250) are **test data**. They are not the festival's real prices. Real
prices, programmes and sales settings were not read or changed.

The programme "Macbeth 2.0" was closed and reopened with the real admin switch (Booking Sales
Management → Programmes), on the local test database only.

| File | Shows |
|---|---|
| `01-before-mobile-closure-overlap.png` | Before, 390 px: the "Online booking closed" label covers the zone's location and squeezes its name |
| `02-after-mobile-closure-overlap-fixed.png` | After, same programme and width: name and location on one line, label below, price visible |
| `03-after-programme-closed-desktop-en.png` | Desktop (1400 px), English: the counter note under the three zones |
| `04-after-programme-closed-mobile-en.png` | Phone (360 px), English |
| `05-after-programme-closed-mobile-bn.png` | Phone (390 px), Bengali |
| `06-programme-open-unchanged.png` | A programme on sale: no note, the same layout as before |
| `07-programme-reopened-notice-removed.png` | The closed programme reopened by the admin: the note is gone and "Add daily" is back |
| `08-admin-individual-programme-closure-control.png` | Admin → Booking Sales Management → Programmes, with Macbeth 2.0 closed |

## When the note is shown

The note is shown only when an admin has closed online booking for **every zone** of the selected
programme, while online booking and daily booking are otherwise open.

It is not shown when the programme:
- is on sale;
- is sold out;
- has passed its normal sales close;
- has already started;
- has only some zones closed.

The master switch and the daily switch keep their own notice.

The note only gives information. It does not open online sales or promise that tickets are left at the counter.
