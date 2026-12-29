/**
 * Pedal Plate sales backend (Google Apps Script, bound to the sales Google Sheet).
 *
 * The sales page (sales.html, served at /sales) POSTs JSON here as text/plain:
 *   { "action": "login", "pin": "1234" }
 *   { "action": "record", "token": "...", "sales": [ ... ] }
 * Every reply is JSON: { ok: true, ... } or { ok: false, error: "message" }.
 *
 * The Sheet is the source of truth. Menu, prices, carts, floats and partners are
 * edited in the Sheet (or from the founder screens); nothing is hard-coded in the page.
 * To add a feature: add a tab to SCHEMA, add a handler to ACTIONS, and call it from
 * the page with api('yourAction', {...}).
 *
 * Setup: see sales/SETUP.md.
 */

const SCHEMA = {
  Settings: ['key', 'value', 'note'],
  Menu:     ['item_id', 'name', 'type', 'size', 'price', 'active', 'sort', 'website', 'days', 'photo', 'unit'],
  // Carts.special = yes: this cart sells at its own prices (CartPrices tab), e.g. a food fair stall.
  Carts:    ['cart_id', 'name', 'float', 'active', 'special'],
  // Special prices per cart. A size missing from the Menu tab (e.g. a Half sold only at the fair) is sold only at that cart.
  CartPrices: ['cart_id', 'item_id', 'size', 'price'],
  Partners: ['partner_id', 'name', 'role', 'cart_id', 'phone', 'backup', 'active', 'start_date', 'pin_hash', 'salt', 'created_at'],
  Sessions: ['token', 'partner_id', 'cart_id', 'expires_at'],
  Sales:    ['sale_id', 'created_at', 'date', 'partner_id', 'partner_name', 'cart_id', 'item_id', 'item_name', 'size', 'price', 'qty', 'amount', 'pay', 'source', 'status', 'void_by', 'void_at', 'order_type', 'ref', 'order_id'],
  Closes:   ['close_id', 'date', 'partner_id', 'partner_name', 'cart_id', 'plates', 'sales_total', 'cash_sales', 'upi_sales', 'float', 'spent', 'pouch_expected', 'pouch_counted', 'difference', 'handed_over', 'boxes_out', 'boxes_back', 'note', 'closed_at', 'leftover', 'free_plates'],
  BankUpi:  ['date', 'amount', 'upi_tapped', 'difference', 'entered_by', 'entered_at'],
  Log:      ['at', 'by', 'action', 'details'],
  // Pedal Club and bills. Phone numbers live only in Customers, so deleting a customer is one row.
  Customers: ['customer_id', 'phone', 'name', 'card_token', 'consent_at', 'consent_by', 'created_at', 'blocked', 'blocked_by', 'deleted_at', 'flag_ok', 'verified'],
  Passes:   ['pass_id', 'customer_id', 'code', 'issued_date', 'issued_at', 'valid_till', 'status', 'redeemed_at', 'redeem_sale_id', 'redeemed_by', 'issued_by', 'flag_ok'],
  // Stamps.size: Full or Half (the plate that earned it). Blank = a stamp from before Half stamps, counted as Full.
  Stamps:   ['stamp_id', 'pass_id', 'customer_id', 'sale_id', 'date', 'created_at', 'partner_id', 'partner_name', 'cart_id', 'status', 'void_by', 'void_at', 'size'],
  // Bills.bill_to: the masked number of a "bill only" customer (not a Pedal Club member, number not saved).
  Bills:    ['bill_no', 'created_at', 'date', 'partner_id', 'partner_name', 'cart_id', 'customer_id', 'sale_ids', 'amount', 'stamps', 'pass_id', 'order_id', 'bill_to'],
  // Expenses, typed as plain text in the app and sorted into categories. status: ok or void (deleted).
  // how: starter (matched a starter word), learned (matched a word someone taught), picked (chosen by hand).
  Expenses: ['expense_id', 'created_at', 'date', 'partner_id', 'partner_name', 'cart_id', 'item', 'amount', 'category', 'group', 'how', 'raw', 'status', 'edited_by', 'edited_at'],
  // Categories and their group: food (food cost), operating, or onetime (utensils and equipment: shown, not taken out of the daily P&L).
  ExpenseCategories: ['category', 'group', 'sort', 'active'],
  // Words the app looks for. learned_by is blank for the starter list. active = no switches a word off.
  ExpenseWords: ['word', 'category', 'learned_by', 'learned_at', 'active'],
  // Partner pay (optional, founders only), spread evenly over the days it covers.
  PartnerPay: ['pay_id', 'partner_id', 'partner_name', 'period', 'from', 'to', 'amount', 'note', 'entered_by', 'entered_at', 'status'],
  // One row per day, written by the nightly report (and the app's P&L screens read the same numbers).
  // Website pre-bookings (prebook.html). Text-formatted tab. status: awaiting, checking, confirmed, verified, collected,
  // not_received, cancelled, refunded. token = the customer's booking link (secret). checks = what the screenshot showed.
  Preorders: ['booking_id', 'created_at', 'cid', 'name', 'phone', 'email', 'pickup_date', 'slot', 'plates', 'unit_price', 'subtotal', 'discount', 'amount',
    'status', 'token', 'utr', 'img_hash', 'shot_id', 'paid_app', 'checks', 'auto', 'uploads', 'uploaded_at', 'paid_day', 'confirmed_at', 'confirmed_by',
    'verified_at', 'verified_by', 'collected_at', 'collected_by', 'sale_id', 'note', 'updated_at', 'club'],
  DailyPL:  ['date', 'sales', 'plates', 'food_cost', 'gross_pl', 'operating', 'partner_pay', 'net_pl', 'one_time', 'spent', 'updated_at'],
};

// Extras (Menu rows with type "extra", e.g. Extra rice, Extra chicken) and the top-up that turns a free
// Half into a Full are money, not plates: they never count as plates and never earn stamps.
// In the Sales tab their size is "Extra" or "Top-up".
const NOT_PLATES = { Extra: true, 'Top-up': true };
function isPlate(r) { return !NOT_PLATES[String(r.size || '')]; }
function isExtraType(t) { return String(t || '').trim().toLowerCase() === 'extra'; }
function menuSize(r) { return isExtraType(r.type) ? 'Extra' : (r.size || 'Full'); }

const DEFAULT_SETTINGS = [
  ['timezone', 'Asia/Kolkata', 'Used for the sales date'],
  ['session_hours', '18', 'How long a login lasts on a phone'],
  ['undo_minutes', '2', 'How long a partner can undo their own last sale'],
  ['pin_length', '4', 'Digits in generated PINs'],
  ['club_on', 'yes', 'Pedal Club stamps on (yes) or paused (no). Earned free meals can still be claimed.'],
  ['club_stamps', '9', 'Paid plates per pass. The next plate is free (9 = every 10th meal free).'],
  ['club_days', '30', 'Days a pass is valid, counting the day it is issued'],
  ['club_daily_cap', '4', 'Most stamps one phone number can get in a day'],
  ['club_stamp_minutes', '60', 'A sale can get a stamp only this many minutes after it was tapped'],
  ['club_grace_days', '7', 'Extra days to claim a free meal that became ready near the end of the pass'],
  ['club_new_flag', '15', 'Flag a partner who adds this many new customers in one day'],
  ['site_url', 'https://pedalplate.in', 'Used for the Pedal Club card link in bills'],
  ['bill_footer', 'Thank you! Pre-book on WhatsApp: +91 76991 49899', 'Last line of every WhatsApp bill'],
  ['report_on', 'yes', 'Daily report at about 1 am (yes/no)'],
  ['report_emails', 'pedalplate.food@gmail.com', 'Who gets the daily report email (comma list)'],
  ['prebook_on', 'yes', 'Website pre-booking open (yes/no). Stays closed until prebook_upi is filled in.'],
  ['prebook_upi', '', 'UPI ID customers pay to (the one on your QR). Shown only on the booking page.'],
  ['prebook_qr', '', 'Optional: the exact text inside your UPI app QR (scan it with any QR reader; starts upi://pay?). Its pa= must be prebook_upi. The booking page shows this QR as it is.'],
  ['prebook_payee', '', 'Name your UPI app shows for this UPI ID (e.g. on the payment screenshot). Used to check screenshots.'],
  ['prebook_item', 'Protein Plate', 'Name of the pre-booked item'],
  ['prebook_item_id', 'PROTEIN', 'item_id used for pre-booking rows in Sales'],
  ['prebook_item_note', 'Chicken salad bowl', 'One line under the name on the booking page'],
  ['prebook_price', '99', 'Price per plate (₹)'],
  ['prebook_cutoff_hour', '22', 'Lunch: book by this hour (24 h) the day before'],
  ['prebook_eve_cutoff_hour', '12', 'Evening: book by this hour (24 h) on the pickup day'],
  ['prebook_days', '7', 'How many days ahead customers can book'],
  ['prebook_closed_days', 'Sun', 'Days with no pickup (comma list: Sun, Mon …)'],
  ['prebook_closed_dates', '', 'Extra closed dates, comma list (yyyy-mm-dd)'],
  ['prebook_max_plates', '30', 'Most plates in one online booking'],
  ['prebook_slot_cap', '', 'Most plates per pickup (day + cart). Empty = no limit'],
  ['prebook_offer_pct', '10', 'Offer: % off (0 = no offer)'],
  ['prebook_offer_min_plates', '6', 'Offer: at least this many plates'],
  ['prebook_offer_min_bill', '500', 'Offer: bill of at least this much (₹) before the discount'],
  ['prebook_offer_till', '2026-12-20', 'Offer: last pickup date (yyyy-mm-dd). Empty = no end date'],
  ['prebook_offer_name', 'Inaugural offer', 'Offer name on the booking page'],
  ['prebook_auto_max', '1000', 'Bookings up to this amount (₹) can be confirmed automatically from the screenshot'],
  ['prebook_notify_emails', 'pedalplate.food@gmail.com', 'Who gets an email (with the screenshot) for every payment upload'],
  ['prebook_keep_days', '90', 'Screenshots are deleted this many days after pickup'],
  ['report_whatsapp', '', 'Daily report on WhatsApp: number:apikey from CallMeBot, comma list (e.g. 917699149899:123456)'],
];

// Edit these two lines before running setup() the first time, then change the PIN from the app.
const FIRST_FOUNDER_NAME = 'Arindam';
const FIRST_FOUNDER_PIN = '9999';   // set back to '0000' after setup() and change your PIN from the app (tap your name)

/* ---------- entry points ---------- */

function doPost(e) {
  let req = {};
  SETTINGS_CACHE = null; READ = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const handler = ACTIONS[req.action];
    if (!handler) return reply({ ok: false, error: 'Unknown action' });
    const res = handler.public ? handler.fn(req) : withSession(req, handler);
    return reply(Object.assign({ ok: true }, res));
  } catch (err) {
    if (!(err && err.userMessage)) console.error((req && req.action) + ': ' + (err && err.stack || err));   // details stay in the Apps Script log, never in the reply
    return reply({ ok: false, error: err && err.userMessage ? err.userMessage : 'Something went wrong. Try again.' });
  }
}

function doGet() {
  return reply({ ok: true, service: 'Pedal Plate sales', time: new Date().toISOString() });
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail(msg) { const e = new Error(msg); e.userMessage = msg; throw e; }

/* ---------- actions ---------- */

const ACTIONS = {
  login: { public: true, fn: login },
  config: { fn: (req, s) => ({ config: configFor(s.cart_id), me: publicPartner(s.partner, s.cart_id) }) },
  cartsList: { founder: true, fn: () => ({ carts: cartsAll(), menu: menuAll() }) },
  cartsSave: { founder: true, fn: cartsSave },
  record: { fn: recordSales },
  void: { fn: voidSale },
  mine: { fn: mineToday },
  changePin: { fn: changePin },
  close: { fn: closeDay },
  today: { founder: true, fn: founderToday },
  bankUpi: { founder: true, fn: saveBankUpi },
  partnersList: { founder: true, fn: () => ({ partners: rows('Partners').map(p => publicPartner(p)) }) },
  partnersAdd: { founder: true, fn: addPartner },
  partnersUpdate: { founder: true, fn: updatePartner },
  partnersResetPin: { founder: true, fn: resetPin },
  logList: { founder: true, fn: () => ({ log: rowsTail('Log', 60).reverse() }) },
  menuList: { founder: true, fn: () => ({ menu: menuAll() }) },
  menuUpdate: { founder: true, fn: menuUpdate },
  menuAdd: { founder: true, fn: menuAdd },
  report: { founder: true, fn: report },
  daySales: { founder: true, fn: daySales },     // founders: every sale of today or yesterday, to undo mistakes
  voidMany: { founder: true, fn: voidMany },     // founders: undo picked sales from today or yesterday
  clubFind: { fn: clubFind },
  clubBill: { fn: clubBill },
  clubRedeem: { fn: clubRedeem },
  clubCard: { public: true, fn: clubCard },
  clubOverview: { founder: true, fn: clubOverview },
  clubCustomer: { founder: true, fn: clubCustomer },
  clubVoidStamp: { founder: true, fn: clubVoidStamp },
  clubBlock: { founder: true, fn: clubBlock },
  clubForget: { founder: true, fn: clubForget },
  clubUndoRedeem: { founder: true, fn: clubUndoRedeem },
  clubFlagOk: { founder: true, fn: clubFlagOk },
  clubManual: { founder: true, fn: clubManual },
  menuPublic: { public: true, fn: menuPublic },
  prebookInfo: { public: true, fn: prebookInfo },
  prebookCreate: { public: true, fn: prebookCreate },
  prebookStatus: { public: true, fn: prebookStatus },
  prebookUpload: { public: true, fn: prebookUpload },
  preList: { fn: preList },                    // riders: today's pickups (first name, masked number); founders: everything
  preAct: { fn: preAct },                      // riders: hand over; founders: confirm, verify, not received, cancel, refund
  preShot: { founder: true, fn: preShot },
  clubJoin: { public: true, fn: clubJoin },
  orderSave: { fn: orderSave },
  expMeta: { fn: () => expMeta() },
  expAdd: { fn: expAdd },
  expList: { fn: expList },
  expUpdate: { fn: expUpdate },
  expWord: { founder: true, fn: expWord },
  payList: { founder: true, fn: payList },
  payAdd: { founder: true, fn: payAdd },
  payVoid: { founder: true, fn: payVoid },
  logout: { fn: (req, s) => { withLock(() => deleteWhere('Sessions', r => r.token === req.token)); CacheService.getScriptCache().remove('sess_' + req.token); return {}; } },
  setCart: { fn: (req, s) => {
    const cart = rows('Carts').find(c => String(c.cart_id) === String(req.cart_id) && truthy(c.active));
    if (!cart) fail('That cart is not active.');
    withLock(() => updateWhere('Sessions', r => r.token === req.token, { cart_id: String(cart.cart_id) }));
    rememberSession({ token: req.token, partner_id: s.partner.partner_id, cart_id: String(cart.cart_id), expires_at: s.expires_at }, s.partner.salt);
    return { me: publicPartner(s.partner, String(cart.cart_id)), config: configFor(String(cart.cart_id)) };
  } },
};

function withSession(req, handler) {
  const s = getSession(req.token);
  if (!s) fail('Your login has expired. Enter your PIN again.');
  if (handler.founder && s.partner.role !== 'founder') fail('Only founders can do this.');
  return handler.fn(req, s);
}

function login(req) {
  const pin = String(req.pin || '');
  if (!/^\d{4,6}$/.test(pin)) fail('Enter your PIN.');
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('login_fails') || 0);
  if (fails >= 12) fail('Too many wrong PINs. Wait 10 minutes and try again.');
  const p = partnersCached().find(r => r.pin_hash && r.pin_hash === hashPin(pin, r.salt));
  if (!p) { cache.put('login_fails', String(fails + 1), 600); fail("That PIN isn't recognised. Try again."); }
  if (!truthy(p.active)) fail(p.name + "'s PIN is switched off. Ask a founder.");
  const cart = String(req.cart_id || p.cart_id || '');
  const token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  const hours = Number(setting('session_hours', 18));
  const sess = { token, partner_id: p.partner_id, cart_id: cart, expires_at: new Date(Date.now() + hours * 3600e3).toISOString() };
  withLock(() => {
    if (Math.random() < 0.05) deleteWhere('Sessions', r => new Date(r.expires_at) < new Date());   // tidy up now and then, not on every login
    append('Sessions', sess);
  });
  rememberSession(sess, p.salt);
  return { token, me: publicPartner(p, cart), config: configFor(cart), expires_in_hours: hours };
}

function recordSales(req, s) {
  const list = Array.isArray(req.sales) ? req.sales.slice(0, 200) : [];
  if (!list.length) return { saved: [] };
  const menu = getMenuIndex(s.cart_id);
  const saved = [];
  withLock(() => {
    const seen = new Set(rowsTail('Sales', 4000).map(r => r.sale_id));
    const out = [];
    list.forEach(x => {
      const id = String(x.sale_id || '');
      if (!id) return;
      if (seen.has(id)) { saved.push(id); return; }      // already stored: safe to resend after a bad signal
      const key = x.item_id + '|' + x.size;
      const m = menu[key];
      const source = x.source === 'manual' ? 'manual' : 'tap';
      const pay = x.pay === 'UPI' ? 'UPI' : x.pay === 'Cash' ? 'Cash' : '';
      if (!pay) return;
      // Taps always use the price in the Menu tab. Missed sales may carry the price the partner entered.
      const price = source === 'manual' && Number(x.price) > 0 ? Number(x.price) : (m ? Number(m.price) : NaN);
      const qty = Math.max(1, Math.min(500, Math.round(Number(x.qty) || 1)));
      if (!(price > 0)) return;
      const at = x.created_at ? new Date(x.created_at) : new Date();
      out.push({
        sale_id: id, created_at: at.toISOString(), date: dateKey(at), partner_id: s.partner.partner_id, partner_name: s.partner.name,
        cart_id: s.cart_id, item_id: x.item_id, item_name: m ? m.name : String(x.item_name || x.item_id), size: x.size,
        price, qty, amount: price * qty, pay, source, status: 'ok', void_by: '', void_at: '',
        order_type: ORDER_TYPES.indexOf(x.order_type) >= 0 ? x.order_type : 'walkin', ref: '',
      });
      seen.add(id); saved.push(id);
    });
    appendMany('Sales', out);
  });
  return { saved };
}

function voidSale(req, s) {
  const id = String(req.sale_id || '');
  const undoMin = Number(setting('undo_minutes', 2));
  let done = false, logged = null;
  withLock(() => {
    const sh = sheet('Sales'); const data = sh.getDataRange().getValues(); const h = data[0];
    const ci = name => h.indexOf(name);
    for (let i = data.length - 1; i >= 1; i--) {
      if (String(data[i][ci('sale_id')]) !== id) continue;
      const isFounder = s.partner.role === 'founder';
      const own = String(data[i][ci('partner_id')]) === String(s.partner.partner_id);
      const age = (Date.now() - new Date(data[i][ci('created_at')]).getTime()) / 60000;
      if (!isFounder && (!own || age > undoMin + 1)) fail('This sale can no longer be undone. Ask a founder to correct it.');
      if (data[i][ci('status')] === 'void') { done = true; break; }
      sh.getRange(i + 1, ci('status') + 1, 1, 3).setValues([['void', s.partner.name, new Date().toISOString()]]);
      if (isFounder && !own) logged = id + ' (' + data[i][ci('partner_name')] + ')';
      clubAfterVoid(id, String(ci('ref') >= 0 ? data[i][ci('ref')] : ''), s.partner.name);
      done = true; break;
    }
  });
  if (logged) logAction(s.partner.name, 'void sale', logged);   // outside the lock: logAction takes the lock itself
  return { voided: done };
}

// Founders only: undo sales from today or yesterday (e.g. the same order tapped on two phones).
function undoDays() { const now = new Date(); return [dateKey(now), dateKey(new Date(now.getTime() - 864e5))]; }
function daySales(req) {
  const days = undoDays(), d = String(req.date || days[0]);
  if (days.indexOf(d) < 0) fail('Sales can be undone only for today and yesterday.');
  const list = rowsTail('Sales', 6000).filter(r => r.date === d).map(r => ({
    sale_id: String(r.sale_id), at: String(r.created_at), partner_id: String(r.partner_id), partner_name: r.partner_name,
    cart_id: String(r.cart_id), item_name: r.item_name, size: r.size, qty: Number(r.qty) || 0, amount: r.pay === 'Free' ? 0 : Number(r.amount) || 0, pay: r.pay,
    source: r.source, order_type: r.order_type || 'walkin', order_id: String(r.order_id || ''), status: r.status === 'void' ? 'void' : 'ok', void_by: r.void_by || '' }));
  return { date: d, days, sales: list };
}
function voidMany(req, s) {
  const days = undoDays();
  const ids = new Set((Array.isArray(req.sale_ids) ? req.sale_ids : []).slice(0, 300).map(String));
  if (!ids.size) fail('Pick the sales to undo.');
  const done = [], touched = {}, now = new Date().toISOString();
  withLock(() => {
    const sh = sheet('Sales'); const last = sh.getLastRow(); if (last < 2) return;
    const h = headerOf(sh), ci = k => h.indexOf(k), start = Math.max(2, last - 5999);
    const data = sh.getRange(start, 1, last - start + 1, h.length).getValues();
    data.forEach((r, i) => {
      const id = String(r[ci('sale_id')]); if (!ids.has(id) || r[ci('status')] === 'void') return;
      const d = dayOf(r[ci('date')]);
      if (days.indexOf(d) < 0) return;                                  // older days stay as they are
      sh.getRange(start + i, ci('status') + 1, 1, 3).setValues([['void', s.partner.name, now]]);
      clubAfterVoid(id, String(ci('ref') >= 0 ? r[ci('ref')] : ''), s.partner.name);
      done.push(id + ' ' + r[ci('partner_name')] + ' ' + r[ci('qty')] + ' ' + r[ci('size')] + ' ' + r[ci('item_name')] + ' ' + r[ci('pay')] + ' ' + r[ci('amount')]);
      touched[d] = true;
    });
    if (done.length) changed('Sales');
  });
  if (done.length) logAction(s.partner.name, 'undo sales', done.length + ': ' + done.join('; ').slice(0, 1500));
  Object.keys(touched).filter(d => d !== days[0]).forEach(d => { try { savePlDay(d, plFor(d, d)); } catch (e) {} });   // yesterday's P&L row
  return Object.assign(daySales({ date: String(req.date || days[0]) }), { undone: done.length });
}

function mineToday(req, s) {
  const d = dateKey(new Date());
  const sales = todaysSales(d).filter(r => String(r.partner_id) === String(s.partner.partner_id));
  const close = rows('Closes').filter(r => r.date === d && String(r.partner_id) === String(s.partner.partner_id)).pop() || null;
  let pre = null;   // today's paid website pre-orders still to hand over (a button on the Sell screen)
  try { const p = pbRecent(10).filter(b => b.pickup_date === d && (b.status === 'confirmed' || b.status === 'verified')); pre = { count: p.length, plates: p.reduce((n, b) => n + b.plates, 0) }; } catch (e) {}
  return { date: d, totals: totalsOf(sales), close, config: configFor(s.cart_id), me: publicPartner(s.partner, s.cart_id), pre };
}

function closeDay(req, s) {
  const d = dateKey(new Date());
  const pid = String(s.partner.partner_id);
  const t = totalsOf(todaysSales(d).filter(r => String(r.partner_id) === pid));
  const cart = rows('Carts').find(c => String(c.cart_id) === String(s.cart_id));
  const float = Number(cart ? cart.float : 0) || 0;
  const spent = Math.max(0, Number(req.spent) || 0);
  const counted = Number(req.pouch_counted);
  if (!(counted >= 0)) fail('Enter the pouch count.');
  const expected = float + t.cash - spent;
  const row = {
    close_id: Utilities.getUuid(), date: d, partner_id: pid, partner_name: s.partner.name, cart_id: s.cart_id,
    plates: t.plates, sales_total: t.total, cash_sales: t.cash, upi_sales: t.upi, float, spent,
    pouch_expected: expected, pouch_counted: counted, difference: counted - expected, handed_over: Math.max(0, counted - float),
    boxes_out: req.boxes_out === '' || req.boxes_out == null ? '' : Number(req.boxes_out),
    boxes_back: req.boxes_back === '' || req.boxes_back == null ? '' : Number(req.boxes_back),
    note: String(req.note || '').slice(0, 300), closed_at: new Date().toISOString(),
    leftover: req.leftover === '' || req.leftover == null ? '' : Math.max(0, Math.round(Number(req.leftover)) || 0),
    free_plates: t.freePlates,
  };
  withLock(() => append('Closes', row));   // a second close the same day is kept too; the latest one counts
  return { close: row, totals: t };
}

function founderToday(req) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(req.date || '') ? req.date : dateKey(new Date());
  const sales = todaysSales(d);
  const closes = rows('Closes').filter(r => r.date === d);
  const lastClose = {}; closes.forEach(c => lastClose[c.partner_id] = c);
  const by = {};
  sales.forEach(r => { (by[r.partner_id] = by[r.partner_id] || []).push(r); });
  const partners = rows('Partners').filter(p => by[p.partner_id] || (truthy(p.active) && p.role !== 'founder' && !truthy(p.backup)));
  const pre = sales.filter(r => r.order_type === 'preorder');   // website pre-bookings (UPI, in the totals, in no partner's pouch)
  const perPartner = partners.map(p => { const t = totalsOf(by[p.partner_id] || []); return Object.assign({ partner: publicPartner(p), close: closeNow(lastClose[p.partner_id], t) }, t); });
  const byItem = {};
  sales.forEach(r => { const k = r.item_name + (r.size && r.size !== 'Extra' ? ' · ' + r.size : ''); byItem[k] = (byItem[k] || 0) + Number(r.qty); });
  let bank = rows('BankUpi').filter(r => r.date === d).pop() || null;
  const tot = totalsOf(sales);
  if (bank && Number(bank.upi_tapped) !== tot.upi) bank = Object.assign({}, bank, { upi_tapped: tot.upi, difference: Number(bank.amount) - tot.upi, recalc: true });
  return { date: d, totals: tot, perPartner, byItem, bank, preorders: totalsOf(pre) };
}
// A close saved before a founder undid some of that partner's cash sales: check the pouch against the sales as they are now.
function closeNow(c, t) {
  if (!c || Number(c.cash_sales) === t.cash) return c || null;
  const expected = Number(c.float) + t.cash - Number(c.spent || 0), counted = Number(c.pouch_counted);
  return Object.assign({}, c, { cash_sales: t.cash, pouch_expected: expected, difference: counted - expected, recalc: true });
}

function saveBankUpi(req, s) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(req.date || '') ? req.date : dateKey(new Date());
  const amount = Number(req.amount);
  if (!(amount >= 0)) fail('Enter the UPI amount.');
  const tapped = totalsOf(todaysSales(d)).upi;
  const row = { date: d, amount, upi_tapped: tapped, difference: amount - tapped, entered_by: s.partner.name, entered_at: new Date().toISOString() };
  withLock(() => append('BankUpi', row));
  return { bank: row };
}

// A founder may type the PIN (manual override); otherwise a random one is made.
function chosenPin(req, exceptId) {
  if (req.pin == null || String(req.pin).trim() === '') return newPin();
  const pin = String(req.pin).trim();
  if (!/^\d{4}$/.test(pin)) fail('The PIN must be 4 digits.');
  if (/^(\d)\1+$/.test(pin)) fail('Choose a PIN that is harder to guess (not 1111, 2222…).');
  if (pinTaken(pin, exceptId)) fail('That PIN is already in use. Choose another.');
  return pin;
}

function addPartner(req, s) {
  const name = String(req.name || '').trim().slice(0, 40);
  if (!name) fail('Enter a first name.');
  const pin = chosenPin(req);
  const salt = Utilities.getUuid();
  const p = {
    partner_id: newId('P'), name, role: 'partner', cart_id: String(req.cart_id || ''),
    phone: String(req.phone || '').slice(0, 20), backup: req.backup ? 'yes' : 'no', active: 'yes',
    start_date: String(req.start_date || dateKey(new Date())), pin_hash: hashPin(pin, salt), salt, created_at: new Date().toISOString(),
  };
  withLock(() => append('Partners', p));
  partnersChanged();
  logAction(s.partner.name, 'added partner', name + ' (' + (p.cart_id || 'no cart') + (p.backup === 'yes' ? ', backup' : '') + ')');
  return { partner: publicPartner(p), pin };
}

function updatePartner(req, s) {
  const changes = {};
  if (req.cart_id != null) changes.cart_id = String(req.cart_id);
  if (req.active != null) changes.active = req.active ? 'yes' : 'no';
  if (req.backup != null) changes.backup = req.backup ? 'yes' : 'no';
  if (changes.active === 'no' && String(req.partner_id) === String(s.partner.partner_id)) fail("You can't switch off your own login.");   // check before changing anything
  let target;
  withLock(() => {
    target = updateWhere('Partners', r => String(r.partner_id) === String(req.partner_id), changes);
    if (!target) fail('Partner not found.');
    if (changes.active === 'no') deleteWhere('Sessions', r => String(r.partner_id) === String(req.partner_id));
  });
  partnersChanged();
  logAction(s.partner.name, 'updated partner', target.name + ': ' + Object.keys(changes).map(k => k + '=' + changes[k]).join(', '));
  return { partner: publicPartner(Object.assign(target, changes)) };
}

function resetPin(req, s) {
  const p = rows('Partners').find(r => String(r.partner_id) === String(req.partner_id));
  if (!p) fail('Partner not found.');
  if (p.role === 'founder' && String(p.partner_id) === String(s.partner.partner_id)) fail("Change your own PIN under More → Change my PIN, or ask another founder.");
  const manual = req.pin != null && String(req.pin).trim() !== '';
  const pin = chosenPin(req, p.partner_id); const salt = Utilities.getUuid();
  withLock(() => {
    updateWhere('Partners', r => String(r.partner_id) === String(p.partner_id), { pin_hash: hashPin(pin, salt), salt });
    deleteWhere('Sessions', r => String(r.partner_id) === String(p.partner_id));
  });
  partnersChanged();   // cached logins check the PIN salt, so the old logins stop at once
  logAction(s.partner.name, manual ? 'set PIN by hand' : 'reset PIN', p.name);
  return { pin, partner: publicPartner(p) };
}

function changePin(req, s) {
  const oldPin = String(req.old_pin || ''), pin = String(req.new_pin || '');
  if (s.partner.pin_hash !== hashPin(oldPin, s.partner.salt)) fail('Your current PIN is not right.');
  if (!/^\d{4,6}$/.test(pin)) fail('The new PIN must be 4 to 6 digits.');
  if (/^(\d)\1+$/.test(pin)) fail('Choose a PIN that is harder to guess.');
  if (pinTaken(pin, s.partner.partner_id)) fail('That PIN is already in use. Choose another.');
  const salt = Utilities.getUuid();
  withLock(() => updateWhere('Partners', r => String(r.partner_id) === String(s.partner.partner_id), { pin_hash: hashPin(pin, salt), salt }));
  partnersChanged();
  rememberSession({ token: req.token, partner_id: s.partner.partner_id, cart_id: s.cart_id, expires_at: s.expires_at }, salt);   // stay logged in on this phone
  logAction(s.partner.name, 'changed own PIN', '');
  return {};
}

/* ----- menu (founders change today's combos and prices from the app) ----- */

// Website fields: website = yes (always show) / no (hide) / blank (show while switched on);
// days = "Mon,Wed,Fri" (card tags and the Today badge); photo = name of a processed photo in images/menu.
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function cleanDays(v) {
  const out = []; String(v || '').split(/[,\s\/]+/).forEach(x => { const i = DAY_NAMES.findIndex(d => d.toLowerCase() === x.slice(0, 3).toLowerCase()); if (i >= 0 && out.indexOf(DAY_NAMES[i]) < 0) out.push(DAY_NAMES[i]); });
  return out.sort((a, b) => DAY_NAMES.indexOf(a) - DAY_NAMES.indexOf(b)).join(',');
}
function menuAll() {
  const items = {};
  rows('Menu').sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0)).forEach(r => {
    const it = items[r.item_id] = items[r.item_id] || { item_id: String(r.item_id), name: r.name, type: isExtraType(r.type) ? 'extra' : String(r.type).toLowerCase().indexOf('non') === 0 ? 'nonveg' : 'veg', active: false, sizes: [],
      website: String(r.website || '').toLowerCase(), days: cleanDays(r.days), photo: String(r.photo || '').trim(), unit: String(r.unit || '').trim() };
    if (!it.sizes.some(z => z.size === menuSize(r))) it.sizes.push({ size: menuSize(r), price: Number(r.price) });
    if (truthy(r.active)) it.active = true;
    if (!it.website && r.website) it.website = String(r.website).toLowerCase();
    if (!it.days && r.days) it.days = cleanDays(r.days);
    if (!it.photo && r.photo) it.photo = String(r.photo).trim();
  });
  return Object.keys(items).map(k => items[k]);
}

// The website's menu (public, read-only). Cached for 5 minutes; app changes clear the cache at once.
function menuPublic() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('menu_public');
  if (hit) return JSON.parse(hit);
  const order = z => ({ Half: 0, Full: 1 })[z] == null ? 2 : ({ Half: 0, Full: 1 })[z];
  const items = menuAll().filter(m => m.type !== 'extra' && (m.website === 'yes' || (m.website !== 'no' && m.active))).map(m => ({
    name: m.name, type: m.type, today_on: m.active, days: m.days ? m.days.split(',') : [],
    photo: /^[a-z0-9-]{1,60}$/.test(m.photo) ? m.photo : '',
    sizes: m.sizes.filter(z => z.price > 0).sort((a, b) => order(a.size) - order(b.size)),
  })).filter(m => m.sizes.length);
  const full = items.map(m => (m.sizes.find(z => z.size === 'Full') || m.sizes[m.sizes.length - 1]).price);
  const out = { items, from: full.length ? Math.min.apply(null, full) : null, to: full.length ? Math.max.apply(null, full) : null, at: new Date().toISOString() };
  cache.put('menu_public', JSON.stringify(out), 300);
  return out;
}
function menuChanged() { const c = CacheService.getScriptCache(); c.remove('menu_public'); c.remove('config_v1'); }

// Change a combo: switch on/off, prices (a new size such as Half adds a row), name, type, website fields.
function menuUpdate(req, s) {
  const id = String(req.item_id || '');
  const prices = req.prices && typeof req.prices === 'object' ? req.prices : null;
  if (prices) Object.keys(prices).forEach(z => { if (!(Number(prices[z]) > 0)) fail('Enter a price for ' + z + '.'); if (!/^[A-Za-z ]{1,12}$/.test(z)) fail('Plate size must be a short word, like Half or Full.'); });
  const name = req.name != null ? String(req.name).trim().slice(0, 60) : null;
  if (name === '') fail('Enter the combo name.');
  if (name && rows('Menu').some(r => String(r.item_id) !== id && String(r.name).toLowerCase() === name.toLowerCase())) fail('Another combo already has that name.');
  const changes = {};
  if (req.active != null) changes.active = req.active ? 'yes' : 'no';
  if (name) changes.name = name;
  if (req.type === 'veg' || req.type === 'nonveg') changes.type = req.type;
  if (req.website != null) changes.website = req.website === 'yes' ? 'yes' : req.website === 'no' ? 'no' : '';
  if (req.days != null) changes.days = cleanDays(req.days);
  if (req.photo != null) changes.photo = /^[a-z0-9-]{0,60}$/.test(String(req.photo)) ? String(req.photo) : fail('Photo name: small letters, numbers and dashes only.');
  let found = null; const seen = {};
  withLock(() => {
    const sh = sheet('Menu'); const data = sh.getDataRange().getValues(); const h = data[0];
    const c = k => h.indexOf(k);
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][c('item_id')]) !== id) continue;
      found = found || { name: data[i][c('name')], type: data[i][c('type')], active: data[i][c('active')], sort: data[i][c('sort')], website: c('website') >= 0 ? data[i][c('website')] : '', days: c('days') >= 0 ? data[i][c('days')] : '', photo: c('photo') >= 0 ? data[i][c('photo')] : '' };
      Object.keys(changes).forEach(k => { if (c(k) >= 0) sh.getRange(i + 1, c(k) + 1).setValue(changes[k]); });
      const z = isExtraType(data[i][c('type')]) ? 'Extra' : data[i][c('size')] || 'Full'; seen[z] = true;
      if (prices && prices[z] != null) sh.getRange(i + 1, c('price') + 1).setValue(Number(prices[z]));
    }
    if (!found) return;
    const base = Object.assign({}, found, changes);
    const extra = prices ? Object.keys(prices).filter(z => !seen[z]) : [];
    appendMany('Menu', extra.map(z => ({ item_id: id, name: base.name, type: base.type, size: z, price: Number(prices[z]), active: base.active, sort: base.sort, website: base.website, days: base.days, photo: base.photo })));
  });
  if (!found) fail('That combo is not in the Menu tab.');
  menuChanged();
  logAction(s.partner.name, 'menu', id + ' ' + JSON.stringify(Object.assign({}, changes, prices ? { prices } : {})));
  return { menu: menuAll() };
}

function menuAdd(req, s) {
  const name = String(req.name || '').trim().slice(0, 60);
  if (!name) fail('Enter the combo name.');
  const type = req.type === 'nonveg' ? 'nonveg' : 'veg';
  const sizes = (Array.isArray(req.sizes) ? req.sizes : []).map(z => ({ size: String(z.size || 'Full').slice(0, 12), price: Number(z.price) })).filter(z => z.price > 0);
  if (!sizes.length) fail('Enter at least one price.');
  const all = rows('Menu');
  if (all.some(r => String(r.name).toLowerCase() === name.toLowerCase())) fail('That combo already exists. Switch it on instead.');
  const id = newId('M');
  const sort = all.reduce((m, r) => Math.max(m, Number(r.sort) || 0), 0) + 1;
  const days = cleanDays(req.days), website = req.website === 'yes' ? 'yes' : req.website === 'no' ? 'no' : '';
  withLock(() => appendMany('Menu', sizes.map(z => ({ item_id: id, name, type, size: z.size, price: z.price, active: 'yes', sort, website, days, photo: '' }))));
  menuChanged();
  logAction(s.partner.name, 'menu', 'added ' + name);
  return { menu: menuAll() };
}

/* ----- reports and export ----- */

function report(req) {
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const to = ok(req.to) ? req.to : dateKey(new Date());
  const from = ok(req.from) ? req.from : to;
  if (from > to) fail('The start date is after the end date.');
  if ((new Date(to) - new Date(from)) / 864e5 > 92) fail('Choose up to 3 months at a time.');
  const sales = rows('Sales').filter(r => r.date >= from && r.date <= to && r.status !== 'void');
  const closes = rows('Closes').filter(r => r.date >= from && r.date <= to);
  const lastClose = {}; closes.forEach(c => lastClose[c.date + '|' + c.partner_id] = c);
  const days = {}, items = {}, partners = {};
  sales.forEach(r => {
    (days[r.date] = days[r.date] || []).push(r);
    const k = r.item_name + (r.size && r.size !== 'Extra' ? ' · ' + r.size : '');
    const it = items[k] = items[k] || { plates: 0, total: 0 }; it.plates += Number(r.qty) || 0; it.total += Number(r.amount) || 0;
    (partners[r.partner_name] = partners[r.partner_name] || []).push(r);
  });
  const leftoverBy = {}; Object.keys(lastClose).forEach(k => { const c = lastClose[k]; if (c.leftover !== '' && c.leftover != null) leftoverBy[c.date] = (leftoverBy[c.date] || 0) + Number(c.leftover); });
  const bank = {}; rows('BankUpi').filter(r => r.date >= from && r.date <= to).forEach(b => bank[b.date] = b);
  const perDay = Object.keys(days).concat(Object.keys(leftoverBy)).filter((d, i, a) => a.indexOf(d) === i).sort().map(d =>
    Object.assign({ date: d, leftover: leftoverBy[d] == null ? '' : leftoverBy[d], bank_upi: bank[d] ? Number(bank[d].amount) : '' }, totalsOf(days[d] || [])));
  return {
    from, to, totals: totalsOf(sales), perDay,
    byItem: Object.keys(items).map(k => Object.assign({ item: k }, items[k])).sort((a, b) => b.plates - a.plates),
    byPartner: Object.keys(partners).map(n => Object.assign({ name: n }, totalsOf(partners[n]))).sort((a, b) => b.total - a.total),
    sales: req.withSales ? sales.map(r => ({ date: r.date, time: r.created_at, partner: r.partner_name, cart: r.cart_id, item: r.item_name, size: r.size, qty: Number(r.qty), price: Number(r.price), amount: Number(r.amount), pay: r.pay, source: r.source, order_type: r.order_type || 'walkin', sale_id: r.sale_id })) : undefined,
  };
}

/* ----- Pedal Club (reward stamps) and WhatsApp bills -----
 * Rules (all in the Settings tab):
 *  - Every paid walk-in plate can earn one stamp. After club_stamps stamps (9), the next plate is free.
 *  - A pass is issued with its first stamp and is valid for club_days (30) days, counting that day.
 *    When it is used or runs out, the next stamp on the same number starts a new pass.
 *  - At most club_daily_cap (4) stamps per phone number per day, across all carts. The free meal is not
 *    a stamp and never counts toward it.
 *  - Stamps only come from a recorded sale (sale_id), tapped by the same partner today, within
 *    club_stamp_minutes. One sale is stamped once. Voiding the sale removes its stamps.
 *  - Corporate, bulk and home delivery sales, and free meals, never earn stamps.
 *  - The free meal needs the 4-digit code on the customer's own card (sent only to their WhatsApp).
 *    Five wrong codes lock that number's claims for 6 hours.
 *  - A free meal that becomes ready near the end of the pass can still be claimed for club_grace_days.
 *  - The free meal is the 10th plate: when an order's paid plates add the last missing stamps, the next
 *    plate in that same order is free (orderSave, clubCompletion). Otherwise it waits on the card.
 *  - Partners see masked numbers; founders see full numbers and can undo, block or delete.
 */
const ORDER_TYPES = ['walkin', 'corporate', 'delivery'];

function clubRules() {
  return {
    on: truthy(setting('club_on', 'yes')),
    stamps: Math.max(1, Math.round(Number(setting('club_stamps', 9))) || 9),
    days: Math.max(1, Math.round(Number(setting('club_days', 30))) || 30),
    cap: Math.max(1, Math.round(Number(setting('club_daily_cap', 4))) || 4),
    minutes: Math.max(1, Number(setting('club_stamp_minutes', 60)) || 60),
    grace: Math.max(0, Math.round(Number(setting('club_grace_days', 7))) || 0),
    newFlag: Math.max(1, Number(setting('club_new_flag', 15)) || 15),
    site: String(setting('site_url', 'https://pedalplate.in')).replace(/\/+$/, ''),
    footer: String(setting('bill_footer', 'Thank you! Pre-book on WhatsApp: +91 76991 49899')),
  };
}

function normPhone(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.length === 12 && d.indexOf('91') === 0) d = d.slice(2);
  if (d.length === 11 && d[0] === '0') d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}
function maskPhone(p) { p = String(p || ''); return p.length === 10 ? p.slice(0, 2) + '•••••' + p.slice(-3) : ''; }
function padCode(c) { return String(c == null ? '' : c).replace(/\D/g, '').padStart(4, '0').slice(-4); }
function addDaysKey(k, n) { const d = new Date(k + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5); }

function normCustomer(c) { return Object.assign(c, { customer_id: String(c.customer_id), phone: c.phone === '' ? '' : normPhone(c.phone) }); }
function normPass(p) { return Object.assign(p, { pass_id: String(p.pass_id), customer_id: String(p.customer_id), code: padCode(p.code) }); }
function normStamp(x) { return Object.assign(x, { pass_id: String(x.pass_id), customer_id: String(x.customer_id), sale_id: String(x.sale_id) }); }

function clubLoad() {
  return {
    customers: rows('Customers').map(normCustomer),
    passes: rows('Passes').map(normPass),
    stamps: rows('Stamps').filter(x => x.status !== 'void').map(normStamp),
  };
}

// Fast load for the cart (find a customer, save an order): only the customer rows asked for, and passes
// and stamps from the last (card days + grace + 3) days. An older pass can't be active or ready any more
// (stamps stop at valid_till and a free meal must be claimed by valid_till + grace), so it changes nothing
// here. Founder screens and the customer's own card page still read everything with clubLoad().
function clubLoadRecent(R, today, findCustomers) {
  const from = addDaysKey(today, -(R.days + R.grace + 3));
  return {
    customers: findCustomers().map(normCustomer),
    passes: rowsSince('Passes', 'issued_date', from).map(normPass),
    stamps: rowsSince('Stamps', 'date', from).filter(x => x.status !== 'void').map(normStamp),
  };
}
const byCid = cid => () => findRows('Customers', 'customer_id', v => String(v) === String(cid));
const byPhone = phone => () => findRows('Customers', 'phone', v => normPhone(v) === phone);
const byCard = k => () => findRows('Customers', 'card_token', v => String(v).toLowerCase() === k);

function findCustomer(D, phone) { return D.customers.find(c => !c.deleted_at && c.phone && c.phone === phone) || null; }

// What a pass looks like today. state: active (collecting), ready (free meal waiting), redeemed, expired.
function passView(p, D, R, today) {
  const st = D.stamps.filter(x => x.pass_id === p.pass_id).sort((a, b) => String(a.created_at) < String(b.created_at) ? -1 : 1);
  const n = st.length;
  let state, claimTill = '';
  if (p.status === 'redeemed') state = 'redeemed';
  else if (n >= R.stamps) {
    const readyOn = st[R.stamps - 1].date;
    claimTill = p.valid_till > addDaysKey(readyOn, R.grace) ? p.valid_till : addDaysKey(readyOn, R.grace);
    state = today <= claimTill ? 'ready' : 'expired';
  } else state = today > p.valid_till ? 'expired' : 'active';
  // F/H per stamp (blank size = an older stamp, counted as Full). Any Half among the counted stamps makes
  // the free meal a Half; the customer can pay the difference at the cart for a Full.
  const sizes = st.slice(0, R.stamps).map(x => String(x.size) === 'Half' ? 'H' : 'F');
  return { pass_id: p.pass_id, customer_id: p.customer_id, code: p.code, issued: p.issued_date, valid_till: p.valid_till, claim_till: claimTill,
    stamps: Math.min(n, R.stamps), need: R.stamps, state, redeemed_at: p.redeemed_at || '', stampList: st, sizes, free_size: sizes.indexOf('H') >= 0 ? 'Half' : 'Full' };
}

// Card summary for a customer: the pass being filled, free meals waiting, and how many stamps are left today.
function customerCard(c, D, R, today) {
  const views = D.passes.filter(p => p.customer_id === c.customer_id).map(p => passView(p, D, R, today));
  const active = views.find(v => v.state === 'active') || null;
  const ready = views.filter(v => v.state === 'ready');
  const usedToday = D.stamps.filter(x => x.customer_id === c.customer_id && x.date === today).length;
  return { views, active, ready, usedToday, capLeft: Math.max(0, R.cap - usedToday) };
}

function partnerSafe(c, card, R) {
  return { cid: c.customer_id, name: c.name || '', masked: maskPhone(c.phone), blocked: truthy(c.blocked),
    stamps: card.active ? card.active.stamps : 0, need: R.stamps, valid_till: card.active ? card.active.valid_till : '', sizes: card.active ? card.active.sizes : [],
    ready: card.ready.map(v => ({ pass_id: v.pass_id, claim_till: v.claim_till, free_size: v.free_size, sizes: v.sizes })), capLeft: card.capLeft };
}

// The QR on a customer's card is their card link (pedalplate.in/club#<key>). Scanning it finds them.
function cardKey(v) { const m = String(v || '').match(/([a-f0-9]{32,48})\s*$/i); return m ? m[1].toLowerCase() : ''; }

function clubFind(req, s) {
  const R = clubRules(), today = dateKey(new Date());
  if (req.card != null) {
    const k = cardKey(req.card), D = clubLoadRecent(R, today, k ? byCard(k) : () => []);
    const c = k ? D.customers.find(x => !x.deleted_at && x.card_token === k) : null;
    if (!c) fail('This is not a Pedal Club card, or it was replaced. Type the number instead.');
    return { matches: [Object.assign(partnerSafe(c, customerCard(c, D, R, today), R), { scanned: true })], isNew: false, club_on: R.on };
  }
  const q = String(req.q || '').replace(/\D/g, '');
  if (q.length === 4) {
    const D = clubLoadRecent(R, today, () => findRows('Customers', 'phone', v => normPhone(v).slice(-4) === q, 40));
    const list = D.customers.filter(c => !c.deleted_at && c.phone && c.phone.slice(-4) === q).slice(0, 5);
    return { matches: list.map(c => partnerSafe(c, customerCard(c, D, R, today), R)), isNew: false, club_on: R.on };
  }
  const phone = normPhone(q);
  if (!phone) fail('Type the 10-digit number, or the last 4 digits for a regular.');
  const D = clubLoadRecent(R, today, byPhone(phone));
  const c = findCustomer(D, phone);
  if (!c) return { matches: [], isNew: true, masked: maskPhone(phone), club_on: R.on };
  return { matches: [partnerSafe(c, customerCard(c, D, R, today), R)], isNew: false, club_on: R.on };
}

// Add stamps to a customer's card, starting a new card whenever the current one is full or missing.
// saleIds: sale ids, or {sale_id, size} for plates (size Full or Half; a plain id is a Full stamp).
function addStamps(c, D, R, today, saleIds, partnerId, partnerName, cartId) {
  const card0 = customerCard(c, D, R, today);
  let active = card0.active, given = 0, newPass = false;
  const newStamps = [];
  saleIds.forEach((sid, i) => {
    if (!active || active.stamps >= R.stamps) {
      const p = { pass_id: newId('PS'), customer_id: c.customer_id, code: newCode(), issued_date: today, issued_at: new Date().toISOString(),
        valid_till: addDaysKey(today, R.days - 1), status: 'open', redeemed_at: '', redeem_sale_id: '', redeemed_by: '', issued_by: partnerName, flag_ok: '' };
      append('Passes', p); D.passes.push(p); newPass = true;
      active = { pass_id: p.pass_id, stamps: 0 };
    }
    const u = typeof sid === 'object' && sid ? sid : { sale_id: sid, size: 'Full' };
    const st = { stamp_id: newId('ST'), pass_id: active.pass_id, customer_id: c.customer_id, sale_id: String(u.sale_id), date: today, created_at: new Date(Date.now() + i).toISOString(),
      partner_id: String(partnerId), partner_name: partnerName, cart_id: cartId || '', status: 'ok', void_by: '', void_at: '', size: u.size === 'Half' ? 'Half' : 'Full' };
    newStamps.push(st); D.stamps.push(st); active.stamps++; given++;
  });
  appendMany('Stamps', newStamps);
  return { given, newPass };
}

// Founder fallback: add stamps by hand (no signal at the cart, a partner forgot, a customer's complaint).
// Needs a reason, ignores the daily limit, and is logged. The stamp shows "by hand" in the history.
function clubManual(req, s) {
  const R = clubRules(), today = dateKey(new Date());
  const n = Math.round(Number(req.stamps));
  const reason = String(req.reason || '').trim().slice(0, 120);
  if (!(n >= 1 && n <= R.stamps)) fail('Add between 1 and ' + R.stamps + ' stamps.');
  if (reason.length < 3) fail('Write why you are adding these stamps.');
  let out = null, phoneMasked = '';
  withLock(() => {
    const D = clubLoad();
    let c = null;
    if (req.cid) c = D.customers.find(x => x.customer_id === String(req.cid) && !x.deleted_at);
    else {
      const phone = normPhone(req.phone);
      if (!phone) fail('Type a valid 10-digit mobile number.');
      c = findCustomer(D, phone);
      if (!c) {
        if (req.consent !== true) fail('Tick the box once the customer has agreed to us saving their number.');
        c = { customer_id: newId('CU'), phone, name: String(req.name || '').trim().slice(0, 40), card_token: Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8),
          consent_at: new Date().toISOString(), consent_by: s.partner.name, created_at: new Date().toISOString(), blocked: '', blocked_by: '', deleted_at: '', flag_ok: '', verified: 'yes' };
        append('Customers', c); D.customers.push(c);
      }
    }
    if (!c) fail('Customer not found.');
    if (truthy(c.blocked)) fail('This number is on hold. Lift the hold first.');
    confirmCard(c);   // the founder sends the card link to their WhatsApp
    const ids = []; for (let i = 0; i < n; i++) ids.push('manual');
    const r = addStamps(c, D, R, today, ids, s.partner.partner_id, s.partner.name + ' (by hand)', '');
    const card = customerCard(c, D, R, today);
    phoneMasked = maskPhone(c.phone);
    out = { given: r.given, newPass: r.newPass, stamps: card.active ? card.active.stamps : 0, need: R.stamps, ready: card.ready.length,
      link: R.site + '/club#' + c.card_token, wa_phone: '91' + c.phone, name: c.name || '', cid: c.customer_id };
  });
  logAction(s.partner.name, 'club: stamps by hand', phoneMasked + ' +' + n + ' · ' + reason);
  return out;
}

// Join online (public form at pedalplate.in/club). This only saves the name, number and consent:
// the card link still goes to that WhatsApp number with the first bill at the cart, which proves
// the number is theirs. The reply is the same whether or not the number was already in, so the form
// can't be used to check who is a member.
function clubJoin(req) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get('club_joins') || 0);
  if (n >= 60) fail('Lots of people are joining right now. Please try again in a few minutes.');
  if (String(req.website || '') !== '') return { joined: true };   // hidden field: filled only by bots
  const phone = normPhone(req.phone);
  if (!phone) fail('Type your 10-digit WhatsApp number.');
  if (req.consent !== true) fail('Tick the box so we can save your number.');
  const name = String(req.name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) fail('Type your name.');
  cache.put('club_joins', String(n + 1), 3600);
  let added = false, out = null;
  withLock(() => {
    const D = clubLoad();
    const c = findCustomer(D, phone);
    if (c && isConfirmed(c)) { out = { joined: true, member: true }; return; }   // their card is in their WhatsApp bill
    if (c) {   // joined online before but never came to the cart: a fresh welcome card (the old online link stops working)
      const token = newToken();
      updateWhere('Customers', r => String(r.customer_id) === c.customer_id, c.name ? { card_token: token } : { card_token: token, name });
      out = { joined: true, link: clubRules().site + '/club#' + token }; return;
    }
    const token = newToken();
    append('Customers', { customer_id: newId('CU'), phone, name, card_token: token,
      consent_at: new Date().toISOString(), consent_by: 'website', created_at: new Date().toISOString(), blocked: '', blocked_by: '', deleted_at: '', flag_ok: '', verified: '' });
    added = true; out = { joined: true, link: clubRules().site + '/club#' + token };
  });
  if (added) logAction('Website', 'club: joined online', maskPhone(phone));
  return out;
}

// A number joined online is not proven to be the customer's. Its welcome card can be scanned at the
// cart, but the first WhatsApp bill (sent to that number) replaces the card link, and only that link
// is used from then on. So someone who joins with another person's number never sees their stamps.
function newToken() { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8); }
function isConfirmed(c) { return c.consent_by !== 'website' || truthy(c.verified); }
function confirmCard(c) {
  if (isConfirmed(c)) return;
  c.card_token = newToken(); c.verified = 'yes';
  updateCustomer(c, { card_token: c.card_token, verified: 'yes' });
}
// A customer read by findRows/clubLoadRecent knows its sheet row: write just those cells.
function updateCustomer(c, changes) {
  if (c._row) setCells('Customers', c._row, changes);
  else updateWhere('Customers', r => String(r.customer_id) === c.customer_id, changes);
}

// When the daily stamp limit cuts an order short, Full plates get their stamps first.
function fullFirst(units) { const f = units.filter(u => u.size !== 'Half'), h = units.filter(u => u.size === 'Half'); units.length = 0; f.concat(h).forEach(u => units.push(u)); return units; }

// The free 10th meal inside the order that completes the card. f, h: Full (biggest size) and Half plates
// in the order; need: stamps still missing; sizes: F/H of the stamps already on the card. Paid plates fill
// the card first (Full first), then one plate is free. Returns {use, entitle, need} or null: use is the size
// given free, entitle is Full, or Half when a Half stamp is on the full card. A Full plate can be the free
// one on a Half card only with the top-up (upgrade); otherwise a Half plate is chosen when there is one.
// The same function is in sales.html (demo and the rider's screen): keep them alike.
function clubPlan(sizes, need, f, h, upgrade) {
  let fallback = null;
  for (const cand of ['Full', 'Half']) {
    if (cand === 'Full' ? f < 1 : h < 1) continue;
    const pf = f - (cand === 'Full' ? 1 : 0), ph = h - (cand === 'Half' ? 1 : 0);
    if (pf + ph < need) continue;
    const entitle = sizes.indexOf('H') >= 0 || need > pf ? 'Half' : 'Full';
    if (cand === 'Half' || entitle === 'Full' || upgrade) return { use: cand, entitle, need };
    fallback = { use: 'Full', entitle: 'Half', need };
  }
  return fallback;
}

// Can this order complete the customer's card and give its free meal at once? Needs a card being filled
// (no free meal already waiting), stamps on, an order from today or the last 2 days, and room for the
// missing stamps under the daily limit (the free plate itself is not a stamp and doesn't count).
function clubCompletion(c, D, R, day, today, lines, half, upgrade, stampOn) {
  if (!R.on || !stampOn || truthy(c.blocked) || daysBetween(day, today) > 2) return null;
  const card = customerCard(c, D, R, today), act = card.active;
  if (card.ready.length || !act) return null;
  const need = R.stamps - act.stamps;
  const used = D.stamps.filter(x => x.customer_id === c.customer_id && x.date === day).length;
  if (need < 1 || need > R.cap - used) return null;
  let f = 0, h = 0;
  lines.forEach(l => { if (half && l.size === 'Half') h += l.qty; else f += l.qty; });
  const P = clubPlan(act.sizes, need, f, h, upgrade);
  return P ? Object.assign(P, { pass_id: act.pass_id, code: act.code }) : null;
}

function newCode() { let c; do { c = String(Math.floor(Math.random() * 10000)).padStart(4, '0'); } while (/^(\d)\1+$/.test(c)); return c; }

// Send a bill for some of this partner's sales, and add Pedal Club stamps if the customer is in.
function clubBill(req, s) {
  const R = clubRules(), today = dateKey(new Date());
  const ids = (Array.isArray(req.sale_ids) ? req.sale_ids : []).map(String).filter(Boolean).slice(0, 50);
  if (!ids.length) fail('Choose the plates for this bill.');
  const wantStamps = req.stamp !== false;
  let out = null, logNew = null;
  withLock(() => {
    const D = clubLoadRecent(R, today, req.cid ? byCid(req.cid) : normPhone(req.phone) ? byPhone(normPhone(req.phone)) : () => []);
    // customer
    let c = null, isNew = false;
    if (req.cid) { c = D.customers.find(x => x.customer_id === String(req.cid) && !x.deleted_at); if (!c) fail('Customer not found. Type the number again.'); }
    else {
      const phone = normPhone(req.phone);
      if (!phone) fail('Type a valid 10-digit mobile number.');
      c = findCustomer(D, phone);
      if (!c) {
        if (req.consent !== true) fail('Ask the customer if we can save their number, then tick the box.');
        c = { customer_id: newId('CU'), phone, name: String(req.name || '').trim().slice(0, 40), card_token: Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8),
          consent_at: new Date().toISOString(), consent_by: s.partner.name, created_at: new Date().toISOString(), blocked: '', blocked_by: '', deleted_at: '', flag_ok: '', verified: 'yes' };
        append('Customers', c); D.customers.push(c); isNew = true; logNew = c;
      } else if (!c.name && req.name) {
        c.name = String(req.name).trim().slice(0, 40);
        updateCustomer(c, { name: c.name });
      }
    }
    // sales
    const all = rowsTail('Sales', 6000); const byId = {}; all.forEach(r => byId[String(r.sale_id)] = r);
    const missing = ids.filter(id => !byId[id]);
    if (missing.length) fail(missing.length + (missing.length > 1 ? ' plates have' : ' plate has') + " not reached the Sheet yet. Wait for signal and try again.");
    const sales = ids.map(id => byId[id]).filter(r => r.status !== 'void' && String(r.partner_id) === String(s.partner.partner_id));
    if (!sales.length) fail('These plates are not yours or were cancelled.');
    const stamped = new Set(D.stamps.map(x => x.sale_id));
    const skip = { excluded: 0, old: 0, already: 0, free: 0, cap: 0, off: 0, blocked: 0 };
    const units = [];
    sales.forEach(r => {
      const q = Math.max(1, Number(r.qty) || 1), ot = r.order_type || 'walkin';
      const age = (Date.now() - new Date(r.created_at).getTime()) / 60000;
      if (r.pay === 'Free') skip.free += q;
      else if (ot !== 'walkin') skip.excluded += q;
      else if (stamped.has(String(r.sale_id))) skip.already += q;
      else if (r.date !== today || age > R.minutes) skip.old += q;
      else if (!isPlate(r)) { /* extras and top-ups: no stamps */ }
      else for (let i = 0; i < q; i++) units.push({ sale_id: String(r.sale_id), size: r.size === 'Half' ? 'Half' : 'Full' });
    });
    fullFirst(units);
    let given = 0, newPass = false;
    const card0 = customerCard(c, D, R, today);
    if (units.length && !wantStamps) { /* bill only */ }
    else if (units.length && !R.on) skip.off += units.length;
    else if (units.length && truthy(c.blocked)) skip.blocked += units.length;
    else if (units.length) {
      const allowed = Math.min(units.length, card0.capLeft);
      skip.cap += units.length - allowed;
      const r = addStamps(c, D, R, today, units.slice(0, allowed), s.partner.partner_id, s.partner.name, s.cart_id);
      given = r.given; newPass = r.newPass;
    }
    // bill
    const billNo = nextBillNo(today);
    const lines = {}; const pay = { Cash: 0, UPI: 0 }; let total = 0, freeLines = 0;
    sales.forEach(r => {
      const k = r.item_name + '|' + r.size + '|' + (r.pay === 'Free' ? 'free' : Number(r.price));
      const l = lines[k] = lines[k] || { name: r.item_name, size: r.size, qty: 0, price: r.pay === 'Free' ? 0 : Number(r.price), amount: 0, free: r.pay === 'Free' };
      const a = r.pay === 'Free' ? 0 : Number(r.amount) || 0;
      l.qty += Number(r.qty) || 1; l.amount += a; total += a; if (r.pay === 'Free') freeLines++;
      if (r.pay === 'UPI') pay.UPI += a; else if (r.pay === 'Cash') pay.Cash += a;
    });
    confirmCard(c);   // the bill goes to this WhatsApp number, so its link becomes the real card
    const card = customerCard(c, D, R, today);
    append('Bills', { bill_no: billNo, created_at: new Date().toISOString(), date: today, partner_id: String(s.partner.partner_id), partner_name: s.partner.name,
      cart_id: s.cart_id, customer_id: c.customer_id, sale_ids: sales.map(r => r.sale_id).join(','), amount: total, stamps: given, pass_id: card.active ? card.active.pass_id : '' });
    out = {
      bill: { no: billNo, at: new Date().toISOString(), cart_id: s.cart_id, lines: Object.keys(lines).map(k => lines[k]), total, pay },
      club: { on: R.on, given, newPass, skip, need: R.stamps, stamps: card.active ? card.active.stamps : 0, valid_till: card.active ? card.active.valid_till : '',
        ready: card.ready.map(v => ({ claim_till: v.claim_till })), blocked: truthy(c.blocked), link: R.site + '/club#' + c.card_token },
      customer: { cid: c.customer_id, name: c.name || '', masked: maskPhone(c.phone), isNew },
      wa_phone: '91' + c.phone, footer: R.footer,
    };
  });
  if (logNew) logAction(s.partner.name, 'club: new customer', maskPhone(logNew.phone));
  return out;
}

function clubRedeem(req, s) {
  const today = dateKey(new Date()), R = clubRules();
  const cache = CacheService.getScriptCache();
  let out = null, lockout = null;
  withLock(() => {
    const D = clubLoad();
    const c = D.customers.find(x => x.customer_id === String(req.cid || '') && !x.deleted_at);
    if (!c) fail('Customer not found. Type the number again.');
    if (truthy(c.blocked)) fail('Pedal Club is on hold for this number. Ask a founder.');
    const key = 'club_code_' + c.customer_id;
    const wrong = Number(cache.get(key) || 0);
    if (wrong >= 5) fail('Too many wrong codes for this number. Try again later or ask a founder.');
    const ready = D.passes.filter(p => p.customer_id === c.customer_id).map(p => passView(p, D, R, today)).filter(v => v.state === 'ready');
    if (!ready.length) fail('No free meal is ready on this number.');
    const code = padCode(req.code);
    const override = req.override === true && s.partner.role === 'founder';
    const scanned = !override && req.card != null && cardKey(req.card) !== '' && cardKey(req.card) === c.card_token;   // scanning their card counts as the code
    if (req.card != null && !scanned && !override) fail('That card belongs to someone else. Scan the right card or type the code.');
    if (req.override === true && !override) fail('Only founders can give a free meal without the code.');
    if (override && String(req.reason || '').trim().length < 3) fail('Write why the code is not available.');
    const pv = override || scanned ? ready[0] : ready.find(v => v.code === code && String(req.code || '').replace(/\D/g, '').length === 4);
    if (!pv) {
      cache.put(key, String(wrong + 1), 21600);
      if (wrong + 1 >= 5) lockout = maskPhone(c.phone);
      fail("That code doesn't match. Ask the customer to open their Pedal Club card and read the 4-digit code.");
    }
    const item = configFor(s.cart_id).menu.find(m => String(m.item_id) === String(req.item_id || ''));
    if (!item) fail("Choose one of today's combos.");
    const size = item.sizes.slice().sort((a, b) => b.price - a.price)[0];
    const sale = { sale_id: newId('CLUB'), created_at: new Date().toISOString(), date: today, partner_id: s.partner.partner_id, partner_name: s.partner.name,
      cart_id: s.cart_id, item_id: item.item_id, item_name: item.name, size: size.size, price: 0, qty: 1, amount: 0, pay: 'Free', source: 'club',
      status: 'ok', void_by: '', void_at: '', order_type: 'walkin', ref: 'club:' + pv.pass_id };
    append('Sales', sale);
    updateWhere('Passes', r => String(r.pass_id) === pv.pass_id, { status: 'redeemed', redeemed_at: sale.created_at, redeem_sale_id: sale.sale_id, redeemed_by: s.partner.name });
    cache.remove(key);
    out = { sale: { sale_id: sale.sale_id, item_name: item.name, size: size.size, value: size.price }, customer: { name: c.name || '', masked: maskPhone(c.phone) } };
  }, () => { if (lockout) logAction(s.partner.name, 'club: code lockout', lockout); });
  logAction(s.partner.name, req.override === true ? 'club: free meal without code' : 'club: free meal', out.customer.masked + ' · ' + out.sale.item_name + (req.override === true ? ' · ' + String(req.reason || '').trim().slice(0, 120) : ''));
  return out;
}

// Called inside the lock when a sale is voided.
function clubAfterVoid(saleId, ref, by) {
  const now = new Date().toISOString();
  const sh = SpreadsheetApp.getActive().getSheetByName('Stamps');
  if (sh && sh.getLastRow() > 1) {
    const data = sh.getDataRange().getValues(), h = data[0], c = k => h.indexOf(k);
    for (let i = 1; i < data.length; i++) if (String(data[i][c('sale_id')]) === saleId && data[i][c('status')] !== 'void')
      sh.getRange(i + 1, c('status') + 1, 1, 3).setValues([['void', by, now]]);
  }
  if (ref.indexOf('club:') === 0) updateWhere('Passes', r => String(r.pass_id) === ref.slice(5), { status: 'open', redeemed_at: '', redeem_sale_id: '', redeemed_by: '' });
}

// The customer's own card (public: the long token in their link is the key).
function clubCard(req) {
  const t = String(req.t || '');
  const cache = CacheService.getScriptCache();
  const bad = Number(cache.get('club_bad_tokens') || 0);
  if (bad > 300) fail('Too many requests. Try again in a few minutes.');
  if (!/^[a-f0-9]{32,48}$/i.test(t)) { cache.put('club_bad_tokens', String(bad + 1), 900); fail('This card link is not complete. Open the link from your WhatsApp bill.'); }
  if (!rows('Customers').some(x => x.card_token === t && !x.deleted_at)) { cache.put('club_bad_tokens', String(bad + 1), 900); fail('This card link has changed or was removed. Open the latest link from your WhatsApp bill, or join again.'); }
  const R = clubRules(), today = dateKey(new Date()), D = clubLoad();
  const c = D.customers.find(x => x.card_token === t && !x.deleted_at);
  if (!c) { cache.put('club_bad_tokens', String(bad + 1), 900); fail('This card link has changed or was removed. Open the latest link from your WhatsApp bill, or join again.'); }
  const card = customerCard(c, D, R, today);
  const recent = card.views.filter(v => v.state === 'active' || v.state === 'ready' || daysBetween(v.valid_till, today) <= 30).sort((a, b) => a.issued < b.issued ? 1 : -1);
  return {
    name: String(c.name || '').split(' ')[0], masked: maskPhone(c.phone), blocked: truthy(c.blocked), today, confirmed: isConfirmed(c),
    rules: { stamps: R.stamps, days: R.days, cap: R.cap, grace: R.grace, on: R.on },
    passes: recent.map(v => ({ code: v.state === 'active' || v.state === 'ready' ? v.code : '', issued: v.issued, valid_till: v.valid_till, claim_till: v.claim_till,
      stamps: v.stamps, need: v.need, state: v.state, redeemed_at: v.redeemed_at, dates: v.stampList.map(x => x.date), sizes: v.sizes, free_size: v.free_size })),
  };
}

/* founder screens */
function clubOverview(req) {
  const R = clubRules(), today = dateKey(new Date()), D = clubLoad();
  const live = D.customers.filter(c => !c.deleted_at);
  const views = D.passes.map(p => passView(p, D, R, today));
  const weekAgo = addDaysKey(today, -6), monthStart = today.slice(0, 8) + '01';
  const freeSales = rows('Sales').filter(r => r.pay === 'Free' && r.status !== 'void');
  const menuIdx = getMenuIndex();
  const idxBy = {}; const valueOf = r => { const ix = idxBy[r.cart_id] = idxBy[r.cart_id] || getMenuIndex(r.cart_id); const m = ix[r.item_id + '|' + r.size]; return m ? Number(m.price) || 0 : 0; };
  const freeMonth = freeSales.filter(r => r.date >= monthStart);
  const stampsWeek = D.stamps.filter(x => x.date >= weekAgo);
  // flags
  const flags = [];
  const partnerPhones = {}; rows('Partners').forEach(p => { const ph = normPhone(p.phone); if (ph) partnerPhones[ph] = p.name; });
  live.forEach(c => { if (partnerPhones[c.phone] && !truthy(c.flag_ok) && D.stamps.some(x => x.customer_id === c.customer_id))
    flags.push({ kind: 'customer', id: c.customer_id, cid: c.customer_id, title: 'Number belongs to partner ' + partnerPhones[c.phone], who: maskPhone(c.phone) }); });
  views.forEach(v => {
    const p = D.passes.find(x => x.pass_id === v.pass_id);
    if (truthy(p.flag_ok)) return;
    const c = D.customers.find(x => x.customer_id === v.customer_id) || {};
    if (v.stamps >= R.stamps) {
      const days = daysBetween(v.stampList[0].date, v.stampList[R.stamps - 1].date) + 1;
      const byPartner = {}; v.stampList.forEach(x => byPartner[x.partner_name] = (byPartner[x.partner_name] || 0) + 1);
      const top = Object.keys(byPartner).sort((a, b) => byPartner[b] - byPartner[a])[0];
      if (days <= Math.ceil(R.stamps / R.cap) + 1) flags.push({ kind: 'pass', id: v.pass_id, cid: v.customer_id, title: 'Filled ' + R.stamps + ' stamps in ' + days + ' days (' + byPartner[top] + ' from ' + top + ')', who: (c.name || '') + ' ' + maskPhone(c.phone) });
    }
    if (v.state === 'redeemed' && v.stamps < R.stamps) flags.push({ kind: 'pass', id: v.pass_id, cid: v.customer_id, title: 'Free meal given, then a stamped sale was cancelled (' + v.stamps + '/' + R.stamps + ')', who: (c.name || '') + ' ' + maskPhone(c.phone) });
  });
  const burst = {}; live.forEach(c => { if (c.created_at && String(c.created_at).slice(0, 10) >= weekAgo) { const k = dateKey(new Date(c.created_at)) + '|' + c.consent_by; burst[k] = (burst[k] || 0) + 1; } });
  Object.keys(burst).forEach(k => { if (burst[k] >= R.newFlag) { const [d, who] = k.split('|'); flags.push({ kind: 'info', id: k, title: who + ' added ' + burst[k] + ' new customers on ' + d, who: '' }); } });
  rowsTail('Log', 300).filter(l => (l.action === 'club: stamps by hand' || l.action === 'club: free meal without code') && String(l.at).slice(0, 10) >= weekAgo)
    .forEach(l => flags.push({ kind: 'info', id: l.at, title: (l.action === 'club: stamps by hand' ? 'Stamps added by hand by ' : 'Free meal without code by ') + l.by + ': ' + l.details, who: '' }));
  rowsTail('Log', 300).filter(l => l.action === 'club: code lockout' && String(l.at).slice(0, 10) >= weekAgo)
    .forEach(l => flags.push({ kind: 'info', id: l.at, title: 'Five wrong free-meal codes for ' + l.details + ' (tried by ' + l.by + ')', who: '' }));
  return {
    rules: R, today,
    kpis: { members: live.length, newWeek: live.filter(c => String(c.created_at).slice(0, 10) >= weekAgo).length,
      activeCards: views.filter(v => v.state === 'active').length, readyNow: views.filter(v => v.state === 'ready').length,
      stampsWeek: stampsWeek.length, freeMonth: freeMonth.length, freeMonthValue: freeMonth.reduce((n, r) => n + valueOf(r), 0),
      billsWeek: rows('Bills').filter(b => b.date >= weekAgo).length },
    flags,
  };
}

function clubCustomer(req) {
  const R = clubRules(), today = dateKey(new Date()), D = clubLoad();
  const raw = String(req.q || '').trim(), q = raw.replace(/\D/g, '');
  let list;
  if (req.cid) list = D.customers.filter(c => c.customer_id === String(req.cid));
  else if (q.length >= 4) list = D.customers.filter(c => !c.deleted_at && c.phone.indexOf(q.length === 10 ? normPhone(q) || q : q) >= 0);
  else if (raw.length >= 2) list = D.customers.filter(c => !c.deleted_at && String(c.name).toLowerCase().indexOf(raw.toLowerCase()) >= 0);
  else fail('Type at least 4 digits of the number, or 2 letters of the name.');
  const bills = rows('Bills');
  return { customers: list.slice(0, 10).map(c => {
    const card = customerCard(c, D, R, today);
    return { cid: c.customer_id, name: c.name || '', phone: c.phone, created_at: c.created_at, consent_by: c.consent_by, blocked: truthy(c.blocked), deleted: !!c.deleted_at,
      link: c.card_token ? R.site + '/club#' + c.card_token : '', bills: bills.filter(b => String(b.customer_id) === c.customer_id).length,
      passes: card.views.sort((a, b) => a.issued < b.issued ? 1 : -1).map(v => ({ pass_id: v.pass_id, code: v.code, issued: v.issued, valid_till: v.valid_till, claim_till: v.claim_till,
        stamps: v.stamps, need: v.need, state: v.state, redeemed_at: v.redeemed_at,
        free_size: v.free_size, stampList: v.stampList.map(x => ({ stamp_id: x.stamp_id, date: x.date, partner: x.partner_name, cart: x.cart_id, sale_id: x.sale_id, size: String(x.size) === 'Half' ? 'Half' : 'Full' })) })) };
  }) };
}

function clubVoidStamp(req, s) {
  let found = null;
  withLock(() => { found = updateWhere('Stamps', r => String(r.stamp_id) === String(req.stamp_id || '') && r.status !== 'void', { status: 'void', void_by: s.partner.name, void_at: new Date().toISOString() }); });
  if (!found) fail('Stamp not found or already removed.');
  logAction(s.partner.name, 'club: removed stamp', found.stamp_id + ' (sale ' + found.sale_id + ', by ' + found.partner_name + ')');
  return {};
}

function clubBlock(req, s) {
  let c = null; const on = req.blocked === true;
  withLock(() => { c = updateWhere('Customers', r => String(r.customer_id) === String(req.cid || ''), { blocked: on ? 'yes' : '', blocked_by: on ? s.partner.name : '' }); });
  if (!c) fail('Customer not found.');
  logAction(s.partner.name, on ? 'club: hold' : 'club: hold lifted', maskPhone(normPhone(c.phone)));
  return {};
}

// Delete a customer's personal data (they asked us to). Stamps and bills stay, without the number.
function clubForget(req, s) {
  let c = null;
  withLock(() => { c = updateWhere('Customers', r => String(r.customer_id) === String(req.cid || '') && !r.deleted_at, { phone: '', name: '', card_token: '', deleted_at: new Date().toISOString() }); });
  if (!c) fail('Customer not found or already deleted.');
  logAction(s.partner.name, 'club: deleted customer data', String(c.customer_id));
  return {};
}

function clubUndoRedeem(req, s) {
  let p = null;
  withLock(() => {
    p = rows('Passes').find(r => String(r.pass_id) === String(req.pass_id || '') && r.status === 'redeemed');
    if (!p) fail('That free meal was not found.');
    updateWhere('Sales', r => String(r.sale_id) === String(p.redeem_sale_id), { status: 'void', void_by: s.partner.name, void_at: new Date().toISOString() });
    updateWhere('Passes', r => String(r.pass_id) === String(p.pass_id), { status: 'open', redeemed_at: '', redeem_sale_id: '', redeemed_by: '' });
  });
  logAction(s.partner.name, 'club: free meal cancelled', String(p.pass_id));
  return {};
}

function clubFlagOk(req, s) {
  const tab = req.kind === 'customer' ? 'Customers' : 'Passes', key = req.kind === 'customer' ? 'customer_id' : 'pass_id';
  let r = null;
  withLock(() => { r = updateWhere(tab, x => String(x[key]) === String(req.id || ''), { flag_ok: 'yes' }); });
  if (!r) fail('Not found.');
  logAction(s.partner.name, 'club: flag checked', String(req.id));
  return {};
}

/* ----- One order, saved whole -----
   The rider's phone sends each order as one package: plates, Cash/UPI, the customer (scanned card,
   known customer or typed number), a free meal, and whether to add stamps. The server saves it all in
   one step: plates, free meal, stamps and the bill. Sending the same order again (weak signal) returns
   the same answer and adds nothing. Orders made without signal arrive later: stamps follow the time of
   the order (daily limit counted for that day); orders more than 2 days old get no stamps.
   A sale is never lost because of a customer problem: an unknown card or missing consent only means
   no stamps and no bill. A free meal that can't be given stops the whole order (the phone only sends
   free meals with signal, so the rider sees it at once). */
function orderSave(req, s) {
  const o = req.order || {};
  const oid = String(o.order_id || '').replace(/[^\w-]/g, '').slice(0, 60);
  if (!oid) fail('Missing order id.');
  const R = clubRules(), today = dateKey(new Date());
  const t0 = o.created_at ? new Date(o.created_at) : new Date();
  const at = isNaN(t0) ? new Date() : new Date(Math.min(Date.now(), t0.getTime()));
  const day = dateKey(at);
  const pay = o.pay === 'UPI' ? 'UPI' : o.pay === 'Cash' ? 'Cash' : '';
  if (!pay) fail('Choose Cash or UPI.');
  const lines = (Array.isArray(o.lines) ? o.lines : []).map(l => ({ size: String(l.size || '').slice(0, 12), qty: Math.max(0, Math.min(500, Math.round(Number(l.qty) || 0))) })).filter(l => l.qty > 0);
  // Extras (optional, newer phones): [{item_id, qty}]. Sold alone or with plates; no stamps.
  const extrasIn = (Array.isArray(o.extras) ? o.extras : []).map(x => ({ item_id: String(x.item_id || '').slice(0, 40), qty: Math.max(0, Math.min(500, Math.round(Number(x.qty) || 0))) })).filter(x => x.qty > 0);
  if (!lines.length && !extrasIn.length) fail('Add at least one plate.');
  const menu = getMenuIndex(s.cart_id);
  lines.forEach(l => { if (!menu[o.item_id + '|' + l.size] || isExtraType(menu[o.item_id + '|' + l.size].type)) fail('That combo or plate size is not on the menu.'); });
  extrasIn.forEach(x => { if (!menu[x.item_id + '|Extra']) fail('That extra is not on the menu.'); });
  const cache = CacheService.getScriptCache();
  let extra = { skip: { excluded: 0, old: 0, already: 0, free: 0, cap: 0, off: 0, blocked: 0 }, newPass: false, isNew: false, note: '' };
  let lockout = null, logNew = null, freeLog = null, mem = null;
  withLock(() => {
    if (orderSeen(oid)) { extra = null; return; }   // already saved
    // customer: only their rows, and recent passes and stamps (nothing at all for an order without one)
    const k = o.cust && o.cust.card != null ? cardKey(o.cust.card) : '';
    const cphone = o.cust && o.cust.card == null && !o.cust.cid && o.cust.phone != null ? normPhone(o.cust.phone) : '';
    const D = !o.cust ? { customers: [], passes: [], stamps: [] }
      : clubLoadRecent(R, today, k ? byCard(k) : o.cust.card != null ? () => [] : o.cust.cid ? byCid(o.cust.cid) : cphone ? byPhone(cphone) : () => []);
    let c = null, billOnly = '';
    if (o.cust && o.cust.card != null) {
      c = k ? D.customers.find(x => !x.deleted_at && x.card_token === k) || null : null;
      if (!c) extra.note = 'card_unknown';
    } else if (o.cust && o.cust.cid) {
      c = D.customers.find(x => x.customer_id === String(o.cust.cid) && !x.deleted_at) || null;
      if (!c) extra.note = 'customer_unknown';
    } else if (o.cust && o.cust.phone != null) {
      const phone = normPhone(o.cust.phone);
      c = phone ? findCustomer(D, phone) : null;
      if (!c && phone && o.cust.consent === true) {
        c = { customer_id: newId('CU'), phone, name: String(o.cust.name || '').trim().slice(0, 40), card_token: newToken(), consent_at: at.toISOString(), consent_by: s.partner.name,
          created_at: new Date().toISOString(), blocked: '', blocked_by: '', deleted_at: '', flag_ok: '', verified: 'yes' };
        append('Customers', c); D.customers.push(c); extra.isNew = true; logNew = c;
      } else if (!c && phone && o.cust.bill_only === true) billOnly = phone;   // bill only: no member, number not saved
      else if (c && !c.name && o.cust.name) { c.name = String(o.cust.name).trim().slice(0, 40); updateCustomer(c, { name: c.name }); }
      else if (!c) extra.note = phone ? 'needs_consent' : 'bad_number';
    }
    // free meal (needs the customer, a ready card and proof: their scanned card, the code, or a founder's reason)
    const sizes = Object.keys(menu).filter(k => k.indexOf(o.item_id + '|') === 0 && !isExtraType(menu[k].type)).map(k => menu[k]).sort((a, b) => Number(b.price) - Number(a.price));
    const top = sizes[0] || { size: 'Full', price: 0, name: '' }, half = sizes.find(z => String(z.size) === 'Half') || null;
    let pv = null, comp = null, freeSize = '', useSize = '', topup = 0;
    if (o.free) {
      if (!c) fail('The free meal needs the customer. Scan their card or type their number.');
      if (truthy(c.blocked)) fail('Pedal Club is on hold for this number. Ask a founder.');
      const key = 'club_code_' + c.customer_id, wrong = Number(cache.get(key) || 0);
      if (wrong >= 5) fail('Too many wrong codes for this number. Try again later or ask a founder.');
      const ready = D.passes.filter(p => p.customer_id === c.customer_id).map(p => passView(p, D, R, today)).filter(v => v.state === 'ready');
      // No free meal waiting: this order may complete the card (its paid plates add the missing stamps).
      if (!ready.length) comp = clubCompletion(c, D, R, day, today, lines, half, o.free.upgrade === true, o.stamp !== false);
      if (!ready.length && !comp) fail('No free meal is ready on this number.');
      if (!lines.some(l => l.size === String(top.size || 'Full') || (half && l.size === 'Half'))) fail('Add a ' + (top.size || 'Full') + ' plate for the free meal.');
      const override = o.free.override === true && s.partner.role === 'founder';
      if (o.free.override === true && !override) fail('Only founders can give a free meal without the code.');
      if (override && String(o.free.reason || '').trim().length < 3) fail('Write why the code is not available.');
      const scanned = !override && o.cust && o.cust.card != null && cardKey(o.cust.card) === c.card_token;
      const offer = comp ? [{ pass_id: comp.pass_id, code: comp.code, free_size: comp.entitle }] : ready;
      pv = override || scanned ? offer[0] : offer.find(v => v.code === padCode(o.free.code) && String(o.free.code || '').replace(/\D/g, '').length === 4) || null;
      if (!pv) { cache.put(key, String(wrong + 1), 21600); if (wrong + 1 >= 5) lockout = maskPhone(c.phone); fail("That code doesn't match. Ask the customer to open their Pedal Club card and read the 4-digit code."); }
      cache.remove(key);
      // A card with a Half stamp gives a free Half; "upgrade" makes it a Full for the difference in price.
      // Phones from before this change don't send o.free.size: they get a free Full, as before.
      if (comp && comp.use === 'Half') { freeSize = 'Half'; useSize = 'Half'; }   // the order's Half plate is the free one
      else if (pv.free_size === 'Half' && half && (o.free.size || comp)) {
        freeSize = 'Half';
        if (o.free.upgrade === true) { useSize = String(top.size); topup = Math.max(0, Number(top.price) - Number(half.price)); }
        else useSize = 'Half';
      } else { freeSize = String(top.size || 'Full'); useSize = freeSize; }
      if (!lines.some(l => l.size === useSize)) fail('Add a ' + useSize + ' plate for the free meal.');
      freeLog = maskPhone(c.phone) + ' · ' + top.name + (freeSize === 'Half' ? ' (Half' + (topup ? ', topped up to Full' : '') + ')' : '') + (override ? ' · ' + String(o.free.reason).trim().slice(0, 120) : '');
    }
    // plates, extras, free meal and top-up
    const base = { created_at: at.toISOString(), date: day, partner_id: s.partner.partner_id, partner_name: s.partner.name, cart_id: s.cart_id, item_id: o.item_id,
      status: 'ok', void_by: '', void_at: '', order_type: 'walkin', order_id: oid };
    const sales = [];
    lines.forEach(l => {
      const m = menu[o.item_id + '|' + l.size], q = l.qty - (pv && l.size === useSize ? 1 : 0);
      if (q > 0) sales.push(Object.assign({}, base, { sale_id: oid + '-' + l.size, item_name: m.name, size: l.size, price: Number(m.price), qty: q, amount: Number(m.price) * q, pay, source: 'tap', ref: '' }));
    });
    if (pv) sales.push(Object.assign({}, base, { sale_id: oid + '-free', item_name: top.name, size: freeSize, price: 0, qty: 1, amount: 0, pay: 'Free', source: 'club', ref: 'club:' + pv.pass_id }));
    if (pv && topup > 0) sales.push(Object.assign({}, base, { sale_id: oid + '-topup', item_name: top.name, size: 'Top-up', price: topup, qty: 1, amount: topup, pay, source: 'club', ref: 'topup:' + pv.pass_id }));
    extrasIn.forEach(x => { const m = menu[x.item_id + '|Extra'];
      sales.push(Object.assign({}, base, { sale_id: oid + '-x-' + x.item_id, item_id: x.item_id, item_name: m.name, size: 'Extra', price: Number(m.price), qty: x.qty, amount: Number(m.price) * x.qty, pay, source: 'tap', ref: '' })); });
    appendMany('Sales', sales);
    const redeem = () => {
      const ch = { status: 'redeemed', redeemed_at: at.toISOString(), redeem_sale_id: oid + '-free', redeemed_by: s.partner.name };
      const pr = D.passes.find(p => p.pass_id === pv.pass_id);
      if (pr && pr._row) { setCells('Passes', pr._row, ch); Object.assign(pr, ch); }
      else updateWhere('Passes', r => String(r.pass_id) === pv.pass_id, ch);
    };
    if (pv && !comp) redeem();   // a card completed by this order is redeemed after its last stamps (below)
    // stamps: one per paid walk-in plate, F or H (not extras or top-ups), on the order's own day, daily limit for that day (Full plates first)
    const paid = sales.filter(r => r.pay !== 'Free'), units = [];
    paid.filter(isPlate).forEach(r => { for (let i = 0; i < r.qty; i++) units.push({ sale_id: r.sale_id, size: r.size === 'Half' ? 'Half' : 'Full' }); });
    fullFirst(units);
    if (c && units.length) {
      if (o.stamp === false) { /* bill only */ }
      else if (!R.on) extra.skip.off = units.length;
      else if (truthy(c.blocked)) extra.skip.blocked = units.length;
      else if (daysBetween(day, today) > 2) extra.skip.old = units.length;
      else {
        const used = D.stamps.filter(x => x.customer_id === c.customer_id && x.date === day).length;
        const allowed = Math.max(0, Math.min(units.length, R.cap - used));
        extra.skip.cap = units.length - allowed;
        if (allowed) extra.newPass = addStamps(c, D, R, day, units.slice(0, allowed), s.partner.partner_id, s.partner.name, s.cart_id).newPass;
      }
    }
    if (pv && comp) redeem();   // the paid plates above filled the card; its free meal is this order's free plate
    // bill
    let bill = null;
    if (c || billOnly) {
      if (c) confirmCard(c);
      const total = paid.reduce((n, r) => n + r.amount, 0);
      append('Bills', bill = { bill_no: nextBillNo(today), created_at: new Date().toISOString(), date: today,
        partner_id: String(s.partner.partner_id), partner_name: s.partner.name, cart_id: s.cart_id, customer_id: c ? c.customer_id : '', sale_ids: sales.map(r => r.sale_id).join(','),
        amount: total, stamps: c ? units.length - extra.skip.cap - extra.skip.old - extra.skip.off - extra.skip.blocked - (o.stamp === false ? units.length : 0) : 0, pass_id: '', order_id: oid,
        bill_to: billOnly ? maskPhone(billOnly) : '' });
    }
    mem = { sales, bill, D };
  }, () => { if (lockout) logAction(s.partner.name, 'club: code lockout', lockout); });
  if (logNew) logAction(s.partner.name, 'club: new customer', maskPhone(logNew.phone));
  if (freeLog) logAction(s.partner.name, o.free && o.free.override === true ? 'club: free meal without code' : 'club: free meal', freeLog);
  return orderResult(oid, s, extra, o, mem);
}

// Has this order already been saved? Reads only the order_id column of the recent Sales rows.
function orderSeen(oid) {
  const sh = sheet('Sales'); const last = sh.getLastRow(); if (last < 2) return false;
  const j = headerOf(sh).indexOf('order_id'); if (j < 0) return false;
  const start = Math.max(2, last - 6000 + 1);
  return sh.getRange(start, j + 1, last - start + 1, 1).getValues().some(r => String(r[0]) === oid);
}

// Today's next bill number, from the last bill row (bills are written in order, under the lock).
function nextBillNo(today) {
  const pre = 'PP' + today.replace(/-/g, '').slice(2) + '-';
  const t = rowsTail('Bills', 1)[0];
  const m = t && String(t.bill_no).indexOf(pre) === 0 ? String(t.bill_no).match(/-(\d+)$/) : null;
  let n = m ? Number(m[1]) : 0;
  if (t && !m && t.date === today) n = rowsTail('Bills', 2000).filter(b => b.date === today).length;   // odd last row: count instead
  return pre + String(n + 1).padStart(3, '0');
}

// The reply for an order (also for a repeat send): the saved plates, and the bill if there is a customer.
// A "bill only" bill has no customer row: its number comes from the order the phone sent (kept nowhere else).
function orderResult(oid, s, extra, o, mem) {
  const R = clubRules(), today = dateKey(new Date());
  const sales = mem ? mem.sales : rowsTail('Sales', 6000).filter(r => String(r.order_id) === oid && r.status !== 'void');
  const ids = sales.map(r => String(r.sale_id));
  const out = { order_id: oid, saved: ids, repeat: !extra, note: extra ? extra.note : '' };
  const fr = sales.find(r => r.pay === 'Free');
  if (fr) { const m = getMenuIndex(fr.cart_id)[fr.item_id + '|' + fr.size]; out.free = { sale_id: String(fr.sale_id), item_name: fr.item_name, size: fr.size, value: m ? Number(m.price) : 0 }; }
  const bill = mem ? mem.bill : rows('Bills').find(b => String(b.order_id) === oid);
  if (!bill) return out;
  const D = mem ? mem.D : clubLoad();
  const c = bill.customer_id === '' ? null : D.customers.find(x => x.customer_id === String(bill.customer_id));
  const onlyPhone = !c && bill.customer_id === '' && o && o.cust && o.cust.bill_only === true ? normPhone(o.cust.phone) : '';
  if (!c && !onlyPhone) return out;
  const lines = {}; const pay = { Cash: 0, UPI: 0 }; let total = 0;
  sales.forEach(r => {
    const free = r.pay === 'Free', k = r.item_name + '|' + r.size + '|' + (free ? 'free' : Number(r.price));
    const l = lines[k] = lines[k] || { name: r.item_name, size: r.size, qty: 0, price: free ? 0 : Number(r.price), amount: 0, free };
    const a = free ? 0 : Number(r.amount) || 0; l.qty += Number(r.qty) || 1; l.amount += a; total += a;
    if (r.pay === 'UPI') pay.UPI += a; else if (r.pay === 'Cash') pay.Cash += a;
  });
  const billOut = { no: String(bill.bill_no), at: sales.length ? sales[0].created_at : bill.created_at, cart_id: String(bill.cart_id), lines: Object.keys(lines).map(k => lines[k]), total, pay };
  const skip = extra ? extra.skip : { excluded: 0, old: 0, already: 0, free: 0, cap: 0, off: 0, blocked: 0 };
  if (!c) return Object.assign(out, {
    bill: billOut,
    club: { on: R.on, given: 0, newPass: false, skip, need: R.stamps, stamps: 0, valid_till: '', ready: [], blocked: false, link: '', billOnly: true },
    customer: { cid: '', name: '', masked: maskPhone(onlyPhone), isNew: false, billOnly: true },
    wa_phone: '91' + onlyPhone, footer: R.footer,
  });
  const card = customerCard(c, D, R, today);
  const given = D.stamps.filter(x => ids.indexOf(x.sale_id) >= 0).length;
  return Object.assign(out, {
    bill: billOut,
    club: { on: R.on, given, newPass: extra ? extra.newPass : false, skip, need: R.stamps, stamps: card.active ? card.active.stamps : 0, valid_till: card.active ? card.active.valid_till : '',
      sizes: card.active ? card.active.sizes : [], ready: card.ready.map(v => ({ claim_till: v.claim_till, free_size: v.free_size })), blocked: truthy(c.blocked), link: R.site + '/club#' + c.card_token },
    customer: { cid: c.customer_id, name: c.name || '', masked: maskPhone(c.phone), isNew: extra ? extra.isNew : false },
    wa_phone: '91' + c.phone, footer: R.footer,
  });
}

/* ---------- business helpers ---------- */

function getConfig() {
  const c = cached('config_v1', 60, buildConfig);
  c.date = dateKey(new Date());
  return c;
}
function buildConfig() {
  const items = {}, extras = [];
  rows('Menu').filter(r => truthy(r.active)).sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0)).forEach(r => {
    if (isExtraType(r.type)) { if (Number(r.price) > 0 && !extras.some(x => x.item_id === String(r.item_id))) extras.push({ item_id: String(r.item_id), name: r.name, price: Number(r.price), unit: String(r.unit || '').trim() }); return; }
    const it = items[r.item_id] = items[r.item_id] || { item_id: r.item_id, name: r.name, type: String(r.type).toLowerCase().indexOf('non') === 0 ? 'nonveg' : 'veg', sizes: [] };
    it.sizes.push({ size: r.size || 'Full', price: Number(r.price) });
  });
  // Only what the sales app uses goes to phones: never API keys, emails or pre-booking settings.
  const APP_KEYS = ['undo_minutes', 'pin_length', 'session_hours', 'site_url', 'bill_footer'];
  const settings = {}; rows('Settings').forEach(r => { if (APP_KEYS.indexOf(r.key) >= 0 || /^club_/.test(r.key)) settings[r.key] = r.value; });
  return {
    menu: Object.keys(items).map(k => items[k]), extras,
    carts: rows('Carts').filter(c => truthy(c.active)).map(c => ({ cart_id: String(c.cart_id), name: c.name || c.cart_id, float: Number(c.float) || 0 })),
    settings, date: dateKey(new Date()),
  };
}

// Menu rows by item|size. With a cart that has special prices, those prices replace the Menu price,
// and a size priced only for that cart (e.g. a Half at the fair) is added for that cart.
function getMenuIndex(cartId) {
  const idx = {}; rows('Menu').forEach(r => idx[r.item_id + '|' + menuSize(r)] = r);
  const sp = specialPrices(cartId);
  Object.keys(sp).forEach(k => {
    const base = idx[k] || (function () { const id = k.split('|')[0]; const any = Object.keys(idx).filter(x => x.indexOf(id + '|') === 0).map(x => idx[x])[0]; return any ? Object.assign({}, any, { size: k.split('|')[1] }) : null; })();
    if (base) idx[k] = Object.assign({}, base, { price: sp[k], base_price: idx[k] ? Number(idx[k].price) : '' });
  });
  return idx;
}
// { 'item_id|size': price } for a cart with special = yes; {} otherwise.
// Cached for a minute (cleared at once when Carts or CartPrices change), so the phones' minute-by-minute refresh reads no tabs.
function specialPrices(cartId) {
  if (!cartId) return {};
  const all = cached('cartprices_v1', 60, () => {
    const on = rows('Carts').filter(c => truthy(c.special)).map(c => String(c.cart_id));
    const out = {}; if (!on.length) return out;
    rows('CartPrices').filter(r => on.indexOf(String(r.cart_id)) >= 0 && Number(r.price) > 0)
      .forEach(r => { const c = out[String(r.cart_id)] = out[String(r.cart_id)] || {}; c[String(r.item_id) + '|' + String(r.size || 'Full')] = Number(r.price); });
    return out;
  });
  return all[String(cartId)] || {};
}
// The app's config for one cart: the shared menu with that cart's special prices applied.
function configFor(cartId) {
  const c = JSON.parse(JSON.stringify(getConfig()));
  const sp = specialPrices(cartId);
  if (!Object.keys(sp).length) return c;
  c.cart_special = true;
  c.menu.forEach(it => {
    it.sizes.forEach(z => { const k = it.item_id + '|' + z.size; if (sp[k]) { z.base_price = z.price; z.price = sp[k]; } });
    Object.keys(sp).forEach(k => { const [id, size] = k.split('|'); if (id === String(it.item_id) && !it.sizes.some(z => z.size === size)) it.sizes.push({ size, price: sp[k] }); });
  });
  (c.extras || []).forEach(x => { const k = x.item_id + '|Extra'; if (sp[k]) { x.base_price = x.price; x.price = sp[k]; } });
  return c;
}
function cartsAll() {
  const prices = rows('CartPrices');
  return rows('Carts').map(c => ({ cart_id: String(c.cart_id), name: c.name || String(c.cart_id), float: Number(c.float) || 0, active: truthy(c.active), special: truthy(c.special),
    prices: prices.filter(r => String(r.cart_id) === String(c.cart_id) && Number(r.price) > 0).map(r => ({ item_id: String(r.item_id), size: String(r.size || 'Full'), price: Number(r.price) })) }));
}
// Add or change a cart (founders): name, float, on/off, special prices on/off, and the special prices.
function cartsSave(req, s) {
  const name = String(req.name || '').trim().slice(0, 40);
  if (!name) fail('Enter the cart name.');
  const float = Math.max(0, Math.round(Number(req.float) || 0));
  const menu = getMenuIndex();
  const items = {}; Object.keys(menu).forEach(k => items[k.split('|')[0]] = true);
  const prices = (Array.isArray(req.prices) ? req.prices : []).map(p => ({ item_id: String(p.item_id || ''), size: String(p.size || 'Full').slice(0, 12), price: Math.round(Number(p.price) || 0) }))
    .filter(p => p.price > 0);
  prices.forEach(p => { if (!items[p.item_id]) fail('That combo is not in the Menu tab.'); if (!/^[A-Za-z -]{1,12}$/.test(p.size)) fail('Plate size must be a short word, like Half or Full.'); });
  let id = String(req.cart_id || '');
  withLock(() => {
    const all = rows('Carts');
    if (all.some(c => String(c.cart_id) !== id && String(c.name).trim().toLowerCase() === name.toLowerCase())) fail('Another cart already has that name.');
    const row = { name, float, active: req.active === false ? 'no' : 'yes', special: req.special === true ? 'yes' : 'no' };
    if (id && all.some(c => String(c.cart_id) === id)) updateWhere('Carts', c => String(c.cart_id) === id, row);
    else { let n = all.length + 1; while (all.some(c => String(c.cart_id) === 'C' + n)) n++; id = 'C' + n; append('Carts', Object.assign({ cart_id: id }, row)); }
    deleteWhere('CartPrices', r => String(r.cart_id) === id);
    appendMany('CartPrices', prices.map(p => Object.assign({ cart_id: id }, p)));
  });
  const cc = CacheService.getScriptCache(); cc.remove('config_v1'); cc.remove('cartprices_v1');
  logAction(s.partner.name, 'cart', id + ' ' + name + (req.special === true ? ' · special prices ' + prices.map(p => p.item_id + ' ' + p.size + ' ' + p.price).join(', ') : ''));
  return { carts: cartsAll(), menu: menuAll() };
}

function todaysSales(d) {
  return rowsTail('Sales', 6000).filter(r => r.date === d && r.status !== 'void');
}

function totalsOf(list) {
  const t = { plates: 0, total: 0, cash: 0, upi: 0, manualPlates: 0, freePlates: 0, extras: 0, extrasTotal: 0 };
  list.forEach(r => {
    const q = Number(r.qty) || 0, a = r.pay === 'Free' ? 0 : (Number(r.amount) || (Number(r.price) * q));
    if (isPlate(r)) t.plates += q; else if (r.size === 'Extra') { t.extras += q; t.extrasTotal += a; }
    t.total += a;
    if (r.pay === 'Free') t.freePlates += q;
    else if (r.pay === 'UPI') t.upi += a; else t.cash += a;
    if (r.source === 'manual') t.manualPlates += q;
  });
  return t;
}

function publicPartner(p, cartOverride) {
  return { partner_id: String(p.partner_id), name: p.name, role: p.role === 'founder' ? 'founder' : 'partner',
    cart_id: String(cartOverride != null ? cartOverride : p.cart_id || ''), backup: truthy(p.backup), active: truthy(p.active), start_date: p.start_date || '' };
}

// Logins are remembered for a few hours so most requests skip the Sessions tab. The PIN salt is
// stored with them: a PIN reset or change makes the old logins stop at once.
function getSession(token) {
  if (!token) return null;
  const cache = CacheService.getScriptCache();
  const hit = cache.get('sess_' + token);
  let s = hit ? JSON.parse(hit) : null;
  if (!s) { const r = rows('Sessions').find(x => x.token === token); if (!r) return null; s = { token, partner_id: String(r.partner_id), cart_id: String(r.cart_id || ''), expires_at: r.expires_at }; }
  if (new Date(s.expires_at) < new Date()) return null;
  const p = partnersCached().find(r => String(r.partner_id) === String(s.partner_id));
  if (!p || !truthy(p.active)) return null;
  if (s.salt && s.salt !== p.salt) return null;
  if (!hit) rememberSession(s, p.salt);
  return { partner: p, cart_id: String(s.cart_id || p.cart_id || ''), expires_at: s.expires_at };
}
function rememberSession(s, salt) {
  const left = Math.floor((new Date(s.expires_at) - new Date()) / 1000);
  if (left > 0) try { CacheService.getScriptCache().put('sess_' + s.token, JSON.stringify({ token: s.token, partner_id: String(s.partner_id), cart_id: String(s.cart_id || ''), expires_at: s.expires_at, salt }), Math.min(21600, left)); } catch (e) {}
}
function partnersCached() { return cached('partners_v1', 60, () => rows('Partners')); }
function partnersChanged() { CacheService.getScriptCache().remove('partners_v1'); }

// Short-term memory shared by all requests (Apps Script cache). Changes made in the app clear it;
// edits typed straight into the Sheet show within a minute.
function cached(key, seconds, build) {
  const c = CacheService.getScriptCache();
  const hit = c.get(key);
  if (hit) return JSON.parse(hit);
  const v = build();
  try { c.put(key, JSON.stringify(v), seconds); } catch (e) {}
  return v;
}

function newPin() {
  const len = Math.max(4, Math.min(6, Number(setting('pin_length', 4))));
  const used = new Set(); // PINs are hashed, so compare by trying each candidate against existing hashes
  const partners = rows('Partners');
  for (let tries = 0; tries < 50; tries++) {
    let pin = ''; for (let i = 0; i < len; i++) pin += Math.floor(Math.random() * 10);
    if (/^(\d)\1+$/.test(pin) || used.has(pin)) continue;
    if (!partners.some(p => p.pin_hash === hashPin(pin, p.salt))) return pin;
    used.add(pin);
  }
  fail('Could not create a PIN. Try again.');
}

// Time plus a random part, so two IDs made in the same millisecond never clash.
function newId(prefix) { return prefix + Date.now().toString(36).toUpperCase() + Utilities.getUuid().slice(0, 4).toUpperCase(); }

function pinTaken(pin, exceptId) {
  return rows('Partners').some(p => String(p.partner_id) !== String(exceptId || '') && p.pin_hash && p.pin_hash === hashPin(pin, p.salt));
}

function hashPin(pin, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(salt) + ':' + String(pin));
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function logAction(by, action, details) { withLock(() => append('Log', { at: new Date().toISOString(), by, action, details })); }

let SETTINGS_CACHE = null;   // reset at the start of every request
function setting(key, fallback) {
  if (!SETTINGS_CACHE) SETTINGS_CACHE = cached('settings_v1', 60, () => { const o = {}; rows('Settings').forEach(x => o[x.key] = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(String(x.value)) ? dayOf(new Date(x.value)) : x.value); return o; });  // a typed date becomes a Date cell (read back as UTC ISO); keep it as the IST day
  const v = SETTINGS_CACHE[key]; return v !== undefined && v !== '' ? v : fallback;
}

function dateKey(d) { return Utilities.formatDate(d, tz(), 'yyyy-MM-dd'); }

function truthy(v) { return v === true || /^(yes|y|true|1)$/i.test(String(v).trim()); }

/* ---------- sheet helpers ---------- */

function sheet(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) fail('The "' + name + '" tab is missing. Run setup() once.');
  return sh;
}

// Sheets turns text like "2026-11-04" into real dates, so date-only columns are read back as yyyy-MM-dd.
const DATE_ONLY = { date: true, start_date: true, issued_date: true, valid_till: true, from: true, to: true };
let TZ_CACHE = null;
function tz() {
  if (!TZ_CACHE) {
    const sh = SpreadsheetApp.getActive().getSheetByName('Settings');
    const r = sh ? sh.getDataRange().getValues().find(x => x[0] === 'timezone') : null;
    TZ_CACHE = (r && r[1]) || 'Asia/Kolkata';
  }
  return TZ_CACHE;
}

function toObjects(values) {
  const h = values[0] || [];
  return values.slice(1).filter(r => r.join('') !== '').map(r => {
    const o = {};
    h.forEach((k, i) => {
      const v = r[i];
      o[k] = v instanceof Date ? (DATE_ONLY[k] ? Utilities.formatDate(v, tz(), 'yyyy-MM-dd') : v.toISOString()) : v;
    });
    return o;
  });
}

// Each tab is read at most once per request (writes clear it).
let READ = {};
function rows(name) {
  if (!READ[name]) READ[name] = toObjects(sheet(name).getDataRange().getValues());
  return READ[name].map(o => Object.assign({}, o));
}
function changed(name) {
  delete READ[name];
  const c = CacheService.getScriptCache();
  if (name === 'Settings') { c.remove('settings_v1'); c.remove('config_v1'); SETTINGS_CACHE = null; }
  if (name === 'Menu' || name === 'Carts') { c.remove('config_v1'); c.remove('menu_public'); }
  if (name === 'Carts' || name === 'CartPrices') c.remove('cartprices_v1');
  if (name === 'Partners') c.remove('partners_v1');
}

function rowsTail(name, n) {
  const sh = sheet(name); const last = sh.getLastRow(); const cols = sh.getLastColumn();
  if (last < 2) return [];
  const h = sh.getRange(1, 1, 1, cols).getValues();
  const start = Math.max(2, last - n + 1);
  return toObjects(h.concat(sh.getRange(start, 1, last - start + 1, cols).getValues()));
}

// Rows whose `col` passes test, found by reading that one column (not the whole tab). Each row carries
// _row (its row in the sheet) so it can be updated in place.
function findRows(name, col, test, max) {
  const sh = sheet(name); const last = sh.getLastRow(); if (last < 2) return [];
  const h = headerOf(sh); const j = h.indexOf(col); if (j < 0) return [];
  const vals = sh.getRange(2, j + 1, last - 1, 1).getValues(), at = [];
  for (let i = 0; i < vals.length && at.length < (max || 20); i++) if (vals[i][0] !== '' && test(vals[i][0])) at.push(i + 2);
  return at.map(r => Object.assign(toObjects([h, sh.getRange(r, 1, 1, h.length).getValues()[0]])[0], { _row: r }));
}

// Rows from the first one dated on or after `from` (in column `col`) to the end. Tabs are written in time
// order, so this reads one column plus the recent rows, not months of history. Rows carry _row.
function rowsSince(name, col, from) {
  const sh = sheet(name); const last = sh.getLastRow(); if (last < 2) return [];
  const h = headerOf(sh); const j = h.indexOf(col);
  let start = 2;
  if (j >= 0) {
    const vals = sh.getRange(2, j + 1, last - 1, 1).getValues();
    let i = 0; while (i < vals.length && dayOf(vals[i][0]) < from) i++;
    if (i === vals.length) return [];
    start = i + 2;
  }
  const out = [];
  sh.getRange(start, 1, last - start + 1, h.length).getValues().forEach((r, i) => { if (r.join('') !== '') out.push(Object.assign(toObjects([h, r])[0], { _row: start + i })); });
  return out;
}
function dayOf(v) { return v instanceof Date ? Utilities.formatDate(v, tz(), 'yyyy-MM-dd') : String(v == null ? '' : v).slice(0, 10); }

function setCells(name, row, changes) {
  const sh = sheet(name); const h = headerOf(sh);
  Object.keys(changes).forEach(k => { const j = h.indexOf(k); if (j >= 0) sh.getRange(row, j + 1).setValue(cellSafe(changes[k])); });
  changed(name);
}

function headerOf(sh) { return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]; }

function append(name, obj) { appendMany(name, [obj]); }

// Text starting with = + - @ would be read by Sheets as a formula: store it as plain text instead.
function cellSafe(v) { return typeof v === 'string' && /^[=+\-@]/.test(v) && !/^[+-]?\d[\d.,]*$/.test(v) ? "'" + v : v; }

function appendMany(name, objs) {
  if (!objs.length) return;
  const sh = sheet(name); const h = headerOf(sh);
  sh.getRange(sh.getLastRow() + 1, 1, objs.length, h.length).setValues(objs.map(o => h.map(k => o[k] == null ? '' : cellSafe(o[k]))));
  changed(name);
}

function updateWhere(name, test, changes) {
  const sh = sheet(name); const data = sh.getDataRange().getValues(); const h = data[0];
  for (let i = 1; i < data.length; i++) {
    const o = {}; h.forEach((k, j) => o[k] = data[i][j]);
    if (!test(o)) continue;
    Object.keys(changes).forEach(k => { const j = h.indexOf(k); if (j >= 0) sh.getRange(i + 1, j + 1).setValue(cellSafe(changes[k])); });
    changed(name);
    return o;
  }
  return null;
}

function deleteWhere(name, test) {
  const sh = sheet(name); const data = sh.getDataRange().getValues(); const h = data[0];
  for (let i = data.length - 1; i >= 1; i--) {
    const o = {}; h.forEach((k, j) => o[k] = data[i][j] instanceof Date ? data[i][j].toISOString() : data[i][j]);
    if (test(o)) { sh.deleteRow(i + 1); changed(name); }
  }
}

function withLock(fn, after) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail('Busy right now. Try again in a moment.');
  READ = {};   // read fresh inside the lock (another phone may have just written)
  try { return fn(); } finally { READ = {}; lock.releaseLock(); if (after) after(); }
}

/* ----- Expenses and profit (P&L) -----
 * Anyone logged in types expenses as plain text in the app ("chicken 1250, toto 60+60"). The app reads the
 * amount and picks a category from the words in the ExpenseWords tab; when someone picks a category by hand,
 * that word is saved there (learned_by), so every phone knows it next time. Founders can edit the words in the app
 * or straight in the Sheet. Categories and their group (food / operating / onetime) live in ExpenseCategories.
 *   Gross P&L = sales − food cost.   Net P&L = gross − operating costs (including partner pay).
 *   One-time purchases (utensils, equipment) are listed on their own and not taken out of the daily P&L.
 * Partners see and fix only their own expenses for today and yesterday. Founders see everything, the P&L and partner pay.
 */
// [category, group, words separated by commas]. Banglish and Bangla spellings sit next to English.
const EXP_STARTER = [
  ['Chicken & meat', 'food', 'chicken,chiken,murgi,murgir,মুরগি,মুরগির,meat,mangsho,mangso,মাংস,mutton,khasi,পাঁঠা,boneless,breast,keema,dim,ডিম,egg,eggs,fish,mach,maach,মাছ'],
  ['Vegetables & grocery', 'food', 'veg,vegetable,vegetables,sobji,sabji,sabzi,সবজি,peyaj,piyaj,peyaz,onion,পেঁয়াজ,aloo,alu,potato,আলু,tomato,টমেটো,lebu,lemon,লেবু,dhone pata,dhonepata,coriander,ধনেপাতা,lonka,chilli,chili,লঙ্কা,ada,ginger,আদা,rosun,garlic,রসুন,matar,peas,মটর,paneer,পনির,cucumber,sasha,sprouts,moong,corn,sweet corn,capsicum,carrot,gajor,beans,cabbage,bandhakopi,phulkopi,cauliflower,salad,grocery,doi,dahi,curd,দই,milk,dudh,দুধ,butter,ghee,ghi,ঘি,peanut,peanuts,badam,বাদাম,sugar,chini,চিনি,mayo,mayonnaise,sauce,ketchup,bread'],
  ['Rice, dal & staples', 'food', 'chal,chaal,চাল,rice,basmati,gobindobhog,dal,daal,ডাল,masoor,musur,atta,আটা,moida,maida,ময়দা,besan,suji,poha,chira,noodles'],
  ['Oil, spices & gas', 'food', 'tel,তেল,oil,mustard oil,sorsher tel,refined,sunflower,masala,mosla,মশলা,spice,spices,jeera,jira,haldi,holud,হলুদ,morich,garam masala,tejpata,elaichi,salt,nun,নুন,gas,গ্যাস,cylinder,সিলিন্ডার,lpg,coal,kerosene'],
  ['Packaging & consumables', 'food', 'plate,plates,প্লেট,spoon,spoons,chamoch,চামচ,foil,tissue,napkin,carry bag,carrybag,poly,polythene,cover,container,box,boxes,glass,cup,lid,rubber band,sticker,label,packaging,parcel,thonga,dona,pattal,cling,wrap'],
  ['Transport & logistics', 'operating', 'toto,টোটো,auto,অটো,rickshaw,riksha,van,fare,petrol,diesel,fuel,delivery,porter,rapido,bus,train,ola,uber,transport,courier,cycle van'],
  ['Daily ops & cleaning', 'operating', 'water,jol,জল,ice,borof,phenyl,phenol,soap,sabun,detergent,surf,vim,harpic,gloves,glove,hair cap,hairnet,apron,mask,dustbin,garbage,jharu,ঝাড়ু,broom,mop,sponge,scrubber,cleaning,sanitizer,hand wash,wipes,cloth,gamcha,light bill,electricity,battery,candle,matchbox,lighter'],
  ['Staff & partner pay', 'operating', 'salary,beton,বেতন,wage,wages,mojuri,majuri,staff,helper,cook,labour,labor'],
  ['Rent & cart parking', 'operating', 'rent,house rent,kitchen rent,parking,cart parking,stand,khajna,tola,tolla,municipality,market fee,permit,godown'],
  ['Marketing & printing', 'operating', 'poster,print,printing,xerox,flex,banner,standee,visiting card,leaflet,pamphlet,flyer,ads,advertisement,boost,promotion,marketing,photographer,menu card'],
  ['Repairs & maintenance', 'operating', 'repair,repairing,mistri,mechanic,puncture,tube,tyre,tire,chain,brake,service,servicing,welding,paint,rong,maintenance,cycle repair'],
  ['Phone & apps', 'operating', 'recharge,phone,mobile,data,internet,wifi,jio,airtel,bsnl,app,subscription,domain,hosting,canva,sms'],
  ['Other', 'operating', ''],
  ['Utensils & equipment', 'onetime', 'utensil,utensils,kadai,korai,কড়াই,hari,হাঁড়ি,handi,dekchi,ডেকচি,hata,হাতা,khunti,ladle,bucket,balti,বালতি,stove,oven,burner,chafing,chafing dish,tawa,pan,pressure cooker,cooker,knife,chhuri,boti,bonti,বঁটি,chopping board,thermos,flask,hot box,hotcase,casserole,tiffin,drum,jerrycan,table,chair,umbrella,cart,cycle,lamp,tarpaulin,tub'],
];
const EXP_GROUPS = { food: 'Food cost', operating: 'Operating', onetime: 'One-time purchases' };
const EXP_MAX_AMOUNT = 200000;

function expCats() {
  return cached('expcats_v1', 300, () => {
    const list = rows('ExpenseCategories').filter(c => c.category && !/^no$/i.test(String(c.active)))
      .map(c => ({ category: String(c.category).trim(), group: EXP_GROUPS[String(c.group).trim()] ? String(c.group).trim() : 'operating', sort: Number(c.sort) || 99 }))
      .sort((a, b) => a.sort - b.sort);
    if (!list.some(c => c.category === 'Other')) list.push({ category: 'Other', group: 'operating', sort: 999 });
    return list;
  });
}
function expMeta() {
  return cached('expmeta_v1', 300, () => ({
    categories: expCats(),
    words: rows('ExpenseWords').filter(w => w.word && !/^no$/i.test(String(w.active))).map(w => ({ word: expNorm(w.word), category: String(w.category), learned: !!String(w.learned_by || '').trim() })),
  }));
}
function expChanged() { const c = CacheService.getScriptCache(); c.remove('expmeta_v1'); c.remove('expcats_v1'); }
// Same as norm() in sales.html: lower case, Bangla digits to 0-9, only letters and digits (English and Bangla).
function expNorm(t) {
  return String(t == null ? '' : t).toLowerCase().replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .replace(/[^a-z0-9ঀ-৿]+/g, ' ').trim().slice(0, 40);
}
function expCanDate(d, s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return false;
  const today = dateKey(new Date());
  if (d > today) return false;
  if (s.partner.role === 'founder') return daysBetween(d, today) <= 120;
  return d === today || d === addDaysKey(today, -1);
}
// Saves taught words: { word, category }. A word already there moves to the new category.
function expLearn(list, by) {
  const cats = expCats().map(c => c.category);
  const ok = (list || []).map(x => ({ word: expNorm(x && x.word), category: String(x && x.category || '') }))
    .filter(x => x.word.length >= 2 && x.word.length <= 40 && !/^\d+$/.test(x.word) && cats.indexOf(x.category) >= 0 && x.category !== 'Other');
  if (!ok.length) return 0;
  const sh = sheet('ExpenseWords'), data = sh.getDataRange().getValues(), h = data[0];
  const wi = h.indexOf('word'), ci = h.indexOf('category'), li = h.indexOf('learned_by'), ti = h.indexOf('learned_at'), ai = h.indexOf('active');
  const now = new Date().toISOString(), add = [];
  ok.forEach(x => {
    let done = false;
    for (let i = 1; i < data.length; i++) {
      if (expNorm(data[i][wi]) !== x.word) continue;
      if (String(data[i][ci]) !== x.category || /^no$/i.test(String(data[i][ai]))) {
        sh.getRange(i + 1, 1, 1, h.length).setValues([h.map((k, j) => k === 'category' ? x.category : k === 'learned_by' ? by : k === 'learned_at' ? now : k === 'active' ? 'yes' : data[i][j])]);
        data[i][ci] = x.category; data[i][ai] = 'yes';
      }
      done = true; break;
    }
    if (!done && !add.some(y => y.word === x.word)) add.push({ word: x.word, category: x.category, learned_by: by, learned_at: now, active: 'yes' });
  });
  appendMany('ExpenseWords', add); changed('ExpenseWords'); expChanged();
  return ok.length;
}

function expAdd(req, s) {
  const list = Array.isArray(req.expenses) ? req.expenses.slice(0, 100) : [];
  if (!list.length) return { saved: [] };
  const cats = {}; expCats().forEach(c => cats[c.category] = c.group);
  const saved = [], learn = [];
  withLock(() => {
    const seen = new Set(rows('Expenses').map(r => String(r.expense_id)));
    const out = [];
    list.forEach(x => {
      const id = String(x.expense_id || '').slice(0, 60);
      if (!id) return;
      if (seen.has(id)) { saved.push(id); return; }   // already stored: safe to resend after a bad signal
      const amount = Math.round(Number(x.amount) * 100) / 100;
      const item = String(x.item || '').trim().slice(0, 80);
      if (!(amount > 0) || amount > EXP_MAX_AMOUNT || !item) return;
      const d = expCanDate(x.date, s) ? x.date : dateKey(new Date());
      const category = cats[x.category] ? x.category : 'Other';
      out.push({ expense_id: id, created_at: new Date().toISOString(), date: d, partner_id: s.partner.partner_id, partner_name: s.partner.name, cart_id: s.cart_id,
        item, amount, category, group: cats[category], how: ['starter', 'learned', 'picked'].indexOf(x.how) >= 0 ? x.how : 'picked', raw: String(x.raw || '').slice(0, 300), status: 'ok', edited_by: '', edited_at: '' });
      if (x.learn && x.learn.word) learn.push({ word: x.learn.word, category });
      seen.add(id); saved.push(id);
    });
    appendMany('Expenses', out);
    expLearn(learn, s.partner.name);
  });
  return { saved, meta: learn.length ? expMeta() : undefined };
}

// Partners: their own items for one day (today or yesterday). Founders: everything in a range, with the P&L.
function expList(req, s) {
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const today = dateKey(new Date());
  const founder = s.partner.role === 'founder';
  let to = ok(req.to) ? req.to : today, from = ok(req.from) ? req.from : to;
  if (from > to) fail('The start date is after the end date.');
  if (daysBetween(from, to) > 92) fail('Choose up to 3 months at a time.');
  if (!founder) { if (!expCanDate(to, s)) to = today; from = to; }
  const all = rows('Expenses').filter(r => r.status !== 'void' && r.date >= from && r.date <= to && (founder || String(r.partner_id) === String(s.partner.partner_id)));
  const items = all.sort((a, b) => a.created_at < b.created_at ? 1 : -1).slice(0, 400).map(expPublic);
  const res = { from, to, items, meta: expMeta() };
  if (founder) res.pl = plFor(from, to, all);
  else res.spent = all.reduce((n, r) => n + (Number(r.amount) || 0), 0);
  return res;
}
function expPublic(r) {
  return { expense_id: String(r.expense_id), date: r.date, at: r.created_at, by: r.partner_name, partner_id: String(r.partner_id), item: r.item, amount: Number(r.amount) || 0, category: r.category, group: r.group, how: r.how, edited_by: r.edited_by || '' };
}

function expUpdate(req, s) {
  const id = String(req.expense_id || '');
  const cats = {}; expCats().forEach(c => cats[c.category] = c.group);
  let row = null, logged = '';
  withLock(() => {
    const hit = findRows('Expenses', 'expense_id', v => String(v) === id, 1)[0];
    if (!hit || hit.status === 'void') fail('That expense was not found. Refresh and try again.');
    const founder = s.partner.role === 'founder';
    if (!founder && (String(hit.partner_id) !== String(s.partner.partner_id) || !expCanDate(hit.date, s))) fail('You can change only your own expenses from today and yesterday. Ask a founder.');
    const ch = { edited_by: s.partner.name, edited_at: new Date().toISOString() };
    if (req.remove === true) ch.status = 'void';
    if (req.category != null) { if (!cats[req.category]) fail('Choose a category.'); ch.category = req.category; ch.group = cats[req.category]; ch.how = 'picked'; }
    if (req.amount != null) { const a = Math.round(Number(req.amount) * 100) / 100; if (!(a > 0) || a > EXP_MAX_AMOUNT) fail('Enter the amount.'); ch.amount = a; }
    if (req.item != null) { const t = String(req.item).trim().slice(0, 80); if (!t) fail('Enter what it was for.'); ch.item = t; }
    if (req.date != null) { if (!expCanDate(req.date, s)) fail('Choose a date in the past.'); ch.date = req.date; }
    setCells('Expenses', hit._row, ch);
    if (req.learn && req.learn.word && ch.category) expLearn([{ word: req.learn.word, category: ch.category }], s.partner.name);
    row = Object.assign(hit, ch);
    if (founder && String(hit.partner_id) !== String(s.partner.partner_id)) logged = (ch.status ? 'deleted ' : 'changed ') + hit.item + ' ₹' + hit.amount + ' (' + hit.partner_name + ', ' + hit.date + ')';
  });
  if (logged) logAction(s.partner.name, 'expense', logged);
  return { item: expPublic(row), meta: req.learn ? expMeta() : undefined };
}

function expWord(req, s) {
  const word = expNorm(req.word);
  if (word.length < 2) fail('Type the word (2 letters or more).');
  withLock(() => {
    if (req.remove === true) updateWhere('ExpenseWords', r => expNorm(r.word) === word, { active: 'no' });
    else { if (!expCats().some(c => c.category === req.category) || req.category === 'Other') fail('Choose a category.'); expLearn([{ word, category: req.category }], s.partner.name); }
    expChanged();
  });
  return { meta: expMeta() };
}

/* ----- partner pay (optional): spread over the days it covers ----- */
function payPeriod(period, from) {
  if (period === 'day') return from;
  if (period === 'week') return addDaysKey(from, 6);
  const d = new Date(from + 'T12:00:00Z'), m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 12));
  if (m.getUTCDate() !== d.getUTCDate()) m.setUTCDate(0);   // 31 Jan + 1 month: end of February
  return addDaysKey(m.toISOString().slice(0, 10), -1);
}
function payList() {
  const pays = rows('PartnerPay').filter(p => p.status !== 'void').sort((a, b) => a.from < b.from ? 1 : -1).slice(0, 60)
    .map(p => ({ pay_id: String(p.pay_id), partner_id: String(p.partner_id), name: p.partner_name, period: p.period, from: p.from, to: p.to, amount: Number(p.amount) || 0, note: p.note || '', by: p.entered_by }));
  return { pays, partners: rows('Partners').filter(p => truthy(p.active) && p.role !== 'founder').map(p => publicPartner(p)) };
}
function payAdd(req, s) {
  const p = rows('Partners').find(x => String(x.partner_id) === String(req.partner_id));
  if (!p) fail('Choose the partner.');
  const period = ['day', 'week', 'month'].indexOf(req.period) >= 0 ? req.period : fail('Choose day, week or month.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.from || '')) fail('Choose the start date.');
  const amount = Math.round(Number(req.amount));
  if (!(amount > 0) || amount > EXP_MAX_AMOUNT) fail('Enter the amount paid.');
  const row = { pay_id: newId('PAY'), partner_id: String(p.partner_id), partner_name: p.name, period, from: req.from, to: payPeriod(period, req.from), amount,
    note: String(req.note || '').slice(0, 200), entered_by: s.partner.name, entered_at: new Date().toISOString(), status: 'ok' };
  withLock(() => append('PartnerPay', row));
  logAction(s.partner.name, 'partner pay', p.name + ' ₹' + amount + ' ' + row.from + '–' + row.to);
  return payList();
}
function payVoid(req, s) {
  let hit = null;
  withLock(() => { hit = updateWhere('PartnerPay', r => String(r.pay_id) === String(req.pay_id) && r.status !== 'void', { status: 'void' }); });
  if (!hit) fail('That payment was not found.');
  logAction(s.partner.name, 'partner pay removed', hit.partner_name + ' ₹' + hit.amount);
  return payList();
}
// Partner pay that falls on days from..to (each payment spread evenly over its period).
function payIn(from, to, pays) {
  let n = 0;
  (pays || rows('PartnerPay')).filter(p => p.status !== 'void' && p.from && p.to).forEach(p => {
    const a = p.from > from ? p.from : from, b = p.to < to ? p.to : to;
    if (a > b) return;
    n += (Number(p.amount) || 0) * (daysBetween(a, b) + 1) / (daysBetween(p.from, p.to) + 1);
  });
  return Math.round(n * 100) / 100;
}

// Profit and loss for days from..to. exp: that range's expenses (read once by the caller), or read here.
function plFor(from, to, exp, salesRows) {
  const cats = expCats();
  const list = (exp || rows('Expenses')).filter(r => r.status !== 'void' && r.date >= from && r.date <= to);
  const sales = (salesRows || rowsSince('Sales', 'date', from)).filter(r => r.date >= from && r.date <= to && r.status !== 'void');
  const t = totalsOf(sales);
  const by = {}; cats.forEach(c => by[c.category] = 0);
  const groupOf = {}; cats.forEach(c => groupOf[c.category] = c.group);
  const g = { food: 0, operating: 0, onetime: 0 };
  list.forEach(r => {
    const c = groupOf[r.category] ? r.category : 'Other', a = Number(r.amount) || 0;
    by[c] = (by[c] || 0) + a; g[groupOf[c] || 'operating'] += a;
  });
  const pay = payIn(from, to);
  if (pay) { by['Staff & partner pay'] = (by['Staff & partner pay'] || 0) + pay; g.operating += pay; if (!groupOf['Staff & partner pay']) groupOf['Staff & partner pay'] = 'operating'; }
  const r2 = n => Math.round(n * 100) / 100;
  const gross = t.total - g.food, net = gross - g.operating;
  return {
    from, to, sales: t.total, plates: t.plates, food: r2(g.food), operating: r2(g.operating), onetime: r2(g.onetime), partner_pay: pay,
    spent: r2(g.food + g.operating + g.onetime - pay), gross: r2(gross), net: r2(net),
    gross_margin: t.total ? Math.round(gross * 1000 / t.total) / 10 : null, net_margin: t.total ? Math.round(net * 1000 / t.total) / 10 : null,
    categories: cats.map(c => ({ category: c.category, group: c.group, amount: r2(by[c.category] || 0) })),
    other: list.filter(r => r.category === 'Other' || !groupOf[r.category]).map(expPublic),
  };
}

// Writes (or rewrites) one day's row in the DailyPL tab.
function savePlDay(day, pl) {
  const row = { date: day, sales: pl.sales, plates: pl.plates, food_cost: pl.food, gross_pl: pl.gross, operating: pl.operating, partner_pay: pl.partner_pay, net_pl: pl.net, one_time: pl.onetime, spent: pl.spent, updated_at: new Date().toISOString() };
  pl.categories.forEach(c => row[c.category] = c.amount);
  withLock(() => {
    const sh = sheet('DailyPL'); let h = headerOf(sh);
    const missing = pl.categories.map(c => c.category).filter(k => h.indexOf(k) < 0);
    if (missing.length) { sh.getRange(1, h.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold'); h = headerOf(sh); }
    const hit = findRows('DailyPL', 'date', v => dayOf(v) === day, 1)[0];
    const vals = [h.map(k => row[k] == null ? '' : row[k])];
    if (hit) sh.getRange(hit._row, 1, 1, h.length).setValues(vals); else sh.getRange(sh.getLastRow() + 1, 1, 1, h.length).setValues(vals);
    changed('DailyPL');
  });
}

/* ---------- one-time setup (run from the Apps Script editor) ---------- */

function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('Asia/Kolkata');   // keeps sheet dates and sales dates on the same calendar day
  Object.keys(SCHEMA).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const h = SCHEMA[name];
    const existing = sh.getLastColumn() ? headerOf(sh) : [];
    // Add any missing columns at the end, so new versions of this script never break old sheets.
    const missing = h.filter(k => existing.indexOf(k) < 0);
    if (!existing.length || existing.join('') === '') sh.getRange(1, 1, 1, h.length).setValues([h]);
    else if (missing.length) sh.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, sh.getLastColumn()).setFontWeight('bold');
  });
  // Add any setting this version needs and the sheet doesn't have yet. Values already there are kept.
  const haveKeys = rows('Settings').map(r => r.key);
  appendMany('Settings', DEFAULT_SETTINGS.filter(r => haveKeys.indexOf(r[0]) < 0).map(r => ({ key: r[0], value: r[1], note: r[2] })));
  // Phone numbers, card codes and bill numbers are text: stop Sheets turning them into numbers.
  ['Customers', 'Passes', 'Bills'].forEach(n => sheet(n).getRange('A:Z').setNumberFormat('@'));
  sheet('Preorders').getRange('A:AZ').setNumberFormat('@');   // phone numbers, UTRs and dates stay as typed
  if (rows('Carts').length === 0) appendMany('Carts', [{ cart_id: 'C1', name: 'Cart 1', float: 500, active: 'yes' }, { cart_id: 'C2', name: 'Cart 2', float: 500, active: 'yes' }]);
  if (rows('Menu').length === 0) appendMany('Menu', [
    { item_id: 'RPCK', name: 'Reshmi Polao + Chicken Kosha', type: 'nonveg', size: 'Half', price: 50, active: 'yes', sort: 1 },
    { item_id: 'RPCK', name: 'Reshmi Polao + Chicken Kosha', type: 'nonveg', size: 'Full', price: 80, active: 'yes', sort: 1 },
    { item_id: 'PMP', name: 'Polao + Matar Paneer', type: 'veg', size: 'Full', price: 70, active: 'yes', sort: 2 },
  ]);
  // Extras: added once. To stop selling one, switch it off (active = no) rather than deleting the row.
  if (!rows('Menu').some(r => isExtraType(r.type))) appendMany('Menu', [
    { item_id: 'XRICE', name: 'Extra rice', type: 'extra', size: 'Extra', price: 50, active: 'yes', sort: 90, website: 'no', unit: '' },
    { item_id: 'XCHK', name: 'Extra chicken', type: 'extra', size: 'Extra', price: 30, active: 'yes', sort: 91, website: 'no', unit: 'piece' },
  ]);
  // Expense categories and the starter word list: added once. Edit or add rows in the Sheet any time.
  if (rows('ExpenseCategories').length === 0) appendMany('ExpenseCategories', EXP_STARTER.map((c, i) => ({ category: c[0], group: c[1], sort: i + 1, active: 'yes' })));
  if (rows('ExpenseWords').length === 0) {
    const seen = {}, words = [];
    EXP_STARTER.forEach(c => c[2].split(',').map(expNorm).filter(Boolean).forEach(w => { if (!seen[w]) { seen[w] = 1; words.push({ word: w, category: c[0], learned_by: '', learned_at: '', active: 'yes' }); } }));
    appendMany('ExpenseWords', words);
  }
  ['Expenses', 'ExpenseWords', 'PartnerPay'].forEach(n => sheet(n).getRange('A:A').setNumberFormat('@'));
  expChanged();
  if (!rows('Partners').some(p => p.role === 'founder')) {
    const salt = Utilities.getUuid();
    append('Partners', { partner_id: 'F1', name: FIRST_FOUNDER_NAME, role: 'founder', cart_id: '', phone: '', backup: 'no', active: 'yes',
      start_date: dateKey(new Date()), pin_hash: hashPin(FIRST_FOUNDER_PIN, salt), salt, created_at: new Date().toISOString() });
  }
  SpreadsheetApp.getActive().toast('Pedal Plate sales sheet is ready.');
}

/** Optional: run from the editor to add another founder (they can then add partners in the app). */
function addFounder() {
  const ui = SpreadsheetApp.getUi();
  const name = ui.prompt('Founder first name').getResponseText().trim();
  const pin = ui.prompt('PIN for ' + name + ' (4–6 digits)').getResponseText().trim();
  if (!name || !/^\d{4,6}$/.test(pin)) { ui.alert('Name and a 4–6 digit PIN are required.'); return; }
  if (pinTaken(pin)) { ui.alert('That PIN is already used by someone else. Choose another.'); return; }
  const salt = Utilities.getUuid();
  append('Partners', { partner_id: newId('F'), name, role: 'founder', cart_id: '', phone: '', backup: 'no', active: 'yes',
    start_date: dateKey(new Date()), pin_hash: hashPin(pin, salt), salt, created_at: new Date().toISOString() });
  ui.alert(name + ' added as a founder.');
}

/* ---------- daily report (email every night at about 1 am, India time) ----------
   Reports the business day that just ended: money, carts, what needs a look, combos and Pedal Club.
   One-time setup: run installDailyReport() from the Apps Script editor and allow "send email".
   sendReportNow() sends yesterday's report straight away (for a test).
   Settings (optional rows in the Settings tab): report_on (yes/no), report_emails (comma list),
   report_whatsapp (comma list of number:apikey from CallMeBot, e.g. 917699149899:123456). */

function installDailyReport() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'dailyReport').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyReport').timeBased().atHour(1).nearMinute(0).everyDays(1).inTimezone('Asia/Kolkata').create();
  return 'Daily report scheduled for about 1 am every day (India time). Sending a test now.';
}
function sendReportNow() { return dailyReport(); }

function dailyReport() {
  SETTINGS_CACHE = null; READ = {};
  if (!truthy(setting('report_on', 'yes'))) return 'Report is switched off (Settings > report_on).';
  // The business day that just ended: 6 hours back from now, so a run anywhere between ~6 pm and ~6 am
  // still reports the right day (Google may start the 1 am run up to 15 minutes early or late).
  const day = dateKey(new Date(Date.now() - 6 * 3600 * 1000));
  const r = buildDailyReport(day);
  const out = [];
  try { if (r.pl) savePlDay(day, r.pl); } catch (e) { out.push('DailyPL: ' + e.message); }
  try { const n = pbCleanup(); if (n) out.push('old screenshots deleted: ' + n); } catch (e) { out.push('prebook cleanup: ' + e.message); }
  const to = String(setting('report_emails', 'pedalplate.food@gmail.com')).split(/[,;\s]+/).filter(Boolean).join(',');
  if (to) { MailApp.sendEmail({ to, subject: r.subject, htmlBody: r.html, body: r.text, name: 'Pedal Plate reports' }); out.push('email: ' + to); }
  String(setting('report_whatsapp', '')).split(/[,;\s]+/).filter(Boolean).forEach(entry => {
    const m = entry.match(/^\+?(\d{10,13}):(\S+)$/); if (!m) { out.push('whatsapp: bad entry ' + entry); return; }
    try {
      const res = UrlFetchApp.fetch('https://api.callmebot.com/whatsapp.php?phone=' + m[1] + '&apikey=' + encodeURIComponent(m[2]) + '&text=' + encodeURIComponent(r.whatsapp), { muteHttpExceptions: true });
      out.push('whatsapp ' + m[1].slice(-4) + ': ' + res.getResponseCode());
    } catch (e) { out.push('whatsapp ' + m[1].slice(-4) + ': ' + e.message); }
  });
  return r.subject + ' -> ' + out.join(' | ');
}

function buildDailyReport(day) {
  const salesAll = rowsTail('Sales', 12000).filter(x => x.status !== 'void');
  const voids = rowsTail('Sales', 12000).filter(x => x.date === day && x.status === 'void');
  const sales = salesAll.filter(x => x.date === day);
  const t = totalsOf(sales);
  const wk = addDaysKey(day, -7), lastWeek = totalsOf(salesAll.filter(x => x.date === wk));
  const closes = {}; rows('Closes').filter(c => c.date === day).forEach(c => closes[c.partner_id] = c);
  const carts = {}; rows('Carts').forEach(c => carts[c.cart_id] = c.name || c.cart_id);
  const by = {}; sales.forEach(x => (by[x.partner_id] = by[x.partner_id] || []).push(x));
  const partners = rows('Partners').filter(p => by[p.partner_id]);
  const bank = rows('BankUpi').filter(b => b.date === day).pop() || null;
  const money = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
  const pct = (a, b) => b ? Math.round((a - b) * 100 / b) : null;
  const nice = k => Utilities.formatDate(new Date(k + 'T12:00:00+05:30'), 'Asia/Kolkata', 'EEE, d MMM');

  // per partner
  const rowsP = partners.map(p => {
    const pt = totalsOf(by[p.partner_id]), c = closes[p.partner_id] || null, diff = c ? Number(c.difference) || 0 : null;
    const cart = carts[(c && c.cart_id) || (by[p.partner_id][0] || {}).cart_id] || '';
    return { name: p.name, cart, t: pt, closed: !!c, diff, handed: c ? Number(c.handed_over) || 0 : null, left: c && c.leftover !== '' ? Number(c.leftover) : null };
  });

  // profit and loss: the day, and the month so far (read the tabs once)
  let pl = null, plm = null;
  try {
    const m0 = day.slice(0, 8) + '01', exp = rows('Expenses').filter(r => r.status !== 'void' && r.date >= m0 && r.date <= day);
    const sm = salesAll.filter(x => x.date >= m0 && x.date <= day);
    pl = plFor(day, day, exp, sm); plm = plFor(m0, day, exp, sm);
  } catch (e) {}

  // needs a look
  const flags = [];
  rowsP.filter(x => !x.closed).forEach(x => flags.push(`${x.name}${x.cart ? ' (' + x.cart + ')' : ''} did not close the day.`));
  rowsP.filter(x => x.closed && x.diff !== 0).forEach(x => flags.push(`${x.name}: cash ${money(Math.abs(x.diff))} ${x.diff < 0 ? 'short' : 'over'}.`));
  if (!bank && t.upi > 0) flags.push(`UPI not checked yet: ${money(t.upi)} tapped. Enter the bank amount in the app (Today, UPI check).`);
  else if (bank && Number(bank.difference) !== 0) flags.push(`UPI: bank ${money(bank.amount)} vs tapped ${money(bank.upi_tapped)} (${Number(bank.difference) < 0 ? money(-bank.difference) + ' less in the bank' : money(bank.difference) + ' more in the bank'}).`);
  const pre = totalsOf(sales.filter(x => x.order_type === 'preorder'));
  try {
    const pb = pbRecent(10), next = addDaysKey(day, 1);
    const chk = pb.filter(b => b.status === 'checking').length, unv = pb.filter(b => b.status === 'confirmed' && b.pickup_date <= next).length;
    if (chk) flags.push(`${chk} pre-booking payment${chk > 1 ? 's' : ''} to check (sales app, Pre-orders).`);
    if (unv) flags.push(`${unv} pre-booking${unv > 1 ? 's' : ''} for pickup by ${nice(next)} not yet matched in the UPI app (Pre-orders, Verify).`);
  } catch (e) {}
  if (t.manualPlates) flags.push(`${t.manualPlates} plate${t.manualPlates > 1 ? 's' : ''} added later by hand.`);
  if (voids.length) flags.push(`${voids.length} sale${voids.length > 1 ? 's' : ''} undone.`);
  if (pl) {
    pl.other.forEach(x => flags.push(`Expense in "Other": ${x.item} ${money(x.amount)} (${x.by}). Pick its category in the app (Spend).`));
    if (t.total > 0 && !pl.spent) flags.push('No expenses entered for today, so the profit below shows sales only.');
  }

  // combos
  const items = {}, extrasBy = {}; sales.forEach(x => { if (!isPlate(x)) { if (x.size === 'Extra') { const e = extrasBy[x.item_name || x.item_id] = extrasBy[x.item_name || x.item_id] || { qty: 0, total: 0 }; e.qty += Number(x.qty) || 0; e.total += Number(x.amount) || 0; } return; } const k = x.item_name || x.item_id; const o = items[k] = items[k] || { plates: 0, total: 0, full: 0, half: 0 }; const q = Number(x.qty) || 0; o.plates += q; o.total += x.pay === 'Free' ? 0 : (Number(x.amount) || 0); if ((x.size || 'Full') === 'Half') o.half += q; else o.full += q; });
  const leftTotal = rowsP.reduce((n, x) => n + (x.left || 0), 0), anyLeft = rowsP.some(x => x.left != null);

  // Pedal Club
  let club = null;
  try {
    const stamps = rows('Stamps').filter(s => s.date === day && s.status !== 'void').length;
    const newMembers = rows('Customers').filter(c => String(c.created_at).slice(0, 10) === day || dateKey(new Date(c.created_at)) === day).length;
    const free = sales.filter(x => x.pay === 'Free').reduce((n, x) => n + (Number(x.qty) || 0), 0);
    const bills = rows('Bills').filter(b => b.date === day).length;
    club = { stamps, newMembers, free, bills };
  } catch (e) {}

  // last 7 days
  const week = [];
  for (let i = 6; i >= 0; i--) { const k = addDaysKey(day, -i), w = totalsOf(salesAll.filter(x => x.date === k)); week.push({ k, plates: w.plates, total: w.total }); }

  const ch = pct(t.total, lastWeek.total);
  const subject = `Pedal Plate · ${nice(day)} · ${money(t.total)} · ${t.plates} plates${flags.length ? ' · ' + flags.length + ' to check' : ' · all clear'}`;

  // ---------- HTML (email-safe: tables + inline styles, brand colours) ----------
  const C = { ink: '#2B2620', soft: '#6B5F51', brand: '#96601A', basil: '#3F7D4A', cream: '#FBF6EC', tint: '#F3E3C6', line: '#E8DCC8', chili: '#C0392B' };
  const td = (s, x = '') => `<td style="padding:8px 10px;border-bottom:1px solid ${C.line};font-size:14px;${x}">${s}</td>`;
  const th = (s, x = '') => `<th style="padding:8px 10px;border-bottom:2px solid ${C.line};font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:${C.soft};text-align:left;${x}">${s}</th>`;
  const h2 = s => `<h2 style="margin:26px 0 10px;font-size:16px;color:${C.brand};letter-spacing:.06em;text-transform:uppercase">${s}</h2>`;
  const box = (label, val, sub) => `<td style="padding:12px 14px;background:${C.cream};border-radius:12px;vertical-align:top"><div style="font-size:12px;color:${C.soft};text-transform:uppercase;letter-spacing:.06em">${label}</div><div style="font-size:22px;font-weight:800;color:${C.ink};margin-top:2px">${val}</div>${sub ? `<div style="font-size:12px;color:${C.soft};margin-top:2px">${sub}</div>` : ''}</td>`;
  const R = 'text-align:right';
  let h = `<div style="font-family:Poppins,Segoe UI,Arial,sans-serif;color:${C.ink};max-width:640px;margin:0 auto">`;
  h += `<div style="background:${C.ink};color:${C.cream};padding:18px 20px;border-radius:14px"><div style="font-size:13px;color:#E3AD57;letter-spacing:.08em;text-transform:uppercase;font-weight:700">Pedal Plate · Daily report</div><div style="font-size:24px;font-weight:800;margin-top:4px">${nice(day)}</div></div>`;
  h += `<table role="presentation" style="width:100%;border-collapse:separate;border-spacing:8px;margin:10px -8px 0"><tr>${box('Sales', money(t.total), ch == null ? '' : `${ch >= 0 ? '▲' : '▼'} ${Math.abs(ch)}% vs last ${Utilities.formatDate(new Date(day + 'T12:00:00+05:30'), 'Asia/Kolkata', 'EEE')}`)}${box('Plates', t.plates, t.plates ? 'avg ' + money(t.total / Math.max(1, t.plates - t.freePlates)) + ' / plate' : '')}${box('Cash', money(t.cash))}${box('UPI', money(t.upi))}</tr></table>`;
  if (pl) h += plHtml(pl, plm, { C, td, th, h2, box, money, R });
  h += h2(flags.length ? `Needs a look (${flags.length})` : 'Needs a look');
  h += flags.length ? `<ul style="margin:0;padding-left:20px">${flags.map(f => `<li style="margin:4px 0;font-size:14px">${f}</li>`).join('')}</ul>` : `<p style="margin:0;font-size:14px;color:${C.basil};font-weight:700">✓ All clear: every cart closed, cash and UPI match.</p>`;
  h += h2('By partner');
  h += rowsP.length ? `<table style="width:100%;border-collapse:collapse"><tr>${th('Partner')}${th('Plates', R)}${th('Cash', R)}${th('UPI', R)}${th('Close', R)}</tr>${rowsP.map(x => `<tr>${td(`<b>${x.name}</b>${x.cart ? `<br><span style="color:${C.soft};font-size:12px">${x.cart}</span>` : ''}`)}${td(x.t.plates, R)}${td(money(x.t.cash), R)}${td(money(x.t.upi), R)}${td(!x.closed ? `<span style="color:${C.chili};font-weight:700">Not closed</span>` : x.diff === 0 ? `<span style="color:${C.basil};font-weight:700">✓ Matches</span><br><span style="font-size:12px;color:${C.soft}">handed ${money(x.handed)}</span>` : `<span style="color:${C.chili};font-weight:700">${money(Math.abs(x.diff))} ${x.diff < 0 ? 'short' : 'over'}</span>`, R)}</tr>`).join('')}</table>` : `<p style="font-size:14px;color:${C.soft}">No sales recorded.</p>`;
  if (pre.plates || pre.total) h += `<p style="font-size:14px;margin:10px 0 0">Website pre-orders (UPI, not in any pouch): <b>${pre.plates}</b> plates · <b>${money(pre.total)}</b></p>`;
  h += h2('By combo');
  const il = Object.keys(items).sort((a, b) => items[b].plates - items[a].plates);
  h += il.length ? `<table style="width:100%;border-collapse:collapse"><tr>${th('Combo')}${th('Full', R)}${th('Half', R)}${th('Sales', R)}</tr>${il.map(k => `<tr>${td(k)}${td(items[k].full, R)}${td(items[k].half || '–', R)}${td(money(items[k].total), R)}</tr>`).join('')}</table>` : '';
  const el = Object.keys(extrasBy);
  if (el.length) h += `<p style="font-size:14px;margin:10px 0 0">Extras: ${el.map(k => `${k} × <b>${extrasBy[k].qty}</b> (${money(extrasBy[k].total)})`).join(' · ')}</p>`;
  if (anyLeft) h += `<p style="font-size:14px;margin:10px 0 0">Plates left over at close: <b>${leftTotal}</b>${t.plates ? ` (${Math.round(leftTotal * 100 / (t.plates + leftTotal))}% of what was cooked)` : ''}</p>`;
  if (club) { h += h2('Pedal Club'); h += `<table role="presentation" style="width:100%;border-collapse:separate;border-spacing:8px;margin:0 -8px"><tr>${box('Stamps given', club.stamps)}${box('New members', club.newMembers)}${box('Free meals', club.free)}${box('Bills sent', club.bills)}</tr></table>`; }
  h += h2('Last 7 days');
  const max = Math.max(1, ...week.map(w => w.total));
  h += `<table style="width:100%;border-collapse:collapse">${week.map(w => `<tr>${td(Utilities.formatDate(new Date(w.k + 'T12:00:00+05:30'), 'Asia/Kolkata', 'EEE d'), 'width:70px;' + (w.k === day ? 'font-weight:700' : ''))}<td style="padding:6px 10px;border-bottom:1px solid ${C.line}"><div style="height:14px;border-radius:7px;background:${w.k === day ? C.brand : '#E3AD57'};width:${Math.max(2, Math.round(w.total * 100 / max))}%"></div></td>${td(money(w.total), R + ';width:90px')}${td(w.plates + ' pl', R + ';width:60px;color:' + C.soft)}</tr>`).join('')}</table>`;
  h += `<p style="margin:26px 0 0;font-size:12px;color:${C.soft}">Sent automatically every night at about 1 am from the Pedal Plate sales Sheet. Recipients and on/off: Settings tab (report_emails, report_on).</p></div>`;

  const text = [subject, '', 'Needs a look:', ...(flags.length ? flags.map(f => '- ' + f) : ['- All clear']), '',
    ...rowsP.map(x => `${x.name}: ${x.t.plates} plates, cash ${money(x.t.cash)}, UPI ${money(x.t.upi)}, ${!x.closed ? 'NOT CLOSED' : x.diff === 0 ? 'matches' : money(Math.abs(x.diff)) + (x.diff < 0 ? ' short' : ' over')}`)].join('\n');
  const wa = [`*Pedal Plate · ${nice(day)}*`,
    `Sales ${money(t.total)} · ${t.plates} plates${ch == null ? '' : ` (${ch >= 0 ? '+' : ''}${ch}% vs last week)`}`,
    `Cash ${money(t.cash)} · UPI ${money(t.upi)}`, ...(t.extras ? [`Extras: ${t.extras} (${money(t.extrasTotal)})`] : []),
    ...(pl ? [`Spent ${money(pl.spent)} · Gross ${pl.gross < 0 ? '−' : '+'}${money(Math.abs(pl.gross))} · Net ${pl.net < 0 ? '−' : '+'}${money(Math.abs(pl.net))}`] : []), '',
    flags.length ? '*Needs a look:*' : '✅ All clear', ...flags.map(f => '• ' + f), '',
    ...rowsP.map(x => `${x.name}: ${x.t.plates} pl, ${!x.closed ? 'not closed' : x.diff === 0 ? 'cash ok' : money(Math.abs(x.diff)) + (x.diff < 0 ? ' short' : ' over')}`),
    ...(club ? ['', `Pedal Club: ${club.stamps} stamps · ${club.newMembers} new · ${club.free} free meals`] : []),
    '', 'Full report in your email.'].join('\n');
  return { subject, html: h, text, whatsapp: wa, flags, totals: t, pl };
}

// The email's profit section: the day's P&L, spend by category (today and month so far), month boxes.
function plHtml(pl, plm, k) {
  const { C, td, th, h2, box, money, R } = k;
  const sg = n => (n < 0 ? '− ' : '+ ') + money(Math.abs(n));
  const minus = n => n ? '− ' + money(n) : '–';
  const groups = [['food', 'Food cost'], ['operating', 'Operating'], ['onetime', 'One-time purchases']];
  let h = h2('Profit &amp; loss');
  h += `<table style="width:100%;border-collapse:collapse"><tr>${td('<b>Sales</b>')}${td('<b>' + money(pl.sales) + '</b>', R)}</tr>`;
  h += `<tr>${td('Food cost')}${td(minus(pl.food), R)}</tr>`;
  h += `<tr style="background:${C.cream}">${td(`<b>Gross P&amp;L</b>${pl.gross_margin != null ? ` · ${pl.gross_margin}% margin` : ''}`)}${td('<b>' + sg(pl.gross) + '</b>', R)}</tr>`;
  h += `<tr>${td('Operating cost' + (pl.partner_pay ? ` <span style="color:${C.soft};font-size:12px">(incl. partner pay ${money(pl.partner_pay)})</span>` : ''))}${td(minus(pl.operating), R)}</tr>`;
  h += `<tr style="background:${pl.net < 0 ? '#F6DEDA' : '#E3EFE2'}">${td(`<b>Net P&amp;L</b>${pl.net_margin != null ? ` · ${pl.net_margin}% margin` : ''}`, 'font-size:15px')}${td('<b>' + sg(pl.net) + '</b>', R + ';font-size:15px;color:' + (pl.net < 0 ? C.chili : C.basil))}</tr></table>`;
  const notes = [];
  if (pl.plates && pl.food) notes.push(`Food cost per plate: <b>${money(pl.food / pl.plates)}</b> (${pl.plates} plates)`);
  if (pl.onetime) notes.push(`One-time purchases ${money(pl.onetime)} (utensils, equipment) are not taken out of the P&amp;L.`);
  if (notes.length) h += `<p style="font-size:13px;color:${C.soft};margin:8px 0 0">${notes.join('<br>')}</p>`;
  h += h2('Spend by category');
  const mByCat = {}; plm.categories.forEach(c => mByCat[c.category] = c.amount);
  h += `<table style="width:100%;border-collapse:collapse"><tr>${th('Category')}${th('Today', R)}${th(Utilities.formatDate(new Date(plm.from + 'T12:00:00+05:30'), 'Asia/Kolkata', 'MMM') + ' so far', R)}</tr>`;
  groups.forEach(([g, label]) => {
    const cs = pl.categories.filter(c => c.group === g);
    const tg = cs.reduce((n, c) => n + c.amount, 0), mg = cs.reduce((n, c) => n + (mByCat[c.category] || 0), 0);
    if (!tg && !mg && g === 'onetime') return;
    h += `<tr style="background:${g === 'food' ? '#F7EEDD' : '#F4F1EC'}">${td('<b>' + label + '</b>')}${td('<b>' + (tg ? money(tg) : '–') + '</b>', R)}${td('<b>' + (mg ? money(mg) : '–') + '</b>', R)}</tr>`;
    cs.forEach(c => { const m = mByCat[c.category] || 0; if (!c.amount && !m) return; h += `<tr>${td(c.category, 'padding-left:22px')}${td(c.amount ? money(c.amount) : '–', R)}${td(m ? money(m) : '–', R)}</tr>`; });
  });
  h += `<tr>${td('<b>Total spent</b>' + (plm.partner_pay ? ` <span style="color:${C.soft};font-size:12px">(incl. partner pay)</span>` : ''), 'border-top:2px solid ' + C.ink)}${td('<b>' + money(pl.food + pl.operating + pl.onetime) + '</b>', R + ';border-top:2px solid ' + C.ink)}${td('<b>' + money(plm.food + plm.operating + plm.onetime) + '</b>', R + ';border-top:2px solid ' + C.ink)}</tr></table>`;
  h += `<table role="presentation" style="width:100%;border-collapse:separate;border-spacing:8px;margin:10px -8px 0"><tr>${box('Sales, month', money(plm.sales))}${box('Spent, month', money(plm.food + plm.operating + plm.onetime))}${box('Gross P&amp;L', sg(plm.gross))}${box('Net P&amp;L', sg(plm.net))}</tr></table>`;
  h += `<p style="font-size:12px;color:${C.soft};margin:6px 0 0">Every expense: Expenses tab. Day by day: DailyPL tab in the Sheet.</p>`;
  return h;
}

/* ----- Pre-booking (pedalplate.in/prebook) -----
 * Customers book on the website (no login), pay with any UPI app and upload the payment screenshot.
 *  - Price is worked out here, never trusted from the page: prebook_price a plate, and the offer in Settings.
 *  - The booking link (/prebook#b=<token>) is the customer's key. The token is long and random; booking IDs
 *    (PP-4821) are not secret and open nothing on their own.
 *  - The screenshot is saved in a private Drive folder and read with Drive's free OCR. Checks: UTR found and
 *    never used before, picture never seen before, amount, paid to our UPI ID or name, status Successful,
 *    date and time after the booking. All pass and amount <= prebook_auto_max: confirmed straight away
 *    (at most one auto-confirm a day for a number with no earlier collected booking). Otherwise a founder
 *    checks it. Pending, failed or reused screenshots are turned down.
 *  - A screenshot can be faked, so founders tick each booking against the UPI app before pickup (Verify).
 *  - Confirmed = one UPI row in Sales on the payment day (partner "Website", order_type preorder,
 *    sale_id PB-<booking>), so the day's UPI check matches the bank. Not received voids it; a refund is a
 *    minus row on the refund day. Pre-orders are never in a partner's cash or UPI pouch. No club stamps.
 *  - Riders see today's pick-ups (first name, last 4 digits of the phone) and hand them over.
 *    Founders see everything, the screenshot and the full number.
 */
const PREBOOK_SLOTS = {
  lunch: { label: 'Lunch', place: 'Court Compound', where: 'Near the Sanskriti Metro ticket counter', hours: '1–3 pm' },
  eve:   { label: 'Evening', place: 'Badamtala', where: 'Near the Bata showroom, opposite City Tower', hours: '6:30–10 pm' },
};
const PB_PAID = { checking: 1, confirmed: 1, verified: 1, collected: 1 };       // count towards the kitchen
const PB_HOLD_MINUTES = 60;                                                     // an unpaid booking holds its plates this long
const PB_STATUS_TEXT = { awaiting: 'Waiting for payment', checking: 'Payment being checked', confirmed: 'Confirmed', verified: 'Confirmed',
  collected: 'Collected', not_received: 'Payment not received', cancelled: 'Cancelled', refunded: 'Refunded' };

// The exact QR text from the owner's UPI app, used only if it pays prebook_upi (a typo must never send money elsewhere).
function pbQr() {
  const q = String(setting('prebook_qr', '')).trim(), upi = String(setting('prebook_upi', '')).trim().toLowerCase();
  if (!q || q.length > 400 || !/^upi:\/\/pay\?/i.test(q) || /[\s<>"']/.test(q)) return '';
  const m = q.match(/[?&]pa=([^&]*)/i); let pa = '';
  try { pa = m ? decodeURIComponent(m[1]).trim().toLowerCase() : ''; } catch (e) { return ''; }
  return pa && pa === upi ? q : '';
}
function pbSettings() {
  const n = (k, d) => { const v = Number(setting(k, d)); return isFinite(v) ? v : d; };
  return {
    on: truthy(setting('prebook_on', 'yes')) && !!String(setting('prebook_upi', '')).trim(),
    item: String(setting('prebook_item', 'Protein Plate')), itemId: String(setting('prebook_item_id', 'PROTEIN')),
    note: String(setting('prebook_item_note', 'Chicken salad bowl')),
    price: n('prebook_price', 99), cutoff: Math.max(0, Math.min(23, n('prebook_cutoff_hour', 22))),
    eveCutoff: Math.max(0, Math.min(17, n('prebook_eve_cutoff_hour', 12))),
    days: Math.max(1, Math.min(30, n('prebook_days', 7))), maxPlates: Math.max(1, Math.min(200, n('prebook_max_plates', 30))),
    closedDays: String(setting('prebook_closed_days', 'Sun')).split(/[,\s]+/).filter(Boolean).map(s => s.slice(0, 3).toLowerCase()),
    closedDates: String(setting('prebook_closed_dates', '')).split(/[,\s]+/).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)),
    cap: n('prebook_slot_cap', 0),
    offer: { pct: Math.max(0, Math.min(90, n('prebook_offer_pct', 0))), minPlates: n('prebook_offer_min_plates', 1), minBill: n('prebook_offer_min_bill', 0),
      till: String(setting('prebook_offer_till', '')).slice(0, 10), name: String(setting('prebook_offer_name', 'Inaugural offer')) },
    upi: String(setting('prebook_upi', '')).trim(), payee: String(setting('prebook_payee', '')).trim(), qr: pbQr(),
    autoMax: n('prebook_auto_max', 1000), keepDays: Math.max(7, n('prebook_keep_days', 90)),
    notify: String(setting('prebook_notify_emails', setting('report_emails', ''))).split(/[,;\s]+/).filter(x => /@/.test(x)).join(','),
  };
}

// Text typed by customers: no control characters, no leading characters that make Sheets read a formula.
function cleanText(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[=+\-@\s]+/, '').slice(0, max); }
function cleanEmail(v) {
  const e = String(v == null ? '' : v).trim().toLowerCase();
  if (!e) return '';
  return e.length <= 120 && /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(e) ? e : null;
}
function htmlEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function rateCheck(key, max, seconds, msg) {
  const c = CacheService.getScriptCache(), n = Number(c.get(key) || 0);
  if (n >= max) fail(msg || 'Too many tries. Please wait a few minutes and try again.');
  c.put(key, String(n + 1), seconds);
}
function dayName(k) { return DAY_NAMES[new Date(k + 'T12:00:00Z').getUTCDay()]; }
function niceDay(k) { return Utilities.formatDate(new Date(k + 'T12:00:00+05:30'), 'Asia/Kolkata', 'EEE, d MMM'); }
function nowHour() { return Number(Utilities.formatDate(new Date(), tz(), 'H')); }
function hourText(h) { return h === 0 ? '12 midnight' : h === 12 ? '12 noon' : h > 12 ? (h - 12) + ' PM' : h + ' AM'; }

// Each cart has its own booking deadline: lunch the night before (the kitchen preps in the morning),
// evening by noon on the day itself. before = days before pickup, hour = deadline hour (IST) on that day.
function pbCutoffs(P) {
  return { lunch: { before: 1, hour: P.cutoff }, eve: { before: 0, hour: P.eveCutoff } };
}
function pbBookBy(c) { return 'Book by ' + hourText(c.hour) + (c.before ? ' the day before' : ' the same day'); }

function pbPrice(P, plates, date) {
  const sub = plates * P.price, o = P.offer;
  const offer = o.pct > 0 && plates >= o.minPlates && sub >= o.minBill && (!o.till || date <= o.till);
  const discount = offer ? Math.round(sub * o.pct / 100) : 0;
  return { subtotal: sub, discount, amount: sub - discount, offer };
}

// Pick-up days the page can offer: today (only if a cart is still open for it) and the next days, closed days skipped.
// A day is ok while at least one cart can still be booked; open says which carts.
function pbDates(P, counts) {
  const today = dateKey(new Date()), hour = nowHour(), C = pbCutoffs(P), out = [];
  for (let i = 0; i <= P.days; i++) {
    const k = addDaysKey(today, i), dn = dayName(k);
    let why = '';
    if (P.closedDays.indexOf(dn.toLowerCase()) >= 0) why = 'Closed';
    else if (P.closedDates.indexOf(k) >= 0) why = 'Closed';
    const slots = {}, open = {};
    Object.keys(PREBOOK_SLOTS).forEach(s => {
      const used = (counts[k + '|' + s] || 0), c = C[s] || { before: 1, hour: P.cutoff };
      slots[s] = P.cap > 0 ? Math.max(0, P.cap - used) : null;
      open[s] = !why && (i > c.before || (i === c.before && hour < c.hour));
    });
    if (!why && !Object.keys(open).some(s => open[s])) why = 'Booking closed';
    if (i === 0 && why) continue;                          // today is offered only while a cart is open
    out.push({ date: k, day: dn, ok: !why, why, left: slots, open });
  }
  return out;
}
function pbCounts(list) {
  const c = {}, now = Date.now();
  list.forEach(b => {
    const held = PB_PAID[b.status] || (b.status === 'awaiting' && now - new Date(b.created_at).getTime() < PB_HOLD_MINUTES * 60e3);
    if (held) c[b.pickup_date + '|' + b.slot] = (c[b.pickup_date + '|' + b.slot] || 0) + (Number(b.plates) || 0);
  });
  return c;
}
function pbRecent(days) { return rowsSince('Preorders', 'created_at', addDaysKey(dateKey(new Date()), -(days || 45))).map(pbNorm); }
function pbNorm(b) { return Object.assign(b, { booking_id: String(b.booking_id), phone: normPhone(b.phone) || String(b.phone || ''), utr: String(b.utr || ''), token: String(b.token || ''), pickup_date: String(b.pickup_date || '').slice(0, 10), plates: Number(b.plates) || 0, amount: Number(b.amount) || 0 }); }
function pbByToken(t) {
  if (!/^[a-f0-9]{40}$/.test(String(t || ''))) return null;
  const hit = findRows('Preorders', 'token', v => String(v) === t, 1)[0];
  return hit ? pbNorm(hit) : null;
}
function pbById(id) {
  const hit = findRows('Preorders', 'booking_id', v => String(v) === String(id), 1)[0];
  return hit ? pbNorm(hit) : null;
}
function pbSet(b, changes) { changes.updated_at = new Date().toISOString(); setCells('Preorders', b._row, changes); Object.assign(b, changes); }

// What the customer's own page may see.
function pbPublic(b, P) {
  const s = PREBOOK_SLOTS[b.slot] || {};
  let checks = []; try { checks = b.checks ? JSON.parse(b.checks).list || [] : []; } catch (e) {}
  const out = { id: b.booking_id, name: b.name, phone: maskPhone(b.phone), email: b.email ? b.email.replace(/^(.).*(@.*)$/, '$1•••$2') : '',
    pickup_date: b.pickup_date, pickup_label: niceDay(b.pickup_date), slot: b.slot, slot_info: s, item: P.item, plates: b.plates,
    subtotal: Number(b.subtotal) || 0, discount: Number(b.discount) || 0, amount: b.amount, status: b.status, status_text: PB_STATUS_TEXT[b.status] || b.status,
    utr_last4: b.utr ? b.utr.slice(-4) : '', last_error: b.status === 'awaiting' ? String(b.note || '') : '', checks, uploads: Number(b.uploads) || 0 };
  if (b.status === 'awaiting' || b.status === 'checking') out.pay = { upi: P.upi, name: 'Pedal Plate', amount: b.amount, note: b.booking_id, qr: P.qr };
  return out;
}

function prebookInfo() {
  const P = pbSettings();
  const counts = P.cap > 0 ? pbCounts(pbRecent(P.days + 2)) : {};
  const C = pbCutoffs(P), slots = {};
  Object.keys(PREBOOK_SLOTS).forEach(s => { slots[s] = Object.assign({}, PREBOOK_SLOTS[s], { book_by: pbBookBy(C[s]) }); });
  return { open: P.on, club: clubRules().on, item: P.item, note: P.note, price: P.price, cutoff_hour: P.cutoff, eve_cutoff_hour: P.eveCutoff, max_plates: P.maxPlates,
    offer: P.offer.pct > 0 && (!P.offer.till || P.offer.till >= dateKey(new Date())) ? P.offer : null,
    slots, dates: pbDates(P, counts), today: dateKey(new Date()) };
}

function prebookCreate(req) {
  const P = pbSettings();
  if (!P.on) fail('Online pre-booking is closed right now. Call or WhatsApp +91 76991 49899 to book.');
  if (String(req.website || '') !== '') fail('Something went wrong. Try again.');   // hidden field: filled only by bots
  const cid = String(req.cid || '');
  if (!/^[a-z0-9-]{16,40}$/i.test(cid)) fail('Something went wrong. Reload the page and try again.');
  const name = cleanText(req.name, 40);
  if (name.length < 2) fail('Type your name.');
  const phone = normPhone(req.phone);
  if (!phone) fail('Type your 10-digit mobile number.');
  const email = cleanEmail(req.email);
  if (email === null) fail('That email address looks wrong. Fix it or leave it empty.');
  if (req.consent !== true) fail('Tick the box so we can save your booking.');
  const slot = String(req.slot || '');
  if (!PREBOOK_SLOTS[slot]) fail('Choose a pickup cart.');
  const plates = Math.round(Number(req.plates));
  if (!(plates >= 1 && plates <= P.maxPlates)) fail(plates > P.maxPlates ? 'For more than ' + P.maxPlates + ' plates, call us on +91 76991 49899.' : 'Choose how many plates.');
  const date = String(req.date || '');
  rateCheck('pb_new', 150, 3600, 'Lots of bookings right now. Please try again in a few minutes.');
  rateCheck('pb_ph_' + phone, 8, 86400, 'Too many bookings from this number today. Call or WhatsApp +91 76991 49899.');
  let out = null;
  withLock(() => {
    const recent = pbRecent(P.days + 2);
    const again = recent.find(b => b.cid === cid);
    if (again) { out = { booking: pbPublic(again, P), token: again.token }; return; }   // the same tap sent twice
    const day = pbDates(P, pbCounts(recent)).find(d => d.date === date);
    if (!day || !day.ok) fail((day ? day.why === 'Booking closed' : date === dateKey(new Date()) && P.closedDays.indexOf(dayName(date).toLowerCase()) < 0) ? 'Booking for ' + niceDay(date) + ' has closed. Choose another day.' : 'Choose an open pickup day.');
    if (!day.open[slot]) { const c = pbCutoffs(P)[slot]; fail(PREBOOK_SLOTS[slot].label + ' booking for ' + niceDay(date) + ' closed at ' + hourText(c.hour) + (c.before ? ' the day before' : '') + '. Choose ' + (slot === 'lunch' ? 'Evening' : 'Lunch') + ' or another day.'); }
    const left = day.left[slot];
    if (left != null && left < plates) fail(left ? 'Only ' + left + ' plate' + (left > 1 ? 's' : '') + ' left for that pickup. Choose fewer plates or another day.' : 'That pickup is full. Choose another day or cart.');
    const used = new Set(rowsTail('Preorders', 5000).map(b => String(b.booking_id)));
    let id = ''; for (let i = 0; i < 40 && (!id || used.has(id)); i++) id = 'PP-' + (i < 30 ? 1000 + Math.floor(Math.random() * 9000) : 10000 + Math.floor(Math.random() * 90000));
    if (used.has(id)) fail('Something went wrong. Try again.');
    const pr = pbPrice(P, plates, date), now = new Date().toISOString();
    const b = { booking_id: id, created_at: now, cid, name, phone, email: email || '', pickup_date: date, slot, plates, unit_price: P.price,
      subtotal: pr.subtotal, discount: pr.discount, amount: pr.amount, status: 'awaiting', token: newToken(), utr: '', img_hash: '', shot_id: '',
      paid_app: '', checks: '', auto: '', uploads: 0, uploaded_at: '', paid_day: '', confirmed_at: '', confirmed_by: '', verified_at: '', verified_by: '',
      collected_at: '', collected_by: '', sale_id: '', note: '', updated_at: now, club: req.club === true ? 'yes' : '' };
    append('Preorders', b);
    out = { booking: pbPublic(b, P), token: b.token };
  });
  return out;
}

function prebookStatus(req) {
  rateCheck('pb_status', 3000, 3600, 'Busy right now. Try again in a minute.');
  const b = pbByToken(String(req.t || ''));
  if (!b) fail('We could not find this booking. Check the link, or call +91 76991 49899.');
  return { booking: pbPublic(b, pbSettings()) };
}

// Screenshot upload: save privately, read it, check it, decide.
function prebookUpload(req) {
  const P = pbSettings();
  rateCheck('pb_up', 200, 3600, 'Lots of uploads right now. Please try again in a few minutes.');
  const b = pbByToken(String(req.t || ''));
  if (!b) fail('We could not find this booking. Check the link, or call +91 76991 49899.');
  if (b.status !== 'awaiting' && b.status !== 'checking') return { result: b.status === 'not_received' ? 'rejected' : 'already', booking: pbPublic(b, P) };
  if ((Number(b.uploads) || 0) >= 6) fail('Too many uploads for this booking. Call or WhatsApp +91 76991 49899 with your booking ID.');
  const m = String(req.image || '').match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) fail('Upload the screenshot as a picture (JPG or PNG).');
  if (m[2].length > 4.2e6) fail('That picture is too big. Upload the screenshot itself, not a photo of the screen.');
  const bytes = Utilities.base64Decode(m[2]);
  const u = i => bytes[i] & 0xff;
  const kind = u(0) === 0x89 && u(1) === 0x50 && u(2) === 0x4e && u(3) === 0x47 ? 'png' : u(0) === 0xff && u(1) === 0xd8 && u(2) === 0xff ? 'jpeg'
    : u(0) === 0x52 && u(1) === 0x49 && u(2) === 0x46 && u(3) === 0x46 && u(8) === 0x57 && u(9) === 0x45 && u(10) === 0x42 && u(11) === 0x50 ? 'webp' : '';
  if (!kind || bytes.length < 2000) fail('Upload the screenshot as a picture (JPG or PNG).');
  const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(x => ('0' + (x & 0xff).toString(16)).slice(-2)).join('');
  const blob = Utilities.newBlob(bytes, 'image/' + kind, b.booking_id + '-' + ((Number(b.uploads) || 0) + 1) + '.' + (kind === 'jpeg' ? 'jpg' : kind));
  const usedPic = findRows('Preorders', 'img_hash', v => String(v) === hash, 2).map(pbNorm).filter(x => x.booking_id !== b.booking_id);
  let file = null; try { file = pbFolder().createFile(blob); } catch (e) { console.warn('prebook: could not save screenshot: ' + e); }
  const text = usedPic.length ? '' : ocrText(blob);
  const r = pbCheck(text, b, P);
  if (usedPic.length) r.reject = 'dup_pic';
  let outcome = '', note = '';
  withLock(() => {
    const cur = pbByToken(b.token);
    if (!cur || (cur.status !== 'awaiting' && cur.status !== 'checking')) { outcome = 'already'; return; }
    if (r.utr && findRows('Preorders', 'utr', v => String(v) === r.utr, 3).some(x => String(x.booking_id) !== cur.booking_id)) r.reject = 'dup_utr';
    const list = pbCheckList(r, P, cur);
    const base = { uploads: (Number(cur.uploads) || 0) + 1, uploaded_at: new Date().toISOString(), checks: JSON.stringify({ list, text: text.slice(0, 1500) }), paid_app: r.app };
    if (file) base.shot_id = file.getId();
    if (r.reject) {
      note = { dup_pic: 'This screenshot was already used for another booking.', dup_utr: 'This payment (UTR) was already used for another booking.',
        pending: 'This payment shows Pending.', failed: 'This payment shows Failed.' }[r.reject];
      pbSet(cur, Object.assign(base, { note, status: cur.status }));
      outcome = 'rejected'; Object.assign(b, cur); return;
    }
    Object.assign(base, { utr: r.utr, img_hash: hash, note: '' });
    const allOk = list.every(c => c.state === 'ok');
    const today = dateKey(new Date());
    const known = findRows('Preorders', 'phone', v => normPhone(v) === cur.phone, 50).map(pbNorm);
    const autoToday = known.filter(x => x.auto === 'yes' && String(x.confirmed_at).slice(0, 10) && dateKey(new Date(x.confirmed_at)) === today).length;
    const regular = known.some(x => x.status === 'collected');
    if (allOk && cur.amount <= P.autoMax && (regular || autoToday < 1)) {
      pbSet(cur, Object.assign(base, { status: 'confirmed', auto: 'yes', paid_day: today, confirmed_at: new Date().toISOString(), confirmed_by: 'Auto' }));
      pbSaleAdd(cur, P);
      outcome = 'confirmed';
    } else {
      const why = !r.read ? 'Screenshot could not be read automatically' : !allOk ? 'Check: ' + list.filter(c => c.state !== 'ok').map(c => c.label).join(', ') : cur.amount > P.autoMax ? 'Above ₹' + P.autoMax + ': checked by hand' : 'Second booking from a new number today';
      pbSet(cur, Object.assign(base, { status: 'checking', paid_day: today, note: why }));
      outcome = 'checking';
    }
    Object.assign(b, cur);
  });
  if (outcome === 'already') return { result: 'already', booking: pbPublic(pbByToken(b.token), P) };
  try { pbMailOwner(b, outcome, note, file, P); } catch (e) { console.warn('prebook: owner email failed: ' + e); }
  if (outcome === 'confirmed') try { pbMailCustomer(b, P); } catch (e) { console.warn('prebook: customer email failed: ' + e); }
  return { result: outcome, reason: note, booking: pbPublic(b, P) };
}

/* Reading the screenshot. Works on the text Drive's OCR gives back (Google Pay, PhonePe, Paytm, BHIM and others). */
const PB_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function pbParse(text) {
  const flat = String(text || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim(), low = flat.toLowerCase();
  const r = { read: flat.length > 20, app: '', utr: '', utrLabelled: false, amounts: [], status: '', date: '', time: '' };
  r.app = /google\s*pay|\bg\s?pay\b|google transaction id/.test(low) ? 'Google Pay' : /phone\s?pe/.test(low) ? 'PhonePe' : /paytm/.test(low) ? 'Paytm'
    : /\bbhim\b/.test(low) ? 'BHIM' : /amazon\s*pay/.test(low) ? 'Amazon Pay' : /\bcred\b/.test(low) ? 'CRED' : /mobikwik/.test(low) ? 'MobiKwik'
    : /super\.?money/.test(low) ? 'super.money' : /\bnavi\b/.test(low) ? 'Navi' : /whatsapp/.test(low) ? 'WhatsApp Pay' : '';
  const lab = flat.match(/(?:upi\s*(?:transaction|txn|ref(?:erence)?)\.?\s*(?:id|no|number)?|utr(?:\s*(?:no|number))?|\brrn\b|bank\s*ref(?:erence)?\.?\s*(?:no|number)?|upi\s*ref\.?\s*no)\.?\s*[:#\-]?\s*((?:\d ?){11}\d)(?!\d)/i);
  if (lab) { r.utr = lab[1].replace(/\D/g, ''); r.utrLabelled = true; }
  else {
    const all = (flat.match(/(?<![\d])\d{4} ?\d{4} ?\d{4}(?![\d])/g) || []).map(x => x.replace(/\D/g, '')).filter((x, i, a) => a.indexOf(x) === i);
    if (all.length === 1) r.utr = all[0];
  }
  const cur = /(?:₹|\brs\.?|\binr\b|`)\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)(?![\d])/gi; let mm;
  while ((mm = cur.exec(flat))) r.amounts.push(Number(mm[1].replace(/,/g, '')));
  r.status = /\b(failed|failure|declined|unsuccessful|reversed|cancelled)\b/.test(low) ? 'failed'
    : /\b(pending|processing|in progress|awaiting|under process)\b/.test(low) ? 'pending'
    : /\b(successful|success|completed|paid successfully|sent successfully|money sent|payment done|paid to|sent to)\b/.test(low) ? 'ok' : '';
  const d1 = low.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*,?\s*(\d{4})?/);
  const d2 = low.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\s+(\d{1,2}),?\s*(\d{4})?/);
  const d3 = low.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  let dd = 0, mo = 0, yy = 0;
  if (d1) { dd = +d1[1]; mo = PB_MONTHS[d1[2]]; yy = +(d1[3] || 0); } else if (d2) { dd = +d2[2]; mo = PB_MONTHS[d2[1]]; yy = +(d2[3] || 0); } else if (d3) { dd = +d3[1]; mo = +d3[2]; yy = +d3[3]; if (yy < 100) yy += 2000; }
  if (dd >= 1 && dd <= 31 && mo >= 1 && mo <= 12) r.date = { d: dd, m: mo, y: yy };
  const tm = low.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])\.?\s?m\b/) || low.match(/\b([01]?\d|2[0-3]):([0-5]\d)(?::\d{2})?\b/);
  if (tm) { let h = +tm[1]; if (tm[3]) { h = h % 12 + (tm[3] === 'p' ? 12 : 0); } if (h <= 23 && +tm[2] <= 59) r.time = ('0' + h).slice(-2) + ':' + tm[2]; }
  return r;
}
function alnum(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function pbCheck(text, b, P) {
  const r = pbParse(text), low = String(text || '').toLowerCase(), flat = alnum(text);
  r.reject = r.status === 'failed' ? 'failed' : r.status === 'pending' ? 'pending' : '';
  const A = b.amount, digits = String(A).split('').join(',?');
  const plain = new RegExp('(?<![\\d.,])' + digits + '(?:\\.0{1,2})?(?![\\d,]|\\.\\d)').test(text || '');
  r.amountState = r.amounts.indexOf(A) >= 0 ? 'ok' : r.amounts.length ? 'bad' : plain ? 'ok' : 'none';
  const idOk = P.upi && flat.indexOf(alnum(P.upi)) >= 0;
  const words = P.payee.toLowerCase().split(/\s+/).filter(w => w.length >= 3);
  const nameOk = words.length && words.every(w => low.indexOf(w) >= 0);
  r.payeeState = idOk || nameOk ? 'ok' : 'none';
  // When was it paid? The screenshot's own date (and time), else the UTR's date part (YDDDHH…).
  const created = new Date(b.created_at), now = new Date(), cKey = dateKey(created), tKey = dateKey(now);
  r.timeState = 'none'; r.timeText = '';
  if (r.date) {
    const y = r.date.y || Number(tKey.slice(0, 4));
    let k = y + '-' + ('0' + r.date.m).slice(-2) + '-' + ('0' + r.date.d).slice(-2);
    if (!r.date.y && k > tKey) k = (y - 1) + k.slice(4);
    r.timeText = niceDay(k) + (r.time ? ', ' + r.time : '');
    if (k < cKey || k > tKey) r.timeState = 'bad';
    else if (r.time && k === cKey && new Date(k + 'T' + r.time + ':00+05:30').getTime() < created.getTime() - 5 * 60e3) r.timeState = 'bad';
    else r.timeState = 'ok';
  }
  if (r.utr) {
    const doy = k => { const d = new Date(k + 'T12:00:00Z'); return Math.round((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1; };
    const fits = [];
    for (let k = addDaysKey(cKey, -1); k <= addDaysKey(tKey, 1); k = addDaysKey(k, 1)) fits.push(k.slice(3, 4) + ('00' + doy(k)).slice(-3));
    r.utrDateFits = fits.indexOf(r.utr.slice(0, 4)) >= 0 && Number(r.utr.slice(4, 6)) <= 23;
    if (r.timeState === 'none' && r.utrDateFits) { r.timeState = 'ok'; r.timeText = 'from UTR'; }
  }
  return r;
}
function pbCheckList(r, P, b) {
  const c = (label, state, detail) => ({ label, state, detail: detail || '' });
  return [
    c('Screenshot read', r.read ? (r.app ? 'ok' : 'warn') : 'warn', r.read ? (r.app || 'app not recognised') : 'could not read'),
    c('UTR found', r.utr ? 'ok' : 'warn', r.utr ? r.utr.replace(/(\d{4})(?=\d)/g, '$1 ') : 'not found'),
    c('UTR not used before', r.reject === 'dup_utr' ? 'bad' : r.utr ? 'ok' : 'warn', r.reject === 'dup_utr' ? 'used before' : ''),
    c('Picture not seen before', r.reject === 'dup_pic' ? 'bad' : 'ok', r.reject === 'dup_pic' ? 'used before' : ''),
    c('Amount matches', r.amountState === 'ok' ? 'ok' : 'warn', r.amountState === 'ok' ? '₹' + b.amount : r.amountState === 'bad' ? 'shows ₹' + r.amounts[0] : 'not readable'),
    c('Paid to Pedal Plate', r.payeeState === 'ok' ? 'ok' : 'warn', r.payeeState === 'ok' ? '' : 'not readable'),
    c('Status: Successful', r.status === 'ok' ? 'ok' : r.reject === 'pending' || r.reject === 'failed' ? 'bad' : 'warn', r.status === 'ok' ? '' : r.reject ? r.status : 'not readable'),
    c('Time fits the booking', r.timeState, r.timeState === 'bad' ? (r.timeText || '') + ' (before the booking)' : r.timeText),
  ].map(x => Object.assign(x, { state: x.state === 'none' ? 'warn' : x.state }));
}

// Drive's OCR: upload the picture as a Google Doc, read its text, delete the Doc for good.
// Needs the Drive API service added to the script (see SETUP.md). Any failure: '' (a founder checks by hand).
function ocrText(blob) {
  let id = '';
  const auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  try {
    const boundary = 'pp' + Utilities.getUuid().replace(/-/g, '');
    const meta = JSON.stringify({ name: 'ocr-' + blob.getName(), mimeType: 'application/vnd.google-apps.document', parents: [pbFolder().getId()] });
    const head = Utilities.newBlob('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta + '\r\n--' + boundary + '\r\nContent-Type: ' + blob.getContentType() + '\r\n\r\n').getBytes();
    const tail = Utilities.newBlob('\r\n--' + boundary + '--').getBytes();
    const res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=en&fields=id', {
      method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: head.concat(blob.getBytes(), tail), headers: auth, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { console.warn('OCR upload ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300)); return ''; }
    id = JSON.parse(res.getContentText()).id;
    const t = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '/export?mimeType=text%2Fplain', { headers: auth, muteHttpExceptions: true });
    return t.getResponseCode() === 200 ? t.getContentText().slice(0, 20000) : '';
  } catch (e) { console.warn('OCR failed: ' + e); return ''; }
  finally { if (id) try { UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id), { method: 'delete', headers: auth, muteHttpExceptions: true }); } catch (e) {} }
}
// Screenshots live in one private Drive folder of the Sheet owner. It is never shared.
function pbFolder() {
  const props = PropertiesService.getScriptProperties(), id = props.getProperty('prebook_folder');
  if (id) try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {}
  const f = DriveApp.createFolder('Pedal Plate pre-booking screenshots (private)');
  props.setProperty('prebook_folder', f.getId());
  return f;
}

// One UPI row in Sales on the payment day. sale_id PB-<booking>: added once, however many times it is confirmed.
function pbSaleAdd(b, P) {
  const id = 'PB-' + b.booking_id;
  const hit = findRows('Sales', 'sale_id', v => String(v) === id, 1)[0];
  if (hit) { if (hit.status === 'void') setCells('Sales', hit._row, { status: 'ok', void_by: '', void_at: '' }); }
  else append('Sales', { sale_id: id, created_at: new Date().toISOString(), date: b.paid_day || dateKey(new Date()), partner_id: 'WEB', partner_name: 'Website',
    cart_id: 'WEB', item_id: P.itemId, item_name: P.item, size: 'Full', price: Math.round(b.amount * 100 / Math.max(1, b.plates)) / 100, qty: b.plates,
    amount: b.amount, pay: 'UPI', source: 'website', status: 'ok', void_by: '', void_at: '', order_type: 'preorder', ref: b.booking_id, order_id: '' });
  if (b.sale_id !== id) pbSet(b, { sale_id: id });
}
function pbSaleVoid(b, by) {
  const hit = findRows('Sales', 'sale_id', v => String(v) === 'PB-' + b.booking_id, 1)[0];
  if (hit && hit.status !== 'void') setCells('Sales', hit._row, { status: 'void', void_by: by, void_at: new Date().toISOString() });
}

function pbMailCustomer(b, P) {
  if (!b.email) return;
  const s = PREBOOK_SLOTS[b.slot] || {}, link = clubRules().site + '/prebook#b=' + b.token;
  const lines = [['Booking ID', b.booking_id], ['Order', b.plates + ' × ' + P.item], ['Pickup', niceDay(b.pickup_date) + ', ' + s.hours],
    ['Cart', s.label + ' · ' + s.place + ' (' + s.where + ')'], ['Paid', '₹' + b.amount + ' by UPI']];
  const html = `<div style="font-family:Poppins,Segoe UI,Arial,sans-serif;color:#2B2620;max-width:520px;margin:0 auto">
    <div style="background:#2B2620;color:#FBF6EC;padding:16px 18px;border-radius:14px"><div style="color:#E3AD57;font-size:12px;letter-spacing:.08em;font-weight:700">PEDAL PLATE · PRE-BOOKING</div>
    <div style="font-size:22px;font-weight:800;margin-top:4px">Your booking is confirmed</div></div>
    <p style="font-size:15px">Hi ${htmlEsc(b.name.split(' ')[0])}, thank you! Show booking ID <b>${htmlEsc(b.booking_id)}</b> at the cart.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${lines.map(l => `<tr><td style="padding:8px 0;color:#6B5F51;border-bottom:1px solid #E8DCC6">${htmlEsc(l[0])}</td><td style="padding:8px 0;text-align:right;font-weight:600;border-bottom:1px solid #E8DCC6">${htmlEsc(l[1])}</td></tr>`).join('')}</table>
    <p style="font-size:14px"><a href="${htmlEsc(link)}" style="color:#96601A;font-weight:700">Open your booking</a></p>
    <p style="font-size:12px;color:#6B5F51">Questions? Call or WhatsApp +91 76991 49899 or +91 93305 34430.<br>www.pedalplate.in · FSSAI Reg. No. 22826159000575</p></div>`;
  const text = 'Your Pedal Plate booking is confirmed.\n\n' + lines.map(l => l[0] + ': ' + l[1]).join('\n') + '\n\nYour booking: ' + link + '\n\nCall or WhatsApp +91 76991 49899 or +91 93305 34430.\nFSSAI Reg. No. 22826159000575';
  MailApp.sendEmail({ to: b.email, subject: 'Pedal Plate booking ' + b.booking_id + ' confirmed · ' + niceDay(b.pickup_date), htmlBody: html, body: text, name: 'Pedal Plate', replyTo: 'pedalplate.food@gmail.com' });
}
function pbMailOwner(b, outcome, note, file, P) {
  if (!P.notify) return;
  const s = PREBOOK_SLOTS[b.slot] || {};
  let list = []; try { list = JSON.parse(b.checks).list; } catch (e) {}
  const head = { confirmed: 'Auto-confirmed', checking: 'To check', rejected: 'Turned down' }[outcome] || outcome;
  const text = [head + ': ' + b.booking_id + ' · ₹' + b.amount, b.name + ' · ' + b.phone + (b.email ? ' · ' + b.email : ''),
    b.plates + ' × ' + P.item + ' · ' + niceDay(b.pickup_date) + ' · ' + s.label + ', ' + s.place, 'UTR: ' + (b.utr || '—'), note ? 'Why: ' + note : (b.note ? 'Why: ' + b.note : ''), '',
    ...list.map(c => (c.state === 'ok' ? '✓ ' : c.state === 'bad' ? '✗ ' : '! ') + c.label + (c.detail ? ' (' + c.detail + ')' : '')), '',
    outcome === 'rejected' ? 'Nothing to do unless the customer calls.' : 'Before pickup, match this UTR and amount in your UPI app (sales app > Pre-orders).'].join('\n');
  const opts = { to: P.notify, subject: 'Pre-booking ' + b.booking_id + ' · ' + head + ' · ₹' + b.amount, body: text, name: 'Pedal Plate pre-booking' };
  if (file) try { if (file.getSize() < 5e6) opts.attachments = [file.getBlob()]; } catch (e) {}
  MailApp.sendEmail(opts);
}

/* --- in the sales app --- */
function pbView(b, founder, P) {
  let checks = []; try { checks = b.checks ? JSON.parse(b.checks).list || [] : []; } catch (e) {}
  const v = { id: b.booking_id, name: founder ? b.name : b.name.split(' ')[0], phone: founder ? b.phone : maskPhone(b.phone), plates: b.plates, amount: b.amount,
    pickup_date: b.pickup_date, slot: b.slot, status: b.status, auto: b.auto === 'yes', collected_by: b.collected_by || '', collected_at: b.collected_at || '' };
  if (founder) Object.assign(v, { email: b.email, created_at: b.created_at, uploaded_at: b.uploaded_at, paid_day: b.paid_day, utr: b.utr, app: b.paid_app,
    checks, note: b.note, shot: !!b.shot_id, confirmed_by: b.confirmed_by, verified_by: b.verified_by, discount: Number(b.discount) || 0 });
  return v;
}
function preList(req, s) {
  const P = pbSettings(), founder = s.partner.role === 'founder', today = dateKey(new Date()), tom = addDaysKey(today, 1);
  const all = pbRecent(founder ? 60 : P.days + 3);
  const kitchen = {}; [today, tom].forEach(d => Object.keys(PREBOOK_SLOTS).forEach(sl => kitchen[d + '|' + sl] = 0));
  all.filter(b => PB_PAID[b.status] && kitchen[b.pickup_date + '|' + b.slot] != null).forEach(b => kitchen[b.pickup_date + '|' + b.slot] += b.plates);
  const list = founder ? all.filter(b => b.status !== 'awaiting' || Date.now() - new Date(b.created_at).getTime() < 2 * 864e5)
    : all.filter(b => b.pickup_date === today && (PB_PAID[b.status] || b.status === 'not_received'));
  return { today, tomorrow: tom, kitchen, slots: PREBOOK_SLOTS, item: P.item, list: list.reverse().map(b => pbView(b, founder, P)) };
}
function preShot(req) {
  const b = pbById(req.id); if (!b || !b.shot_id) fail('No screenshot for this booking.');
  const blob = DriveApp.getFileById(b.shot_id).getBlob();
  return { image: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}
// Pedal Club stamps for a handed-over pre-order: same rules as the cart (one per plate, the daily cap,
// club_on, holds). A number already in the Club always gets them; a new card only if the customer ticked
// "Add my stamps to a Pedal Club card" when booking. The sale row PB-<id> is what the stamps hang on,
// so a refund or "not received" takes them back (clubAfterVoid). Never blocks the hand-over.
function pbClubStamp(b, s, today) {
  try {
    const R = clubRules(), phone = normPhone(b.phone);
    if (!R.on || !phone) return { given: 0, why: R.on ? 'no_phone' : 'off' };
    const D = clubLoadRecent(R, today, byPhone(phone));
    let c = findCustomer(D, phone), isNew = false;
    if (!c) {
      if (String(b.club) !== 'yes') return { given: 0, why: 'not_member' };
      c = { customer_id: newId('CU'), phone, name: String(b.name || '').trim().slice(0, 40), card_token: newToken(), consent_at: b.created_at, consent_by: 'pre-booking ' + b.booking_id,
        created_at: new Date().toISOString(), blocked: '', blocked_by: '', deleted_at: '', flag_ok: '', verified: 'yes' };
      append('Customers', c); D.customers.push(c); isNew = true;
    }
    if (truthy(c.blocked)) return { given: 0, why: 'blocked' };
    const sid = 'PB-' + b.booking_id;
    if (D.stamps.some(x => x.sale_id === sid && x.status !== 'void')) return { given: 0, why: 'already' };
    const plates = Math.max(1, Number(b.plates) || 1), card0 = customerCard(c, D, R, today), allowed = Math.max(0, Math.min(plates, card0.capLeft));
    const units = []; for (let i = 0; i < allowed; i++) units.push({ sale_id: sid, size: 'Full' });
    const r = units.length ? addStamps(c, D, R, today, units, s.partner.partner_id, s.partner.name, 'WEB') : { given: 0, newPass: false };
    confirmCard(c);
    const card = customerCard(c, D, R, today);
    return { given: r.given, cap: plates - allowed, isNew, need: R.stamps, stamps: card.active ? card.active.stamps : 0, ready: card.ready.length,
      name: String(c.name || b.name || '').split(' ')[0], link: R.site + '/club#' + c.card_token, wa_phone: '91' + c.phone };
  } catch (e) { console.error('prebook club stamp: ' + (e && e.stack || e)); return { given: 0, why: 'error' }; }
}
function preAct(req, s) {
  const P = pbSettings(), founder = s.partner.role === 'founder', what = String(req.what || ''), by = s.partner.name;
  const allowed = { handover: 1 }; if (founder) Object.assign(allowed, { confirm: 1, verify: 1, notreceived: 1, cancel: 1, refund: 1 });
  if (!allowed[what]) fail('Only founders can do this.');
  let b = null, log = '', mail = false, club = null;
  withLock(() => {
    b = pbById(req.id); if (!b) fail('Booking not found.');
    const st = b.status, now = new Date().toISOString(), today = dateKey(new Date());
    if (what === 'handover') {
      if (st === 'collected') return;
      if (st === 'not_received') fail("Payment not received. Don't hand over. Call a founder.");
      if (st === 'checking' || st === 'awaiting') fail('Payment is still being checked. Call a founder before handing over.');
      if (st !== 'confirmed' && st !== 'verified') fail('This booking is ' + (PB_STATUS_TEXT[st] || st).toLowerCase() + '.');
      if (!founder && b.pickup_date !== today) fail('This booking is for ' + niceDay(b.pickup_date) + '.');
      pbSet(b, { status: 'collected', collected_at: now, collected_by: by }); log = 'handed over';
      club = pbClubStamp(b, s, today);
    } else if (what === 'confirm') {     // the founder found the money in the UPI app
      if (['checking', 'awaiting', 'not_received'].indexOf(st) < 0) fail('This booking is already ' + (PB_STATUS_TEXT[st] || st).toLowerCase() + '.');
      pbSet(b, { status: 'verified', paid_day: b.paid_day || today, confirmed_at: now, confirmed_by: by, verified_at: now, verified_by: by, note: '' });
      pbSaleAdd(b, P); log = 'payment received'; mail = true;
    } else if (what === 'verify') {
      if (st !== 'confirmed') fail('Only confirmed bookings need verifying.');
      pbSet(b, { status: 'verified', verified_at: now, verified_by: by }); log = 'verified in UPI app';
    } else if (what === 'notreceived') {
      if (['checking', 'confirmed', 'verified', 'awaiting'].indexOf(st) < 0) fail('This booking is ' + (PB_STATUS_TEXT[st] || st).toLowerCase() + '.');
      pbSaleVoid(b, by); if (st === 'collected') clubAfterVoid('PB-' + b.booking_id, '', by);
      pbSet(b, { status: 'not_received', note: cleanText(req.reason, 120) || 'Payment not found in the UPI app' }); log = 'payment not received';
    } else if (what === 'cancel') {
      if (st !== 'awaiting' && st !== 'checking') fail('Paid bookings are refunded, not cancelled.');
      pbSet(b, { status: 'cancelled', note: cleanText(req.reason, 120) }); log = 'cancelled';
    } else if (what === 'refund') {
      if (['confirmed', 'verified', 'collected'].indexOf(st) < 0) fail('Only paid bookings can be refunded.');
      const rid = 'PBR-' + b.booking_id;
      if (!findRows('Sales', 'sale_id', v => String(v) === rid, 1).length) append('Sales', { sale_id: rid, created_at: now, date: today, partner_id: 'WEB', partner_name: 'Website',
        cart_id: 'WEB', item_id: P.itemId, item_name: P.item + ' (refund)', size: 'Full', price: -Math.round(b.amount * 100 / Math.max(1, b.plates)) / 100, qty: -b.plates,
        amount: -b.amount, pay: 'UPI', source: 'website', status: 'ok', void_by: '', void_at: '', order_type: 'preorder', ref: b.booking_id, order_id: '' });
      if (st === 'collected') clubAfterVoid('PB-' + b.booking_id, '', by);   // the plates were paid back, so their stamps go
      pbSet(b, { status: 'refunded', note: cleanText(req.reason, 120) || 'Refunded' }); log = 'refunded ₹' + b.amount;
    }
  });
  if (log) logAction(by, 'pre-order: ' + log, b.booking_id);
  if (mail) try { pbMailCustomer(b, P); } catch (e) { console.warn('prebook: customer email failed: ' + e); }
  return { booking: pbView(b, founder, P), club };
}

// Daily tidy-up (from the nightly report): screenshots are deleted prebook_keep_days after pickup.
function pbCleanup() {
  const P = pbSettings(), before = addDaysKey(dateKey(new Date()), -P.keepDays);
  const old = findRows('Preorders', 'shot_id', v => !!v, 500).map(pbNorm).filter(b => b.pickup_date && b.pickup_date < before);
  old.forEach(b => { try { DriveApp.getFileById(b.shot_id).setTrashed(true); } catch (e) {} setCells('Preorders', b._row, { shot_id: '', checks: '' }); });
  return old.length;
}
