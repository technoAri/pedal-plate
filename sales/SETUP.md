# Pedal Plate sales counter: setup

The sales counter is the page at `pedalplate.in/sales` (`sales.html`). Sales are stored in a
Google Sheet that you own, through a small Google Apps Script (`sales/apps-script/Code.gs`).
Until the script URL is added to the page, `/sales` runs in **demo mode** with sample data
that stays on the phone.

Setup takes about 10 minutes and is done once.

## 1. Create the Sheet and the script

1. Sign in to the Google account the business will use, and create a new Google Sheet
   named **Pedal Plate Sales**.
2. In the Sheet, open **Extensions → Apps Script**.
3. Delete the sample code, paste in the whole of `sales/apps-script/Code.gs`, and save.
4. Near the top of the code, change `FIRST_FOUNDER_NAME` and `FIRST_FOUNDER_PIN` to your own
   name and a 4-digit PIN. Save.
5. In the toolbar, choose the function **setup** and click **Run**. Approve the permissions
   (it only needs access to this Sheet). This creates the tabs, a sample menu, two carts
   with a ₹500 float, and your founder login.
6. Change `FIRST_FOUNDER_PIN` back to `'0000'` in the code and save, so the PIN isn't left in
   the script. Once the app is connected (step 3), log in, tap your initial at the top, and set a
   new PIN there.

## 2. Publish the script as a web app

1. Click **Deploy → New deployment**, and choose type **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**.
   (Anyone can reach the URL, but every action except login needs a valid PIN session.)
3. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

## 3. Connect the page

In `sales.html`, `club.html` (the customer's Pedal Club card) and `index.html` (the homepage menu), set the same URL:

```js
const API_URL = 'https://script.google.com/macros/s/…/exec';
```

Commit, and push after the owner's OK. `pedalplate.in/sales#demo` still opens demo mode
for training.

## 4. Fill in the Sheet

| Tab | What to edit |
|---|---|
| **Menu** | **The one place for the menu**: the sales app, bills, free meals, reports and the website all read it. Easiest from the app: founder → **Menu** to switch today's combos on or off, change prices, add a half price, rename, add a combo, and set **Name and website** (show on website: when switched on / always / never; days; photo). In the Sheet: one row per combo **and size**, same `item_id` for the Half and Full rows, `type` is `veg` or `nonveg`, `active` `yes`/`no`, `website` `yes`/`no`/blank, `days` like `Mon,Wed,Fri`, `photo` the name of a processed photo in `images/menu` (for example `polao-chicken`). Partners' phones pick up changes within a minute; the website within 5 minutes (at once when changed from the app). New combos never need the script redeployed. **Extras** (Extra rice, Extra chicken): rows with `type` `extra`, `size` `Extra`, a `price`, and optionally `unit` (e.g. `piece`, shown as "₹30 a piece"). `setup()` adds Extra rice ₹50 and Extra chicken ₹30 once; change prices or switch them off from the app (founder → **Menu → Extras**). To stop selling an extra, switch it off rather than deleting the row. |
| **Carts** | Easiest from the app: founder → **Menu → Carts and fair prices** to add a cart, change its name or float, switch it off, or give it **special prices**. In the Sheet: one row per cart: `cart_id` (e.g. `C3`), name, `float` (₹ kept in the pouch every morning), `active`, `special` (`yes` = sells at its own prices). |
| **CartPrices** | Written by the app (Carts screen): `cart_id`, `item_id`, `size`, `price`. Used only while that cart's `special` is `yes`. A size that isn't on the Menu (e.g. a Half sold only at the fair) is sold only at that cart. |
| **Settings** | `undo_minutes`, `session_hours`, `pin_length`, `timezone`, and the Pedal Club rules below. |
| **Partners** | Add partners from the app (founder → Partners → Add partner). Add more founders by running `addFounder` from the Apps Script editor. Never delete rows: switch people off instead. |

The other tabs (**Sales, Closes, BankUpi, Sessions, Log, Customers, Passes, Stamps, Bills**) are written by the app. Read them,
build charts or pivot tables from them, but don't edit their columns.

## Daily use

- **Partners (riders):** log in with the PIN and pick **today's combo** (picked for them when only one
  combo is on; the phone remembers it for the day). For each customer: tap **Full** / **Half** for every
  plate, optionally **📷 Scan customer** (their Pedal Club card QR, any phone camera) or **Type number**,
  then **Cash** or **UPI** finishes the order. With a customer, WhatsApp opens with the bill filled in:
  press Send. A ready free meal is offered automatically (scan, or the 4-digit card code). Three tabs:
  **Sell**, **My day** (totals, undo last order, **Close my day**), **More** (bulk / delivery / missed
  sale, change combo or cart, change PIN, switch partner). The camera needs https (pedalplate.in is).
- **Founders:** **Today** (any day with the date picker, plus the UPI check against the bank),
  **Menu** (today's combos and prices), **Reports** (any date range up to 3 months, with
  **Daily summary** and **Every sale** CSV downloads that open in Excel or Google Sheets),
  **Partners** (add, reset PIN, switch off, recent changes), **Sell**.

## WhatsApp bills and Pedal Club

**Bill (optional).** After tapping Cash/UPI, the partner taps **WhatsApp bill**, ticks the
customer's plates (the latest ones are ticked already), types the number (or the last 4 digits
for a regular) and taps **Make bill**. **Open WhatsApp** opens a chat with the bill filled in on
the cart phone; the partner presses send. This uses normal WhatsApp, so it costs nothing.
First-time numbers need the customer's OK (tick box).

**Pedal Club (reward).** Each paid walk-in plate on a bill gets one stamp. After `club_stamps`
stamps (9), the next combo is free: every 10th meal. Settings:

| Setting | Default | Meaning |
|---|---|---|
| `club_on` | yes | `no` pauses new stamps (earned free meals can still be claimed) |
| `club_stamps` | 9 | paid plates per card; the next one is free |
| `club_days` | 30 | a card is valid this many days, counting the day of its first stamp |
| `club_daily_cap` | 2 (Pedal Plate uses 4) | most stamps per phone number per day, across all carts |
| `club_stamp_minutes` | 60 | a plate can get its stamp only this long after it was tapped |
| `club_grace_days` | 7 | a free meal that becomes ready near the end can still be claimed this many days later |
| `club_new_flag` | 15 | flag a partner who adds this many new customers in a day |
| `site_url`, `bill_footer` | | card link and last line of every bill |

A changed rule applies to cards from then on (validity is fixed when a card starts).

**Extras.** Extra rice and Extra chicken are tapped under the plates (+ / −), with any combo or on their
own. They are added to the bill and the money, never to the plate count, and never earn stamps. On a
free-meal order the extras are still charged. Reports show them separately ("Extras" in the daily report).

**Full and Half stamps.** Every paid plate earns one stamp, Full (F) or Half (H); the customer's card
shows F or H with the date (D/M). Stamps from before this change have no size and count as Full. If the
daily limit cuts an order short, Full plates get their stamps first. When a card is full:
- all 9 stamps Full → the free meal is a **Full** plate;
- any Half stamp → the free meal is a **Half** plate. The rider can tick **Make it Full** and the
  customer pays the difference (Full price − Half price from the Menu tab, e.g. ₹80 − ₹50 = ₹30). It is
  saved as the free Half (₹0) plus a "Top-up" sale; the top-up is money, not a plate, and gets no stamp.
- A combo with no Half price gives a free Full, as before.

**Special (fair) prices per cart.** A cart with special prices (e.g. **Food fair**) sells at its own prices:
whoever picks that cart (More → Change cart) sees "Food fair prices" with the normal price crossed out, and
the server charges the cart's price. Blank = the normal Menu price. Bills, the day close, reports and the
daily report use the price actually charged. Pedal Club works as usual; a free meal is worth the cart's price,
and a free Half topped up to Full costs the difference in that cart's prices. When the fair ends, switch the
cart off (or turn special prices off); its sales stay in reports.

**Bill only (no Pedal Club).** For a new number the rider picks what the customer said yes to: **Pedal
Club** (bills + stamps, the number is saved) or **Bill only**: this one WhatsApp bill, no stamps, and
the number is not saved (the **Bills** tab keeps only the masked number in `bill_to`). If they come back,
they show as a new customer again.

**Free meal.** Partner taps **Free meal**, finds the number, and types the 4-digit code from
the customer's card (pedalplate.in/club, link in their bill). It is saved as a ₹0 sale
("Free" in Reports), so plates, boxes and stock still match. Five wrong codes lock that
number's claims for 6 hours.

**Rules that stop misuse:** stamps only come from a sale saved in the Sheet, tapped by the
same partner, today, within 60 minutes; each sale is stamped once; undoing a sale removes its
stamps; corporate, bulk, home delivery and free plates never get stamps; one card being
filled per number; the free meal needs the customer's code; partners see masked numbers.
Founders see flags under **Club → Needs a look** (a partner's own number, a card filled
unusually fast, wrong-code lockouts, stamps by hand, free meals without code).

**Founder fallback (manual).** Under **Club**: **Add stamps by hand** (for plates that missed
their stamp: no signal, a partner forgot, a complaint; a reason is required and it is logged),
**Tell them on WhatsApp** afterwards, search a customer to remove a stamp, cancel a free
meal, put a number on hold, resend the card link or delete their data. On the **Free meal**
screen, founders can tick **Customer can't show the code** and give a reason.

**No signal (whole orders).** Every order is saved on the phone as one package (plates, Cash/UPI,
the customer if any) and sent when there is signal. The server saves each package whole: plates,
stamps and bill together, and a resend after weak signal never adds anything twice. Without signal
the rider can still scan a card or type a number; stamps follow the time of the order (daily limit for
that day; orders more than 2 days old get no stamps). Bills from such orders appear on the Sell screen
as **"WhatsApp bills to send"**; tap each to open WhatsApp. Free meals need signal. The sales page itself
opens without signal once it has been opened once on that phone (`sales-sw.js`, scope `/sales` only).

**Notifications.** Every bill already carries the stamp count and card link, sent from the cart
phone at no cost. Fully automatic messages (with nobody pressing send) need the WhatsApp
Business Platform, which Meta charges per message; not set up.

**Customer data.** Phone numbers are only in the **Customers** tab. If someone asks to be
removed: Club → find them → **Delete their data**. Their stamps and bills stay without the number.

## Daily report (email + WhatsApp, about 1 am)

Every night at about 1 am (India time) the script sends a report of the day that just ended:
sales, cash and UPI, what needs a look (carts not closed, cash short or over, UPI not checked),
each partner, each combo, Pedal Club and the last 7 days.

- **Switch it on once:** in the Apps Script editor pick `installDailyReport` in the function list,
  press **Run** and allow the permissions (send email, connect to an external service).
  Then run `sendReportNow` to get yesterday's report straight away.
- **Who gets it:** Settings tab, `report_emails` (comma list; default pedalplate.food@gmail.com).
- **WhatsApp:** Settings tab, `report_whatsapp`: one `number:apikey` per phone, comma separated
  (e.g. `917699149899:123456`). Each phone gets its free API key from CallMeBot once
  (callmebot.com, "WhatsApp" page). CallMeBot is a free, unofficial service for personal alerts.
- **Pause it:** set `report_on` to `no`.

## Expenses and profit (Spend tab)

Everyone has a **Spend** tab. Type what was spent as plain text, one item per line or comma:
`chicken 1250, veg 430, toto 60+60, plates 180` (English, Bangla or Banglish; `60+60` and `2x60` are added up;
quantities like `5kg` are kept in the name, not read as the amount). Tap **Read**, check each line's amount and
category, then **Save**. Without signal, expenses wait on the phone and send by themselves, like sales.

- **Categories** come from the words in the **ExpenseWords** tab (a starter list of about 370 words that
  `setup()` adds once). A line with no known word goes to **Other**. Pick its category once and the app
  saves that word (`learned_by`), so every phone sorts it next time. Changing a category later also teaches the word.
- **ExpenseCategories** holds the categories and their group: `food` (food cost), `operating`, or `onetime`
  (utensils and equipment: listed on their own, not taken out of the daily P&L). Add, rename or switch off
  (`active` = `no`) categories here; phones pick changes up within about 5 minutes.
- **Gross P&L** = sales − food cost. **Net P&L** = gross − operating costs (including partner pay).
  The pouch "cash spent" at closing time is **not** counted (it would double-count typed expenses).
- **Partners** add their own expenses for today or yesterday and can change or delete only those.
  **Founders** see every expense, pick any past date, edit anything, see the P&L (**Day & P&L**, **Breakdown**:
  today, this week, this month, last month), manage words (**Words**), and enter **Partner pay**
  (optional; for a day, a week or a month, spread evenly over those days). Partners never see the P&L or pay.
- **Tabs:** **Expenses** (every line, never deleted: a deleted expense gets `status` = `void`),
  **ExpenseWords**, **ExpenseCategories**, **PartnerPay**, and **DailyPL** (one row per day with sales,
  food cost, gross, operating, partner pay, net, one-time and one column per category, written by the
  nightly report).
- The nightly email gets a **Profit & loss** section, **Spend by category** (today and month so far), and
  month boxes. Lines still in **Other**, and a day with sales but no expenses entered, appear under
  **Needs a look**.

To switch it on: paste the new `Code.gs`, run **setup** once (it adds the five tabs and the starter
words, and deletes nothing), deploy a **new version**, then update `sales.html`.

## Updating the script later

1. Paste the new `Code.gs` over the old one and save.
2. Run **setup** again. It only adds missing tabs and columns (for example the `leftover`
   column in **Closes**); it never deletes data.
3. **Deploy → Manage deployments → Edit → Version: New version → Deploy.** The URL stays the same.

Update the script **before** the website (sales.html, club.html): a phone with the new page on the old
script simply shows the old screens (no extras, the old tick box, free Full), and an old page on the new
script keeps working as before. The new script adds the `size` column in **Stamps**, `bill_to` in
**Bills** and `unit` in **Menu**, plus the two extras rows, when **setup** is run.

## How the money check works

- **Cash, per partner:** each cart's pouch starts the day with its fixed float. At close,
  the pouch should hold `float + cash sales − cash spent`. The app shows the difference
  and how much to hand over.
- **UPI, whole business:** all carts share one QR, so a founder enters the day's UPI from the
  bank in **Today → UPI check**, and the app compares it with UPI tapped by all partners.
- **Boxes:** boxes sent out minus boxes returned should equal plates tapped.

## Limits to know

- Google Sheets holds 10 million cells. At about 2,500 plates a day the **Sales** tab fills in
  roughly a year. Before then, copy old months to an archive Sheet, or move the backend to a
  database. The page talks to the backend through one `api()` function, so only that function
  changes.
- Apps Script answers in 1–2 seconds. Taps never wait for it: they are queued on the phone and
  sent in the background.
