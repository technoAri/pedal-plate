/* Pedal Plate pre-booking (pedalplate.in/prebook).
   Talks to the sales backend (sales/apps-script/Code.gs: prebookInfo, prebookCreate, prebookStatus, prebookUpload).
   The server works out every price and decides every status; this page only shows them.
   The booking link is /prebook#b=<token>. The part after # never leaves this phone except to the backend,
   and is not sent to analytics. /prebook#demo shows a sample booking with no real payment. */
(function () {
  'use strict';
  var API_URL = 'https://script.google.com/macros/s/AKfycbxOhUUFVpzZqXNz7d4bebHgEiE5m9sKTm_5mKFWmOg6huv_9IelbnmAOia34jJ6tfhQ/exec';
  var DEMO = !API_URL || location.hash === '#demo';
  var app = document.getElementById('app');
  var $ = function (s) { return app.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); };
  var rs = function (n) { return '₹' + Number(n || 0).toLocaleString('en-IN'); };
  var niceD = function (k) { return new Date(k + 'T12:00:00').toLocaleDateString('en-IN', {weekday: 'short', day: 'numeric', month: 'short'}); };
  var isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isMobile = isIOS || /Android/i.test(navigator.userAgent);

  /* ---------- analytics (same GA4 property as the homepage; no names, numbers or booking links) ---------- */
  var GA_ID = 'G-4W2S2TX318';
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag('js', new Date());
  gtag('config', GA_ID, {page_location: location.origin + location.pathname, page_title: 'Pre-book'});
  function track(name, params) { if (!DEMO) gtag('event', name, params || {}); }
  (function () {
    var load = function () { var sc = document.createElement('script'); sc.async = true; sc.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID; document.head.appendChild(sc); };
    var idle = window.requestIdleCallback || function (cb) { setTimeout(cb, 1500); };
    if (document.readyState === 'complete') idle(load); else window.addEventListener('load', function () { idle(load); });
  })();

  /* ---------- bookings remembered on this phone (links only) ---------- */
  var SAVED = 'pp_bookings';
  function saved() { try { var v = JSON.parse(localStorage.getItem(SAVED) || '[]'); return Array.isArray(v) ? v.filter(function (x) { return x && /^[a-f0-9]{40}$/.test(x.t); }) : []; } catch (e) { return []; } }
  function remember(t, b) {
    try {
      var list = saved().filter(function (x) { return x.t !== t; });
      list.unshift({t: t, id: String(b.id).slice(0, 12), date: String(b.pickup_date).slice(0, 10), plates: Number(b.plates) || 0});
      localStorage.setItem(SAVED, JSON.stringify(list.slice(0, 8)));
    } catch (e) {}
  }
  function forget(t) { try { localStorage.setItem(SAVED, JSON.stringify(saved().filter(function (x) { return x.t !== t; }))); } catch (e) {} }

  /* ---------- backend ---------- */
  function api(action, body, ms) {
    if (DEMO) return Demo(action, body);
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms || 30000) : 0;
    return fetch(API_URL, {method: 'POST', headers: {'Content-Type': 'text/plain;charset=utf-8'}, body: JSON.stringify(Object.assign({action: action}, body || {})), redirect: 'follow', credentials: 'omit', signal: ctl ? ctl.signal : undefined})
      .then(function (r) { return r.json(); })
      .then(function (j) { clearTimeout(timer); if (!j.ok) { var e = new Error(j.error || 'Something went wrong. Try again.'); e.server = true; throw e; } return j; })
      .catch(function (e) { clearTimeout(timer); if (e.server) throw e; throw new Error(navigator.onLine === false ? 'No internet. Try again when you are online.' : 'Could not reach Pedal Plate. Check your internet and try again.'); });
  }
  function newCid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }

  /* ---------- the booking form ---------- */
  var INFO = null, F = {date: '', slot: '', plates: 1, cid: newCid()};
  function price(n, date) {
    var sub = n * INFO.price, o = INFO.offer;
    var on = !!o && n >= o.minPlates && sub >= o.minBill && (!o.till || date <= o.till);
    var off = on ? Math.round(sub * o.pct / 100) : 0;
    return {sub: sub, off: off, tot: sub - off, on: on};
  }
  function steps(n) { return '<div class="steps" aria-hidden="true">' + [1, 2, 3].map(function (i) { return '<i class="' + (i <= n ? 'on' : '') + '"></i>'; }).join('') + '</div>'; }
  function fill() { if (INFO.price == null) return; document.querySelectorAll('[data-r=price]').forEach(function (e) { e.textContent = INFO.price; }); document.querySelectorAll('[data-r=item]').forEach(function (e) { e.textContent = INFO.item; }); }

  function form(msg) {
    if (!INFO.open) {
      app.innerHTML = '<div style="display:grid;gap:12px"><h1>Pre-book your ' + esc(INFO.item) + '</h1><p class="warnbox">Online pre-booking is closed right now. Call or WhatsApp <a href="tel:+917699149899">+91 76991 49899</a> to book.</p>' + mine() + '</div>';
      return;
    }
    var open = INFO.dates.filter(function (d) { return d.ok; });
    if (!F.date || !open.some(function (d) { return d.date === F.date; })) F.date = open.length ? open[0].date : '';
    var sday = INFO.dates.find(function (d) { return d.date === F.date; }), canSlot = function (k) { return !sday || !sday.open || sday.open[k] !== false; };
    if (!F.slot || !canSlot(F.slot)) F.slot = Object.keys(INFO.slots).filter(canSlot)[0] || Object.keys(INFO.slots)[0];
    var o = INFO.offer, p = F.date ? price(F.plates, F.date) : {sub: 0, off: 0, tot: 0, on: false};
    var offerHint = o ? o.minPlates + '+ plates' + (o.minBill > 0 ? ' (' + rs(o.minBill) + '+)' : '') + ': ' + o.pct + '% off' + (o.till ? ' till ' + new Date(o.till + 'T12:00:00').toLocaleDateString('en-IN', {day: 'numeric', month: 'short'}) : '') : '';
    var hr = function (h) { return h === 12 ? '12 noon' : h > 12 ? h - 12 + ' PM' : h + ' AM'; };
    var bookBy = Object.keys(INFO.slots).every(function (k) { return INFO.slots[k].book_by; })
      ? Object.keys(INFO.slots).map(function (k) { return INFO.slots[k].label.toLowerCase() + ': ' + INFO.slots[k].book_by.charAt(0).toLowerCase() + INFO.slots[k].book_by.slice(1); }).join(' · ')
      : 'book by ' + hr(INFO.cutoff_hour) + ' the day before';
    app.innerHTML = '<div style="display:grid;gap:14px">' + steps(1) +
      '<h1>Pre-book your ' + esc(INFO.item) + '</h1><p class="muted">' + esc(INFO.note) + ' · ' + rs(INFO.price) + ' a plate · ' + esc(bookBy) + '</p>' +
      mine() +
      '<form id="bf" novalidate>' +
      '<label for="nm">Your name<input type="text" id="nm" autocomplete="name" maxlength="40" required value="' + esc(F.name || '') + '"></label>' +
      '<label for="ph">Mobile number <small>(we confirm your booking on this)</small><input type="tel" id="ph" inputmode="numeric" autocomplete="tel" maxlength="14" placeholder="10-digit mobile" required value="' + esc(F.phone || '') + '"></label>' +
      '<label for="em">Email <small>(optional, for your confirmation)</small><input type="email" id="em" autocomplete="email" maxlength="120" placeholder="you@example.com" value="' + esc(F.email || '') + '"></label>' +
      '<div class="lbl" id="dl">Pickup day<div class="chips" role="group" aria-labelledby="dl">' + INFO.dates.map(function (d) {
        return '<button type="button" class="chip" data-date="' + esc(d.date) + '" aria-pressed="' + (d.date === F.date) + '"' + (d.ok ? '' : ' disabled title="' + esc(d.why) + '"') + '>' + esc(d.date === INFO.today ? 'Today' : d.day) + '<small>' + esc(new Date(d.date + 'T12:00:00').toLocaleDateString('en-IN', {day: 'numeric', month: 'short'})) + '</small></button>';
      }).join('') + '</div>' + '<small>Sunday is our day off.</small>' + '</div>' +
      '<div class="lbl" id="sl">Pickup cart<div style="display:grid;gap:8px" role="group" aria-labelledby="sl">' + Object.keys(INFO.slots).map(function (k) {
        var s = INFO.slots[k], day = INFO.dates.find(function (d) { return d.date === F.date; }), left = day && day.left ? day.left[k] : null;
        var shut = !canSlot(k);
        return '<button type="button" class="slot" data-slot="' + esc(k) + '" aria-pressed="' + (F.slot === k && !shut) + '"' + (shut ? ' disabled' : '') + '><div><b>' + esc(s.label) + ' · ' + esc(s.place) + '</b><span>' + (shut ? 'Booking closed for this day' + (s.book_by ? ' (' + esc(s.book_by.charAt(0).toLowerCase() + s.book_by.slice(1)) + ')' : '') : esc(s.where)) + (left != null && !shut ? ' · ' + (left ? left + ' left' : 'full') : '') + '</span></div><div class="t">' + esc(s.hours) + '</div></button>';
      }).join('') + '</div></div>' +
      '<div class="lbl" id="ql">Plates<div class="qty"><button type="button" data-q="-1" aria-label="One plate less">−</button><output aria-labelledby="ql" id="qv">' + F.plates + '</output><button type="button" data-q="1" aria-label="One plate more">+</button><span>' + (p.on ? 'Offer unlocked' : esc(offerHint)) + '</span></div></div>' +
      '<div class="sum" aria-live="polite"><div><span>' + F.plates + ' × ' + esc(INFO.item) + '</span><span>' + rs(p.sub) + '</span></div>' + (p.on ? '<div class="off"><span>' + esc(o.name || 'Offer') + ' −' + o.pct + '%</span><span>−' + rs(p.off) + '</span></div>' : '') + '<div class="tot"><span>To pay</span><span>' + rs(p.tot) + '</span></div></div>' +
      '<p class="fine">Contains egg and peanuts. Made fresh only for pre-booked orders.</p>' +
      '<div class="hp" aria-hidden="true"><label for="hw">Leave empty<input type="text" id="hw" tabindex="-1" autocomplete="off"></label></div>' +
      '<label class="chk" for="cs"><input type="checkbox" id="cs"' + (F.consent ? ' checked' : '') + '><span>Pedal Plate may save my name, number and email for this booking and contact me about it. <a href="/privacy#prebook">Privacy</a></span></label>' +
      (INFO.club ? '<label class="chk" for="cl"><input type="checkbox" id="cl"' + (F.club ? ' checked' : '') + '><span>Add my stamps to a Pedal Club card (every 10th meal free)</span></label>' : '') +
      '<p class="err" id="er" role="alert">' + esc(msg || '') + '</p>' +
      '<button class="btn" id="go"' + (F.date ? '' : ' disabled') + '>' + (F.date ? 'Continue to pay ' + rs(p.tot) : 'No pickup days open') + '</button></form></div>';
    var keep = function () { F.name = $('#nm').value; F.phone = $('#ph').value; F.email = $('#em').value; F.consent = $('#cs').checked; F.club = !!($('#cl') && $('#cl').checked); };
    app.querySelectorAll('[data-date]').forEach(function (b) { b.onclick = function () { keep(); F.date = b.dataset.date; form(); }; });
    app.querySelectorAll('[data-slot]').forEach(function (b) { b.onclick = function () { keep(); F.slot = b.dataset.slot; form(); }; });
    app.querySelectorAll('[data-q]').forEach(function (b) { b.onclick = function () { keep(); F.plates = Math.max(1, Math.min(INFO.max_plates, F.plates + Number(b.dataset.q))); form(); var q = $('[data-q="' + b.dataset.q + '"]'); if (q) q.focus(); }; });
    $('#bf').oninput = function () { $('#er').textContent = ''; };
    $('#bf').onsubmit = function (e) {
      e.preventDefault(); keep();
      var er = $('#er'), digits = F.phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
      if (F.name.trim().length < 2) { er.textContent = 'Type your name.'; $('#nm').focus(); return; }
      if (!/^[6-9]\d{9}$/.test(digits)) { er.textContent = 'Type your 10-digit mobile number.'; $('#ph').focus(); return; }
      if (F.email.trim() && !/^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(F.email.trim())) { er.textContent = 'That email address looks wrong. Fix it or leave it empty.'; $('#em').focus(); return; }
      if (!F.consent) { er.textContent = 'Tick the box so we can save your booking.'; return; }
      var btn = $('#go'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Booking…';
      api('prebookCreate', {cid: F.cid, name: F.name.trim(), phone: digits, email: F.email.trim(), date: F.date, slot: F.slot, plates: F.plates, consent: true, club: F.club === true, website: $('#hw').value})
        .then(function (j) {
          remember(j.token, j.booking); F.cid = newCid();
          track('prebook_created', {value: j.booking.amount, currency: 'INR', plates: j.booking.plates});
          history.replaceState(null, '', '#b=' + j.token); TOKEN = j.token; show(j.booking);
        })
        .catch(function (err) { er.textContent = err.message; btn.disabled = false; btn.textContent = 'Continue to pay ' + rs(price(F.plates, F.date).tot); });
    };
  }
  function mine() {
    var list = saved().filter(function (x) { return x.date >= (INFO ? INFO.today : '') || !INFO; });
    if (!list.length) return '';
    return '<div class="lbl">Your bookings on this phone<div class="mine">' + list.map(function (x) {
      return '<a href="#b=' + esc(x.t) + '"><span><b>' + esc(x.id) + '</b> · ' + esc(x.plates) + ' plate' + (x.plates > 1 ? 's' : '') + '</span><span>' + esc(niceD(x.date)) + '</span></a>';
    }).join('') + '</div></div>';
  }

  /* ---------- one booking: pay, upload, status ---------- */
  var TOKEN = '';
  function details(b, paid) {
    var s = b.slot_info || {};
    return '<div class="det"><div><span>Booking ID</span><b>' + esc(b.id) + '</b></div><div><span>Order</span><b>' + esc(b.plates) + ' × ' + esc(b.item) + '</b></div>' +
      '<div><span>Pickup</span><b>' + esc(b.pickup_label) + ' · ' + esc(s.hours) + '</b></div><div><span>Cart</span><b>' + esc(s.label) + ', ' + esc(s.place) + '<br><small class="muted" style="font-weight:500">' + esc(s.where) + '</small></b></div>' +
      '<div><span>' + (paid ? 'Paid' : 'Amount') + '</span><b>' + rs(b.amount) + (b.discount ? ' <small class="muted" style="font-weight:500">(' + rs(b.discount) + ' off)</small>' : '') + (paid && b.utr_last4 ? ' · UTR ••' + esc(b.utr_last4) : '') + '</b></div></div>';
  }
  // What the QR holds. No amount or note: UPI apps block those for personal UPI IDs. The owner's own app QR
  // (prebook_qr, checked by the server to pay prebook_upi) is used exactly as it is.
  function qrText(b) {
    return b.pay.qr || ('upi://pay?pa=' + encodeURIComponent(b.pay.upi) + '&pn=' + encodeURIComponent(b.pay.name));
  }
  var help = '<p class="fine" style="text-align:center">Need help? Call or WhatsApp <a href="tel:+917699149899">+91 76991 49899</a> or <a href="tel:+919330534430">+91 93305 34430</a> with your booking ID.</p>';

  function pay(b) {
    app.innerHTML = '<div style="display:grid;gap:14px">' + steps(2) +
      '<h1>Pay ' + rs(b.amount) + '</h1><p class="muted">' + esc(b.plates) + ' × ' + esc(b.item) + ' · ' + esc(b.pickup_label) + ' · ' + esc(b.slot_info.label) + ', ' + esc(b.slot_info.place) + '</p>' +
      (b.last_error ? '<p class="warnbox"><b>' + esc(b.last_error) + '</b> Upload the screenshot of the payment you made for ' + esc(b.id) + '.</p>' : '') +
      '<div class="idbox"><div><small>BOOKING ID</small><b>' + esc(b.id) + '</b></div><div class="amt"><small>AMOUNT</small><b>' + rs(b.amount) + '</b></div></div>' +
      '<div class="qrbox"><p class="qh">Send ' + rs(b.amount) + ' to this QR</p><img id="qr" width="232" height="232" alt="UPI QR code to pay ' + rs(b.amount) + ' to Pedal Plate for booking ' + esc(b.id) + '"><p class="qc">Pedal Plate · ' + rs(b.amount) + ' · ' + esc(b.id) + '</p><button type="button" class="btn" id="sq" disabled>Save QR</button></div>' +
      (isMobile ? '<ol class="how"><li>Tap <b>Save QR</b>.</li><li>Open any UPI app, tap <b>Scan</b>, and choose the saved QR from your photos.</li><li>Pay exactly <b>' + rs(b.amount) + '</b>, then upload the screenshot below.</li></ol>'
        : '<p class="note">Scan this QR with any UPI app on your phone and pay exactly <b>' + rs(b.amount) + '</b>.</p>') +
      '<details><summary>Or pay using the UPI ID</summary><p>Open any UPI app, choose <b>Pay UPI ID</b>, and pay exactly <b>' + rs(b.amount) + '</b>. Write <b>' + esc(b.id) + '</b> in the note.</p><div class="upi"><span>' + esc(b.pay.upi) + '</span><button type="button" id="cp">Copy</button></div></details>' +
      '<div class="note">After paying, upload the payment screenshot below. This page is saved on this phone, so you can come back to it.</div>' +
      uploadBox(b) + help + '</div>';
    showQR(b);
    var cp = $('#cp'); if (cp) cp.onclick = function () {
      var t = b.pay.upi, ok = function () { cp.textContent = 'Copied'; setTimeout(function () { cp.textContent = 'Copy'; }, 2000); };
      if (navigator.clipboard) navigator.clipboard.writeText(t).then(ok, ok); else ok();
    };
    bindUpload(b);
  }
  /* ---------- pay by QR (UPI blocks pay buttons on websites for personal UPI IDs) ---------- */
  function loadQR() {
    return loadQR.p = loadQR.p || new Promise(function (res, rej) {
      var sc = document.createElement('script'); sc.src = '/qrcode.min.js';
      sc.onload = function () { window.qrcode ? res(window.qrcode) : rej(); }; sc.onerror = function () { loadQR.p = null; rej(); };
      document.head.appendChild(sc);
    });
  }
  // Draws the QR (4-module quiet zone) on a white card; with a caption it becomes the picture people save.
  function qrCanvas(qr, px, caption) {
    var n = qr.getModuleCount(), cell = Math.max(1, Math.floor(px / (n + 8))), side = cell * (n + 8);
    var cap = caption ? Math.round(side * 0.2) : 0, c = document.createElement('canvas'); c.width = side; c.height = side + cap;
    var g = c.getContext('2d'); g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000000';
    for (var r = 0; r < n; r++) for (var k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect((k + 4) * cell, (r + 4) * cell, cell, cell);
    if (caption) {
      g.fillStyle = '#2B2620'; g.textAlign = 'center';
      g.font = '700 ' + Math.round(cap * 0.34) + 'px PPQR'; g.fillText(caption[0], side / 2, side + cap * 0.2);
      g.fillStyle = '#6B5F51'; g.font = '400 ' + Math.round(cap * 0.2) + 'px PPQR'; g.fillText(caption[1], side / 2, side + cap * 0.62);
    }
    return c;
  }
  // Poppins for the saved picture. The page's own faces are font-display: optional, so a canvas may not get them;
  // these load the same self-hosted files under a private name just for drawing.
  function canvasFonts() {
    if (canvasFonts.p) return canvasFonts.p;
    if (!window.FontFace || !document.fonts) return (canvasFonts.p = Promise.resolve());
    var R = 'U+0000-00FF,U+2000-206F,U+20B9', faces = [['700', '/fonts/poppins-700.woff2', R], ['700', '/fonts/poppins-700-ext.woff2', 'U+20A0-20C0'],
      ['400', '/fonts/poppins-400.woff2', R], ['400', '/fonts/poppins-400-ext.woff2', 'U+20A0-20C0']];
    return (canvasFonts.p = Promise.all(faces.map(function (f) {
      var ff = new FontFace('PPQR', 'url(' + f[1] + ') format("woff2")', {weight: f[0], unicodeRange: f[2]});
      return ff.load().then(function (x) { document.fonts.add(x); });
    })).catch(function () {}));
  }
  function showQR(b) {
    var img = $('#qr'), btn = $('#sq');
    loadQR().then(function (make) {
      var qr = make(0, 'M'); qr.addData(qrText(b)); qr.make();
      img.src = qrCanvas(qr, 464).toDataURL('image/png');
      btn.disabled = false;
      btn.onclick = function () {
        track('prebook_qr_save');
        var fonts = canvasFonts();
        fonts.then(function () { qrCanvas(qr, 900, ['Pedal Plate · ' + rs(b.amount) + ' · ' + b.id, 'Scan with any UPI app and pay exactly ' + rs(b.amount)]).toBlob(function (blob) {
          var name = 'pedal-plate-' + b.id + '.png', file = window.File ? new File([blob], name, {type: 'image/png'}) : null;
          // iPhone: the share sheet has "Save Image" (to Photos). Others: download (shows in the gallery).
          if (isIOS && file && navigator.canShare && navigator.canShare({files: [file]})) { navigator.share({files: [file]}).catch(function () {}); return; }
          var u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
          btn.textContent = 'Saved'; setTimeout(function () { btn.textContent = 'Save QR'; }, 2500);
        }, 'image/png'); });
      };
    }, function () { img.replaceWith(Object.assign(document.createElement('p'), {className: 'warnbox', textContent: "The QR didn't load. Pay using the UPI ID below."})); btn.remove(); $('details').open = true; });
  }
  function uploadBox(b) {
    return '<div class="lbl" id="ul">' + (b.status === 'checking' ? 'Upload a clearer screenshot' : 'Upload your payment screenshot') +
      '<label class="drop" for="file"><b>Choose screenshot</b><span>The screen your UPI app shows after paying ' + rs(b.amount) + '</span><input type="file" id="file" accept="image/png,image/jpeg,image/webp,image/*"></label></div><p class="err" id="er" role="alert"></p>';
  }
  function bindUpload(b) {
    var f = $('#file'); if (!f) return;
    f.onchange = function () {
      var file = f.files && f.files[0]; if (!file) return;
      var er = $('#er'); er.textContent = '';
      if (!/^image\//.test(file.type || 'image/')) { er.textContent = 'Choose a picture (the screenshot from your UPI app).'; return; }
      if (file.size > 25e6) { er.textContent = 'That file is too big. Choose the screenshot from your UPI app.'; return; }
      prepare(file).then(function (dataUrl) { checking(b, dataUrl); }, function () { er.textContent = "We couldn't open this picture. Take a screenshot of the payment screen and try again."; });
    };
  }
  // Screenshots under 1.5 MB go as they are; anything else is redrawn as a JPEG (also drops photo metadata).
  function prepare(file) {
    return new Promise(function (resolve, reject) {
      var ok = /^image\/(png|jpeg|webp)$/.test(file.type) && file.size <= 1.5e6;
      if (ok) { var r = new FileReader(); r.onload = function () { resolve(r.result); }; r.onerror = reject; r.readAsDataURL(file); return; }
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var max = 2000, k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        var c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.9));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }
  var CHECKS = ['Screenshot read', 'UTR found', 'UTR not used before', 'Picture not seen before', 'Amount matches', 'Paid to Pedal Plate', 'Status: Successful', 'Time fits the booking'];
  function checkRows(list) {
    return '<div class="checks">' + (list || CHECKS.map(function (l) { return {label: l, state: 'wait'}; })).map(function (c) {
      var ic = {ok: '✓', warn: '!', bad: '✕', wait: ''}[c.state] || '';
      return '<div class="ck ' + esc(c.state) + '"><i aria-hidden="true">' + ic + '</i>' + esc(c.label) + '<span>' + esc(c.detail || (c.state === 'wait' ? '' : '')) + '</span><b class="sr">' + ({ok: 'passed', warn: 'needs a look', bad: 'failed', wait: 'waiting'}[c.state] || '') + '</b></div>';
    }).join('') + '</div>';
  }
  function checking(b, dataUrl) {
    app.innerHTML = '<div style="display:grid;gap:14px">' + steps(3) + '<h1>Checking your payment…</h1><p class="muted"><span class="spin"></span>This takes a few seconds. Keep this page open.</p>' + checkRows() + '</div>';
    api('prebookUpload', {t: TOKEN, image: dataUrl}, 90000).then(function (j) {
      track('prebook_upload', {result: j.result});
      var list = j.booking && j.booking.checks;
      if (list && list.length && j.result !== 'already') {
        app.innerHTML = '<div style="display:grid;gap:14px">' + steps(3) + '<h1>Checked</h1>' + checkRows(list) + '</div>';
        setTimeout(function () { result(j); }, 1400);
      } else result(j);
    }).catch(function (e) {
      show(LAST, e.message);
    });
  }
  function result(j) {
    var b = j.booking;
    if (j.result === 'rejected') { b.last_error = j.reason || b.last_error; LAST = b; return rejected(b, j.reason); }
    show(b);
  }
  function rejected(b, reason) {
    var pending = /pending/i.test(reason || ''), failed = /failed/i.test(reason || '');
    app.innerHTML = '<div class="res"><div class="big bad" aria-hidden="true">!</div><h1>' + (pending ? 'This payment shows Pending' : failed ? 'This payment shows Failed' : 'This screenshot can\'t be used') + '</h1>' +
      '<p class="muted">' + (pending ? "<b>Don't pay again yet.</b> Pending UPI payments usually finish, or return to your account, within a few hours. When your app shows Successful, upload that screenshot."
        : failed ? 'No money should have left your account. You can try paying again.' : esc(reason || '') + ' Each payment confirms one booking only. Upload the screenshot of the payment you made for ' + esc(b.id) + '.') + '</p>' +
      '<button class="btn" id="again">' + (failed ? 'Back to payment' : 'Upload another screenshot') + '</button>' + help + '</div>';
    $('#again').onclick = function () { show(b); };
  }

  var LAST = null;
  function show(b, msg) {
    LAST = b; remember(TOKEN, b);
    if (b.status === 'awaiting') { pay(b); if (msg) $('#er').textContent = msg; return; }
    var big = function (k, sym) { return '<div class="big ' + k + '" aria-hidden="true">' + sym + '</div>'; };
    var more = '<a class="btn ghost" href="#" id="more">Book more plates</a>';
    var html = '';
    if (b.status === 'confirmed' || b.status === 'verified') {
      html = big('ok', '✓') + '<h1>Booking confirmed!</h1><p class="muted">See you on ' + esc(b.pickup_label) + '. Show booking ID <b>' + esc(b.id) + '</b> at the cart.</p>' + details(b, true) +
        '<p class="note" style="text-align:left">' + (b.email ? 'A confirmation has been emailed to ' + esc(b.email) + '. ' : '') + 'This page is your booking link. It is saved on this phone, so you can open it any time from pedalplate.in/prebook.</p>' + more;
    } else if (b.status === 'checking') {
      html = big('wait', '⏳') + '<h1>Payment received for checking</h1><p class="muted">The team will check it by hand and confirm it here, usually within a few hours. <b>No need to pay again.</b></p>' + details(b, false) +
        '<button class="btn ghost" id="rf">Refresh</button>' + (b.uploads < 6 ? '<details><summary>Upload a clearer screenshot</summary>' + uploadBox(b) + '</details>' : '');
    } else if (b.status === 'collected') {
      html = big('ok', '✓') + '<h1>Collected. Enjoy your meal!</h1>' + details(b, true) + more;
    } else if (b.status === 'not_received') {
      html = big('bad', '!') + '<h1>We could not find this payment</h1><p class="muted">Please call or WhatsApp us with your booking ID and the payment screenshot, and we will sort it out.</p>' + details(b, false);
    } else {
      html = big('bad', '×') + '<h1>Booking ' + esc(String(b.status_text || b.status).toLowerCase()) + '</h1>' + details(b, false) + more;
    }
    app.innerHTML = '<div class="res">' + html + help + '</div>';
    var m = $('#more'); if (m) m.onclick = function (e) { e.preventDefault(); history.replaceState(null, '', location.pathname); route(); };
    var r = $('#rf'); if (r) r.onclick = function () { r.disabled = true; r.innerHTML = '<span class="spin"></span>Checking…'; open(TOKEN); };
    bindUpload(b);
    if (msg) { var er = $('#er'); if (er) er.textContent = msg; }
  }

  function open(t) {
    TOKEN = t;
    api('prebookStatus', {t: t}).then(function (j) { show(j.booking); track('prebook_open', {status: j.booking.status}); })
      .catch(function (e) {
        if (e.server) forget(t);
        app.innerHTML = '<div style="display:grid;gap:12px"><p class="warnbox">' + esc(e.message) + '</p><a class="btn ghost" href="#" id="more">New booking</a></div>';
        $('#more').onclick = function (ev) { ev.preventDefault(); history.replaceState(null, '', location.pathname); route(); };
      });
  }
  function route() {
    var m = location.hash.match(/^#b=([a-f0-9]{40})$/);
    if (m) return open(m[1]);
    var go = function () { fill(); form(); track('prebook_view'); };
    if (INFO) return go();
    api('prebookInfo').then(function (j) { INFO = j; go(); })
      .catch(function (e) {
        // Backend not yet updated with pre-booking: show the normal "closed" screen, not a technical error
        if (e.server && /Unknown action/.test(e.message)) { INFO = {open: false, item: 'Protein Plate'}; return go(); }
        app.innerHTML = '<div style="display:grid;gap:12px"><h1>Pre-book</h1><p class="warnbox">' + esc(e.message) + '</p><p>You can also book by calling or WhatsApping <a href="tel:+917699149899">+91 76991 49899</a>.</p><button class="btn ghost" id="rt">Try again</button></div>'; $('#rt').onclick = route; });
  }
  window.addEventListener('hashchange', route);

  /* ---------- sample backend for /prebook#demo (nothing is saved or paid) ---------- */
  function Demo(action, body) {
    var D = Demo.db = Demo.db || {b: null};
    var k = function (n) { var d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    var info = {open: true, club: true, item: 'Protein Plate', note: 'Chicken salad bowl', price: 99, cutoff_hour: 22, max_plates: 30, today: k(0),
      offer: {pct: 10, minPlates: 6, minBill: 500, till: '', name: 'Inaugural offer'},
      slots: {lunch: {label: 'Lunch', place: 'Court Compound', where: 'Near the Sanskriti Metro ticket counter', hours: '1–3 pm'}, eve: {label: 'Evening', place: 'Badamtala', where: 'Near the Bata showroom, opposite City Tower', hours: '6:30–10 pm'}},
      dates: [0, 1, 2, 3, 4, 5, 6, 7].map(function (i) {
        var d = k(i), dn = new Date(d + 'T12:00:00').toLocaleDateString('en-US', {weekday: 'short'}), h = new Date().getHours(), sun = dn === 'Sun';
        var open = {lunch: !sun && (i > 1 || (i === 1 && h < 22)), eve: !sun && (i > 0 || h < 12)}, ok = open.lunch || open.eve;
        return {date: d, day: dn, ok: ok, why: sun ? 'Closed' : ok ? '' : 'Booking closed', left: {lunch: null, eve: null}, open: open};
      }).filter(function (d, i) { return i > 0 || d.ok; })};
    Object.keys(info.slots).forEach(function (s) { info.slots[s].book_by = s === 'lunch' ? 'Book by 10 PM the day before' : 'Book by 12 noon the same day'; });
    return new Promise(function (res) {
      setTimeout(function () {
        if (action === 'prebookInfo') return res(info);
        if (action === 'prebookCreate') {
          var sub = body.plates * 99, off = body.plates >= 6 && sub >= 500 ? Math.round(sub / 10) : 0;
          D.b = {id: 'PP-1234', name: body.name, phone: '98•••••210', email: body.email ? body.email.replace(/^(.).*(@.*)$/, '$1•••$2') : '', pickup_date: body.date, pickup_label: niceD(body.date), slot: body.slot, slot_info: info.slots[body.slot],
            item: 'Protein Plate', plates: body.plates, subtotal: sub, discount: off, amount: sub - off, status: 'awaiting', checks: [], uploads: 0, pay: {upi: 'sample@upi', name: 'Pedal Plate', amount: sub - off, note: 'PP-1234'}};
          return res({booking: D.b, token: 'ab'.repeat(20)});
        }
        if (action === 'prebookStatus') return res({booking: D.b || {id: 'PP-1234', status: 'confirmed', item: 'Protein Plate', plates: 2, amount: 198, pickup_date: k(1), pickup_label: niceD(k(1)), slot_info: info.slots.lunch, utr_last4: '2187'}});
        if (action === 'prebookUpload') {
          D.b.status = 'confirmed'; D.b.utr_last4 = '2187'; delete D.b.pay;
          D.b.checks = CHECKS.map(function (l) { return {label: l, state: 'ok', detail: ''}; });
          return res({result: 'confirmed', booking: D.b});
        }
      }, 400);
    });
  }

  if (DEMO) app.insertAdjacentHTML('beforebegin', '<p class="warnbox" style="margin-bottom:-6px">Sample booking: nothing is saved and no payment is made.</p>');
  // First render replaces the loading text: drop the reserved height then.
  if (window.MutationObserver) { var boot = new MutationObserver(function () { app.classList.remove('boot'); boot.disconnect(); }); boot.observe(app, {childList: true}); } else app.classList.remove('boot');
  route();
})();
