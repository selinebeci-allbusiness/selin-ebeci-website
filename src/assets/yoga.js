/* Yoga with Selin at Coorabell Hall: the class timetable and booking window.
   The same booking system as Bloom Yoga Ballina (timetable, Book now, pay in the window with Stripe, log in with Google
   or email), on the Selin Ebeci database (schema "yoga"). The login part lives in yoga-login.js and talks to this file
   through window.yoga* hooks and the "yoga:status" / "yoga:checkout" events. */
{
const SB_URL = 'https://tcglzmwtmkylvhrxxosg.supabase.co';
const SB_KEY = 'sb_publishable_RHOEkqHvd8CshT8TGewO9Q_Av9JtgDG';
const TZ = 'Australia/Sydney';
const LOCATION = 'Coorabell Hall, 565 Coolamon Scenic Drive, Coorabell';
/* Booking confirmations end with the address on its own lines. */
const ADDRESS_HTML = '<br><br><b>Address</b><br>Coorabell Hall<br>565 Coolamon Scenic Drive, Coorabell NSW 2479';
const SHORT_LOCATION = 'Coorabell Hall';
const TEACHER = 'Selin Ebeci';
const TEACHER_PHOTO = '/assets/img/selin-headshot-sky.jpg';

const $ = id => document.getElementById(id);
const PLAN_NAMES = {'drop-in': 'a Drop In', 'one-class-weekly': 'One Class a Week', 'unlimited-weekly': 'Unlimited'};
/* Arriving from a plan card (?package=...): say so at the top. */
{
  const p = new URLSearchParams(location.search).get('package'), n = $('paynote');
  if (n && PLAN_NAMES[p] && !new URLSearchParams(location.search).get('paid')) {
    n.hidden = false;
    n.textContent = 'Pick a class below and tap Book now. ' + PLAN_NAMES[p][0].toUpperCase() + PLAN_NAMES[p].slice(1) + ' is already selected for you.';
  }
}
/* Booking modes, from the page's buttons:
   "Book a Free Class" (?offer=free): First Class Free only (locals), like Bloom's Free Class page.
   "On Holiday" (?offer=holiday): a Drop In only, for visitors. Choosing "I'm visiting on holiday" in the free-class
   window switches to this mode on the spot. */
let MODE = ({free: 'free', holiday: 'holiday'})[new URLSearchParams(location.search).get('offer')] || 'all';
function setMode(m) {
  MODE = m;
  document.documentElement.classList.toggle('free-only', m === 'free');
  const n = $('paynote');
  n.hidden = m === 'all' && !n.textContent;
  if (m === 'free') n.textContent = 'Pick a class below and tap Book now to book your First Class Free.';
  if (m === 'holiday') n.textContent = 'Visiting on holiday? Pick a class below and tap Book now for a Drop In ($30) or a 1 or 2 Week Unlimited Pass.';
  if (m !== 'all') n.hidden = false;
  const q = new URLSearchParams(location.search);
  if (m === 'all') q.delete('offer'); else q.set('offer', m);
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  document.dispatchEvent(new Event('yoga:mode'));
}
if (MODE !== 'all') setMode(MODE);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = c => '$' + (c % 100 ? (c/100).toFixed(2) : c/100);
const fmt = (d, o) => new Intl.DateTimeFormat('en-AU', {timeZone: TZ, ...o}).format(d);
const ymd = d => fmt(d, {year:'numeric', month:'2-digit', day:'2-digit'}).split('/').reverse().join('-');
/* List view time, e.g. "7:30 AM" or "10 AM". */
const clock = d => fmt(d, {hour:'numeric', minute:'2-digit', hour12:true}).replace(':00', '').replace(/\s*(am|pm)/i, (_, m) => ' ' + m.toUpperCase());
const timeOf = d => fmt(d, {hour:'numeric', minute:'2-digit'}).replace(' ', '').toLowerCase();

let sessions = [], products = [], spots = {}, live = false;
/* Classes the logged-in student has booked (filled by the login script). */
const booked = new Set();
let classDays = [], selectedDay = null, current = null;

const addDays = (d, n) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const key = d => d.toISOString().slice(0, 10);
const noonOf = s => new Date(s + 'T12:00:00Z');
/* One calendar month on (or back) from a date, e.g. 15 Dec -> 15 Jan (31 Jan -> 28 Feb). */
const shiftMonth = (k, n) => { const [y, m, d] = k.split('-').map(Number); const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last), 12)).toISOString().slice(0, 10); };
/* Launch: the first month of classes (to 21 February 2027) can be booked straight away. */
const LAUNCH_OPEN_UNTIL = '2027-02-21';
const monthAhead = k => [shiftMonth(k, 1), LAUNCH_OPEN_UNTIL].sort()[1], monthBack = k => shiftMonth(k, -1);

async function sb(path, opts = {}) {
  const r = await fetch(SB_URL + path, {...opts, headers: {apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY,
    'Content-Type': 'application/json', 'Accept-Profile': 'yoga', 'Content-Profile': 'yoga'}});
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

async function load() {
  /* Booking stays open until 5 minutes after a class starts; bookings open one month ahead.
     The timetable shows the next 8 class days (Tuesdays, Thursdays and Saturdays), side by side, with no arrows. */
  const from = new Date(Date.now() - 5*60000).toISOString(), ahead = new Date(Date.now() + 120*864e5).toISOString();
  const today = ymd(new Date());
  try {
    const s = await sb('/rest/v1/class_sessions?select=id,kind,title,description,starts_at,ends_at,capacity,teachers(name,photo_url),class_styles(slug,name,description)&status=eq.scheduled&kind=eq.class&starts_at=gte.' + encodeURIComponent(from) + '&starts_at=lt.' + encodeURIComponent(ahead) + '&order=starts_at');
    s.forEach(x => { x.teacher_name = x.teachers?.name || null; x.teacher_photo = x.teachers?.photo_url || null; });
    classDays = [...new Set(s.map(x => ymd(new Date(x.starts_at))).filter(k => [2, 4, 6].includes(noonOf(k).getUTCDay())))].slice(0, 8);
    sessions = s.filter(x => classDays.includes(ymd(new Date(x.starts_at))));
    const lastDay = classDays[classDays.length - 1] || today;
    const [p, sp] = await Promise.all([
      sb('/rest/v1/rpc/bookable_products', {method: 'POST', body: '{}'}),
      sb('/rest/v1/rpc/class_spots', {method: 'POST', body: JSON.stringify({p_from: from, p_to: new Date(noonOf(lastDay).getTime() + 2*864e5).toISOString()})})
    ]);
    products = p; window.allProducts = p; live = true;
    sp.forEach(r => spots[r.session_id] = r.spots_left);
    if (classDays[0] && classDays[0] > today && classDays[0] <= '2027-01-19') {
      $('notice').hidden = false;
      $('notice').textContent = 'Classes start on ' + fmt(noonOf(classDays[0]), {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'}) + '.';
    }
  } catch (e) {
    $('notice').hidden = false;
    $('notice').textContent = 'The timetable could not be loaded just now. Please refresh the page, or email yoga@selinebeci.com.';
  }
  selectedDay = classDays[0] || null;
  if (sessions.some(x => ymd(new Date(x.starts_at)) === ymd(new Date()))) selectedDay = ymd(new Date());
  render();
  /* Coming back from Google sign-in started in the Book now window: reopen that class. */
  let resume = sessionStorage.getItem('yogaResume');
  if (resume) {
    sessionStorage.removeItem('yogaResume');
    try { resume = JSON.parse(resume); } catch (e) { resume = {id: resume}; }
    if (typeof resume !== 'object' || !resume) resume = {id: String(resume)};
    const s = sessions.find(x => String(x.id) === String(resume.id));
    if (s) {
      if (resume.mode && resume.mode !== MODE) setMode(resume.mode);
      selectedDay = ymd(new Date(s.starts_at)); render(); openCheckout(String(resume.id));
      /* They had already chosen a paid option (e.g. a Drop In while on holiday): pick it again and go straight to payment. */
      const pick = resume.opt && document.querySelector(`input[name=opt][value="${CSS.escape(resume.opt)}"]`);
      if (pick && $('sheet').classList.contains('open') && $('paydone').style.display !== 'block') {
        pick.checked = true;
        /* The "I live locally" answer for the First Class Free, so they don't have to give it again. */
        const where = resume.where && document.querySelector(`input[name=where][value="${CSS.escape(resume.where)}"]`);
        if (where) where.checked = true;
        total();
        if (!['first-class-free', 'my-package'].includes(resume.opt)) resumeToPayment();
        /* Back from Google for a First Class Free as a local: confirm the booking straight away. */
        if (resume.opt === 'first-class-free' && resume.where === 'local') resumeFreeBooking();
      }
    }
  }
}

/* After Google sign-in: wait until the login has loaded (name and email filled in), then book the free class.
   If there's no mobile on file yet, stop at the mobile field instead, so they add it and press Book. */
function resumeFreeBooking(tries = 0) {
  const ready = window.yogaStatus && $('fname').value.trim() && $('femail').value.trim() && !$('rest').inert;
  if (ready) {
    if (!$('sheet').classList.contains('open') || $('paydone').style.display === 'block') return;
    if ($('guestFields').dataset.needPhone && $('fphone').value.trim().replace(/\D/g, '').length < 8) {
      $('ferr').textContent = 'Last step: add your mobile number, then press Book.'; $('fphone').focus(); return;
    }
    $('form').requestSubmit(); return;
  }
  if (tries < 40) setTimeout(() => resumeFreeBooking(tries + 1), 250);
}
function resumeToPayment(tries = 0) {
  if (!$('sheet').classList.contains('open')) return;
  if (window.yogaStatus && $('fname').value.trim() && $('femail').value.trim()) { $('form').requestSubmit(); return; }
  if (tries < 40) setTimeout(() => resumeToPayment(tries + 1), 250);
}

function render() {
  const byDay = {};
  sessions.forEach(s => (byDay[ymd(new Date(s.starts_at))] ||= []).push(s));
  $('days').innerHTML = classDays.map(k => {
    const d = noonOf(k);
    return `<button class="day has${selectedDay === k ? ' on' : ''}" data-d="${k}" aria-pressed="${selectedDay === k}">
      <small>${d.toLocaleDateString('en-AU', {weekday: 'short', timeZone: 'UTC'})}</small><b>${d.getUTCDate()}</b><small>${d.toLocaleDateString('en-AU', {month: 'short', timeZone: 'UTC'})}</small></button>`;
  }).join('');
  $('range').textContent = classDays.length ? noonOf(classDays[0]).toLocaleDateString('en-AU', {day: 'numeric', month: 'long', timeZone: 'UTC'}) + ' to ' +
    noonOf(classDays[classDays.length - 1]).toLocaleDateString('en-AU', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'}) : '';
  const k = selectedDay, list = byDay[k];
  $('list').innerHTML = list ? `<div class="dayhead"><b>${noonOf(k).toLocaleDateString('en-AU', {weekday: 'long', timeZone: 'UTC'})}</b> ${noonOf(k).toLocaleDateString('en-AU', {day: 'numeric', month: 'long', timeZone: 'UTC'})}</div>` +
    list.map(card).join('') : '<div class="empty">No classes coming up yet. Please check back soon.</div>';
}

/* Book / Booked + Cancel / Closed. Cancelling 12+ hours ahead is free (the class goes back to the plan);
   later than that it is a late cancel and nothing is returned. */
let confirmCancel = null;
function sideFor(s, left) {
  const id = String(s.id), now = Date.now(), start = +new Date(s.starts_at);
  if (booked.has(id)) {
    if (start <= now) return '<button class="book" disabled>Booked</button>';
    if (confirmCancel === id) {
      const late = start - now < 12 * 3600e3;
      return `<p class="cnote">${late ? '<b>Late cancel:</b> this class is less than 12 hours away, so it won\'t go back to your plan.' : 'Cancel this class? It goes back to your plan.'}</p>
        <div class="row"><button class="cancel" data-keep="${esc(id)}">Keep it</button><button class="book" data-cancelyes="${esc(id)}" data-late="${late ? 1 : ''}">Yes, cancel</button></div>`;
    }
    return '<div class="row"><button class="book" disabled>Booked</button><button class="cancel" data-cancel="' + esc(id) + '">Cancel</button></div>';
  }
  if (start + 5 * 60000 <= now) return '<button class="book" disabled>Closed</button>';
  /* Bookings open one month before the class (same day of the month). */
  if (ymd(new Date(start)) > monthAhead(ymd(new Date(now)))) return `<button class="book" disabled title="Bookings open one month before the class">Opens ${esc(fmt(noonOf(monthBack(ymd(new Date(start)))), {weekday: 'short', day: 'numeric', month: 'short'}))}</button>`;
  return `<button class="book" data-id="${esc(id)}" ${left ? '' : 'disabled'}>${left ? 'Book now' : 'Full'}</button>`;
}

function card(s) {
  const st = new Date(s.starts_at), en = new Date(s.ends_at), mins = Math.round((en - st) / 60000);
  const left = spots[s.id] ?? s.capacity;
  const name = s.title || s.class_styles.name;
  return `<article class="cls">
    ${s.teacher_photo || !s.teacher_name || s.teacher_name === TEACHER
      ? `<img class="avatar" src="${esc(s.teacher_photo || TEACHER_PHOTO)}" alt="${esc(s.teacher_name || TEACHER)}" width="60" height="60">`
      : `<span class="avatar initials" aria-hidden="true">${esc(s.teacher_name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>`}
    <div class="lines">
      <h3>${esc(name)}</h3>
      <p>${clock(st)} · ${mins} min${st > Date.now() && left <= 2 ? ` · <b class="few">${left === 0 ? 'Fully booked' : left === 1 ? 'Only 1 spot left' : 'Only 2 spots left'}</b>` : ''}</p>
      <p>${esc(s.teacher_name || TEACHER)} · ${esc(SHORT_LOCATION)}</p>
    </div>
    <div class="side">${sideFor(s, left)}</div>
  </article>`;
}

function pkgFor(s) {
  const st = window.yogaStatus;
  if (!st || !s || st.skipOwn === s.id) return null;
  return st.pkgAt ? st.pkgAt(new Date(s.starts_at).toISOString()) : st.classPkg;
}

function optionsFor(s) {
  const all = window.yogaProducts || window.allProducts || [];
  /* Book a Free Class: First Class Free only. Once a logged-in student has used their free class,
     the database leaves it out and they see the regular plans instead. */
  if (MODE === 'free') {
    const f = all.find(p => p.slug === 'first-class-free');
    if (f) return [f];
    if (!window.yogaProducts) return [];
  }
  const mine = pkgFor(s);
  if (MODE === 'holiday') {
    const own = mine ? [{slug: 'my-package', name: 'Use my ' + mine.name, description: mine.detail, price_cents: 0, own: true}] : [];
    /* On holiday: a Drop In, or a 1 or 2 Week Unlimited Pass starting on the day of this class. */
    const from = fmt(new Date(s.starts_at), {weekday: 'long', day: 'numeric', month: 'long'});
    return own.concat(all.filter(p => p.slug === 'drop-in' || /^holiday-/.test(p.slug))
      .map(p => p.valid_days ? {...p, description: `Unlimited classes for ${p.valid_days === 7 ? 'one week' : 'two weeks'}, from ${from}.`} : p));
  }
  const own = mine ? [{slug: 'my-package', name: 'Use my ' + mine.name, description: mine.detail, price_cents: 0, own: true}] : [];
  /* A weekly plan they already have isn't offered again. On One Class a Week, Unlimited is offered as a switch:
     pay the difference today and the plan becomes Unlimited from now on. */
  const subscribed = window.yogaStatus?.subscribed || [];
  /* Holiday Passes are only offered to visitors (On Holiday, or "I'm visiting on holiday"). */
  const opts = all.filter(p => (p.applies_to || ['class']).includes('class') && !subscribed.includes(p.slug) && !/^holiday-/.test(p.slug));
  const up = upgradeOffer(subscribed, all);
  return own.concat(up ? opts.map(p => p.slug === 'unlimited-weekly' ? up : p) : opts);
}

function upgradeOffer(subscribed, all) {
  if (!subscribed.includes('one-class-weekly') || subscribed.includes('unlimited-weekly')) return null;
  const from = all.find(p => p.slug === 'one-class-weekly'), to = all.find(p => p.slug === 'unlimited-weekly');
  if (!from || !to) return null;
  const diff = to.price_cents - from.price_cents;
  return {slug: 'upgrade-unlimited', name: 'Switch to Unlimited', upgrade: true, price_cents: diff, to: to.price_cents, from: from.price_cents,
    description: `Come to as many classes as you like. Pay ${money(diff)} today for the difference this week, then ${money(to.price_cents)} a week instead of ${money(from.price_cents)}.`};
}

/* Shown with both weekly subscriptions. */
const NO_TIES = 'Cancel anytime yourself in My Account. No contracts, no setup fee, no obligations.';
function paintOpts() {
  const opts = optionsFor(current);
  const usedFree = MODE === 'free' && opts.length && !opts.some(p => p.slug === 'first-class-free');
  const freeView = MODE === 'free' && !usedFree;
  document.documentElement.classList.toggle('free-only', freeView);
  $('payStep').textContent = freeView ? '1. Your class: First Class Free' : '1. Choose how to pay';
  $('rest').hidden = !opts.length;
  $('opts').innerHTML = (usedFree ? '<div class="opt-note">You have already had your First Class Free. Choose a plan below to book this class.</div>' : '') +
    (!opts.length ? '<p class="opt-empty">Plans could not be loaded. Please refresh the page, or email yoga@selinebeci.com to book.</p>'
    : opts.map((p, i) => `<label class="opt">
      <input type="radio" name="opt" value="${esc(p.slug)}" ${i === 0 ? 'checked' : ''}>
      <div><b>${esc(p.name)}</b><span>${esc(p.description || '')}</span>${p.billing_interval && !p.own ? `<span class="opt-free">${esc(NO_TIES)}</span>` : ''}</div>
      <div class="amt">${p.own ? 'Included' : p.upgrade ? money(p.price_cents) + '<span> today</span>' : p.price_cents ? money(p.price_cents) : 'Free'}${p.billing_interval ? '<span> /' + esc(p.billing_interval) + '</span>' : ''}</div>
    </label>`).join(''));
  /* Links from the plan cards can pick the plan: ?package=unlimited-weekly */
  const wantPkg = new URLSearchParams(location.search).get('package');
  const pick = wantPkg && [...$('opts').querySelectorAll('input[name="opt"]')].find(r => r.value === wantPkg);
  if (pick) pick.checked = true;
  total();
}
document.addEventListener('yoga:status', () => { booked.clear(); (window.yogaBooked || []).forEach(id => booked.add(String(id))); if (sessions.length) render(); });
document.addEventListener('yoga:status', () => { if (current && $('sheet').classList.contains('open')) paintOpts(); });

function openCheckout(id) {
  current = sessions.find(s => String(s.id) === id); if (!current) return;
  $('sheet').dataset.id = id;
  const st = new Date(current.starts_at);
  $('ctitle').textContent = current.title || current.class_styles.name;
  $('csum').textContent = fmt(st, {weekday: 'long', day: 'numeric', month: 'long'}) + ', ' + timeOf(st) + ' to ' + timeOf(new Date(current.ends_at)) + ' · ' + LOCATION;
  closePay(); $('paydone').style.display = 'none';
  $('fmsg').style.display = 'none'; $('ferr').textContent = ''; $('fpay').disabled = false; lastChanceOk = false; rescheduleOk = false;
  document.querySelectorAll('input[name=where]').forEach(r => r.checked = false);
  $('form').hidden = false;
  paintOpts(); $('sheet').classList.add('open'); document.documentElement.classList.add('yt-lock'); $('close').focus();
  document.dispatchEvent(new Event('yoga:checkout'));
  /* Logged in with a plan that covers this class: book straight away, no plan choice. */
  const mine = pkgFor(current);
  if (mine && !(MODE === 'free' && optionsFor(current).some(p => p.slug === 'first-class-free'))) quickBook(mine);
}

const BOOK_ERRORS = {ALREADY_BOOKED: 'You are already booked into this class.', CLASS_FULL: 'Sorry, this class has just filled up.',
  TOO_FAR_AHEAD: 'Bookings open one month before the class.', NOT_LOGGED_IN: 'Please log in first.',
  WEEKLY_PLAN_USED: 'Your One Class a Week is already used for that week. To come to this class too, choose a Drop In, or switch to Unlimited.',
  NO_PACKAGE: 'Your plan does not cover this class. Please choose another option.'};

async function quickBook(mine) {
  const s = current, st = new Date(s.starts_at);
  $('form').hidden = true; $('paydone').style.display = 'block';
  $('paydone').textContent = 'Booking with your ' + mine.name + '…';
  try {
    await window.yogaBookWithMine(s.id);
    spots[s.id] = Math.max((spots[s.id] ?? s.capacity) - 1, 0);
    booked.add(String(s.id)); render();
    $('paydone').innerHTML = `<b>You're booked!</b><br>I look forward to seeing you on the mat on ${esc(fmt(st, {weekday: 'long', day: 'numeric', month: 'long'}))} at ${esc(timeOf(st))}. We used your ${esc(mine.name)}.` + ADDRESS_HTML;
  } catch (err) {
    if (current !== s) return;
    /* The plan doesn't cover this one (e.g. that week's class is used): fall back to the normal choices. */
    $('paydone').style.display = 'none'; $('form').hidden = false;
    if (window.yogaStatus) window.yogaStatus.skipOwn = s.id;
    paintOpts();
    $('ferr').textContent = BOOK_ERRORS[err.message] || 'Something went wrong and you are not booked yet. Please try again.';
  }
}

function total() {
  const sel = document.querySelector('input[name=opt]:checked'); if (!sel) return;
  const p = optionsFor(current).find(x => x.slug === sel.value);
  if (!p) return;
  $('ftotal').textContent = p.upgrade ? money(p.price_cents) + ', then ' + money(p.to) + ' a week'
    : p.own ? 'Included in your ' + (pkgFor(current)?.name || 'plan')
    : p.price_cents ? money(p.price_cents) + (p.billing_interval ? ' a ' + p.billing_interval : '') : 'Free';
  $('fpay').textContent = p.upgrade ? 'Switch to Unlimited and book' : p.own ? 'Book this class' : p.price_cents ? 'Continue to payment' : 'Confirm my free class';
  $('upnote').hidden = !p.upgrade;
  $('form').classList.toggle('paid', !!p.price_cents && !p.own && !p.upgrade);
  if (p.upgrade) $('upnote').innerHTML = `<b>Your plan will change to Unlimited.</b> We'll charge ${esc(money(p.price_cents))} today to the card on your plan, for the difference this week. From your next renewal you'll pay ${esc(money(p.to))} a week instead of ${esc(money(p.from))}, and you can come to as many classes as you like.`;
  localCheck();
}

/* First Class Free is for locals only: ask, and block the rest of the form for visitors. */
function localCheck() {
  const sel = document.querySelector('input[name=opt]:checked');
  const free = !!sel && sel.value === 'first-class-free';
  const where = document.querySelector('input[name=where]:checked')?.value;
  $('local').hidden = !free;
  $('detailsStep').textContent = (free ? '3' : '2') + '. Your details';
  $('away').hidden = !(free && where === 'visiting');
  const locked = free && where !== 'local';
  $('rest').classList.toggle('blocked', locked);
  $('rest').inert = locked;
}

const closeSheet = () => { closePay(); $('sheet').classList.remove('open'); document.documentElement.classList.remove('yt-lock'); };

document.addEventListener('click', e => {
  const t = e.target.closest('.yt button'); if (!t) return;
  if (t.dataset.d) { selectedDay = t.dataset.d; render(); }
  else if (t.dataset.id) openCheckout(t.dataset.id);
  else if (t.dataset.cancel) { confirmCancel = t.dataset.cancel; render(); }
  else if (t.dataset.keep) { confirmCancel = null; render(); }
  else if (t.dataset.cancelyes) {
    const id = t.dataset.cancelyes; t.disabled = true; t.textContent = 'Cancelling…';
    window.yogaCancel(id, !!t.dataset.late).then(() => {
      booked.delete(id); confirmCancel = null;
      spots[id] = (spots[id] ?? 0) + 1; render();
    }).catch(err => {
      if (err.message === 'LATE_CANCEL_CONFIRM') { render(); return; }
      t.disabled = false; t.textContent = 'Yes, cancel';
      t.closest('.side').querySelector('.cnote').textContent = err.message === 'CLASS_STARTED' ? 'This class has already started.' : 'Sorry, that did not work. Please try again.';
    });
  }
  else if (t.id === 'close') closeSheet();
});
$('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('authSheet').classList.contains('open')) closeSheet(); });
$('opts').addEventListener('change', total);
$('local').addEventListener('change', localCheck);
/* "I'm visiting on holiday" in the free-class window: switch to booking a Drop In for this class, right here. */
function toHoliday() {
  setMode('holiday');
  document.querySelectorAll('input[name=where]').forEach(r => r.checked = false);
  $('ferr').textContent = '';
  paintOpts();
  const d = document.querySelector('input[name=opt][value=drop-in]');
  if (d) { d.checked = true; total(); }
  document.dispatchEvent(new Event('yoga:mode'));
  $('payStep').scrollIntoView({block: 'nearest'});
}
$('toDropIn').addEventListener('click', toHoliday);
document.addEventListener('click', e => {
  const a = e.target.closest('[data-yt-mode]'); if (!a) return;
  e.preventDefault(); setMode(a.dataset.ytMode); closeSheet();
  $('classes').scrollIntoView({behavior: 'smooth'});
});
$('form').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('fname').value.trim(), email = $('femail').value.trim();
  const choice0 = document.querySelector('input[name=opt]:checked')?.value;
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) { $('ferr').textContent = 'Please add your name and a valid email.'; return; }
  if (choice0 === 'first-class-free' && !$('guestFields').hidden && $('guestFields').dataset.needPhone && $('fphone').value.trim().replace(/\D/g, '').length < 8) { $('ferr').textContent = 'Please add your mobile number.'; $('fphone').focus(); return; }
  $('ferr').textContent = '';
  const choice = document.querySelector('input[name=opt]:checked')?.value;
  if (choice === 'first-class-free') {
    if (!document.querySelector('input[name=where]:checked')) { $('ferr').textContent = 'Please tell us whether you are local or visiting.'; return; }
    bookFree(name, email, $('fphone').value.trim()); return;
  }
  if (choice === 'my-package') { bookWithMine(); return; }
  if (choice === 'upgrade-unlimited') { upgradeAndBook(); return; }
  payWithStripe(choice, name, email, $('fphone').value.trim());
});

/* Paid options: Stripe's payment form opens inside the booking window (Embedded Checkout). */
const PAY_ERRORS = {
  PHONE_REQUIRED: 'Please add your mobile number.',
  CLASS_FULL: 'Sorry, this class has just filled up. Please pick another time.',
  TOO_FAR_AHEAD: 'Bookings open one month before the class. Please pick an earlier class.',
  CLASS_UNAVAILABLE: 'Sorry, this class can no longer be booked. Please pick another time.',
  ALREADY_BOOKED: 'You are already booked into this class.',
  ALREADY_SUBSCRIBED: 'You already have this weekly plan. Log in and choose "Use my plan" to book.',
  BAD_EMAIL: 'Please add a valid email.', BAD_NAME: 'Please add your name.',
  STRIPE_NOT_CONFIGURED: 'Online payments are not switched on yet. Please try again soon.'
};
let stripeJs = null, embedded = null;
const loadStripe = () => stripeJs || (stripeJs = new Promise((ok, no) => {
  if (window.Stripe) return ok();
  const sc = document.createElement('script'); sc.src = 'https://js.stripe.com/dahlia/stripe.js';
  sc.onload = ok; sc.onerror = () => { stripeJs = null; no(new Error('STRIPE_JS')); }; document.head.appendChild(sc);
}));
function closePay() {
  if (embedded) { embedded.destroy(); embedded = null; }
  $('paybox').hidden = true; $('form').hidden = false;
}
function payWithStripe(product, name, email, phone) {
  if (!live) { $('ferr').textContent = 'Bookings are not available right now. Please try again soon.'; return; }
  if (embedded) { embedded.destroy(); embedded = null; }
  $('stripeCheckout').innerHTML = '';
  $('form').hidden = true; $('paybox').hidden = false;
  /* Mobile is asked right above the payment form, and the form opens once it is filled in. */
  yogaPayGate({mount: $('stripeCheckout'), phone: phone || window.yogaPhone || '',
    open: async mobile => {
      const token = (await window.yogaAccessToken?.()) || SB_KEY;
      const [r] = await Promise.all([fetch(SB_URL + '/functions/v1/yoga-checkout', {method: 'POST',
        headers: {apikey: SB_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
        body: JSON.stringify({action: 'create', session_id: current.id, product, name, email, phone: mobile, return_url: location.href.split(/[?#]/)[0]})}), loadStripe()]);
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.client_secret) throw new Error(PAY_ERRORS[body.error] || 'Something went wrong and you have not been charged. Please try again.');
      if (mobile) window.yogaPhone = mobile;
      const stripe = Stripe(body.publishable_key);
      const make = (stripe.createEmbeddedCheckoutPage || stripe.initEmbeddedCheckout).bind(stripe);
      embedded = await make({fetchClientSecret: async () => body.client_secret, onComplete: () => paid(body.checkout_id)});
      embedded.mount('#stripeCheckout');
      return body.checkout_id;
    },
    save: (id, mobile) => fetch(SB_URL + '/functions/v1/yoga-checkout', {method: 'POST',
      headers: {apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json'},
      body: JSON.stringify({action: 'phone', checkout_id: id, phone: mobile})}).then(() => { window.yogaPhone = mobile; })});
}
async function paid(id) {
  if (embedded) { embedded.destroy(); embedded = null; }
  $('paybox').hidden = true; $('form').hidden = true;
  $('paydone').style.display = 'block'; $('paydone').textContent = 'Payment received. Confirming your booking…';
  $('paydone').innerHTML = await confirmPayment(id);
}
$('payback').addEventListener('click', closePay);

/* Ask the server to confirm a finished payment; returns the message to show. */
async function confirmPayment(id) {
  let res = {};
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(SB_URL + '/functions/v1/yoga-checkout', {method: 'POST',
        headers: {apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json'},
        body: JSON.stringify({action: 'status', checkout_id: id})});
      res = await r.json();
    } catch (e) { res = {}; }
    if (res.status === 'booked' || res.status === 'not_booked') break;
    await new Promise(ok => setTimeout(ok, 2000));
  }
  const c = res.class, when = c ? fmt(new Date(c.starts_at), {weekday: 'long', day: 'numeric', month: 'long'}) + ' at ' + timeOf(new Date(c.starts_at)) : '';
  window.yogaRefreshStatus?.();
  if (res.status === 'booked') {
    if (c) { booked.add(String(c.id)); spots[c.id] = Math.max((spots[c.id] ?? 40) - 1, 0); render(); }
    return `<b>Payment received, you're booked!</b><br>I look forward to seeing you on the mat on ${esc(when)}. ` +
      (res.kind === 'membership' ? 'Your ' + esc(res.product) + ' is active: log in and choose "Use my ' + esc(res.product) + '" to book more classes. ' : '') +
      'A receipt is on its way to your email.' + ADDRESS_HTML;
  }
  if (res.status === 'not_booked') {
    return `<b>Payment received, but the class on ${esc(when)} filled up while you were paying.</b> Your ${esc(res.product || 'plan')} is saved to your account, so log in and use it to book another class.`;
  }
  return '<b>We could not confirm your booking yet.</b> If you were charged, your booking will appear in My Account within a few minutes. If not, please email yoga@selinebeci.com.';
}

/* Back from a payment method that left the page: show the result at the top. */
async function afterPayment() {
  const q = new URLSearchParams(location.search), id = q.get('paid'), note = $('paynote');
  if (!id) return;
  history.replaceState(null, '', location.pathname + '#classes');
  note.hidden = false; note.textContent = 'Confirming your booking…';
  note.innerHTML = await confirmPayment(id);
  note.scrollIntoView({block: 'center'});
}

async function bookWithMine() {
  $('fpay').disabled = true; $('fpay').textContent = 'Booking…';
  try {
    await window.yogaBookWithMine(current.id);
    const st = new Date(current.starts_at);
    spots[current.id] = Math.max((spots[current.id] ?? current.capacity) - 1, 0);
    booked.add(String(current.id));
    $('fpay').textContent = 'Booked';
    /* Show the confirmation at the top of the window, in place of the form, so nobody has to scroll to see it. */
    $('form').hidden = true; $('paydone').style.display = 'block'; $('sheet').querySelector('.panel').scrollTop = 0;
    $('paydone').innerHTML = `<b>You're booked!</b><br>I look forward to seeing you on the mat on ${esc(fmt(st, {weekday: 'long', day: 'numeric', month: 'long'}))} at ${esc(timeOf(st))}.` + ADDRESS_HTML;
    render();
  } catch (err) {
    $('ferr').textContent = BOOK_ERRORS[err.message] || 'Something went wrong and you are not booked yet. Please try again.';
    $('fpay').disabled = false; total();
  }
}

/* One Class a Week used up: switch to Unlimited. The difference is charged to the card on their plan, no payment form. */
const UPGRADE_ERRORS = {UPGRADE_PAYMENT_FAILED: 'Your card on file could not be charged, so your plan has not changed. Please choose a Drop In, or email yoga@selinebeci.com.',
  NO_WEEKLY_PLAN: 'We could not find an active One Class a Week on your account. Please choose another option.',
  NOT_LOGGED_IN: 'Please log in first.', CLASS_FULL: 'Sorry, this class has just filled up.', ALREADY_BOOKED: 'You are already booked into this class.',
  CLASS_UNAVAILABLE: 'Sorry, this class can no longer be booked. Please pick another time.'};
async function upgradeAndBook() {
  $('fpay').disabled = true; $('fpay').textContent = 'Switching your plan…'; $('ferr').textContent = '';
  try {
    const token = await window.yogaAccessToken?.();
    if (!token) throw new Error('NOT_LOGGED_IN');
    const r = await fetch(SB_URL + '/functions/v1/yoga-checkout', {method: 'POST',
      headers: {apikey: SB_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      body: JSON.stringify({action: 'upgrade', session_id: current.id})});
    const res = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(res.error || 'ERROR');
    const st = new Date(current.starts_at);
    window.yogaRefreshStatus?.();
    $('form').hidden = true; $('paydone').style.display = 'block'; $('sheet').querySelector('.panel').scrollTop = 0;
    if (res.status === 'booked') {
      spots[current.id] = Math.max((spots[current.id] ?? current.capacity) - 1, 0); booked.add(String(current.id)); render();
      $('paydone').innerHTML = `<b>You're on Unlimited, and you're booked!</b><br>I look forward to seeing you on the mat on ${esc(fmt(st, {weekday: 'long', day: 'numeric', month: 'long'}))} at ${esc(timeOf(st))}. We charged ${esc(money(res.charged_cents))} for this week; from your next renewal your plan is ${esc(money(res.new_price_cents))} a week. A receipt is on its way to your email.` + ADDRESS_HTML;
    } else {
      $('paydone').innerHTML = `<b>You're on Unlimited now</b>, but this class filled up while we were switching your plan. Please pick another class: your Unlimited plan covers it.`;
    }
  } catch (err) {
    $('ferr').textContent = UPGRADE_ERRORS[err.message] || 'Something went wrong and nothing has changed. Please try again.';
    $('fpay').disabled = false; total();
  }
}

/* First Class Free: no payment, so book the spot straight away. */
const FREE_ERRORS = {
  FREE_CLASS_USED: 'You have already had your free class. Choose a Drop In or a weekly plan to book this class.',
  FREE_CLASS_NOT_ELIGIBLE: 'The First Class Free is for people new to my classes. As you have been before, please choose a Drop In or a weekly plan.',
  ALREADY_BOOKED: 'You are already booked into this class.',
  CLASS_FULL: 'Sorry, this class has just filled up. Please pick another time.',
  TOO_FAR_AHEAD: 'Bookings open one month before the class. Please pick an earlier class.',
  CLASS_UNAVAILABLE: 'Sorry, this class can no longer be booked. Please pick another time.',
  BAD_EMAIL: 'Please add a valid email.', BAD_NAME: 'Please add your name.'
};
let lastChanceOk = false, rescheduleOk = false;
async function bookFree(name, email, phone) {
  if (!live) { $('ferr').textContent = 'Bookings are not available right now. Please try again soon.'; return; }
  $('fpay').disabled = true; $('fpay').textContent = 'Booking…';
  try {
    const token = (await window.yogaAccessToken?.()) || SB_KEY;
    const r = await fetch(SB_URL + '/rest/v1/rpc/book_free_class', {method: 'POST',
      headers: {apikey: SB_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Profile': 'yoga'},
      body: JSON.stringify({p_session_id: current.id, p_name: name, p_email: email, p_phone: phone || null,
        p_confirm_last_chance: lastChanceOk, p_reschedule: rescheduleOk})});
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { const er = new Error(body.message || 'ERROR'); er.details = body.details; throw er; }
    const st = new Date(current.starts_at);
    spots[current.id] = Math.max((spots[current.id] ?? current.capacity) - 1, 0);
    booked.add(String(current.id));
    $('fpay').textContent = 'Booked';
    /* Show the confirmation at the top of the window, in place of the form, so nobody has to scroll to see it. */
    $('form').hidden = true; $('paydone').style.display = 'block'; $('sheet').querySelector('.panel').scrollTop = 0;
    $('paydone').innerHTML = `<b>You're booked!</b><br>${body.rescheduled ? 'I cancelled your earlier free class. ' : ''}I look forward to seeing you on the mat on ${esc(fmt(st, {weekday: 'long', day: 'numeric', month: 'long'}))} at ${esc(timeOf(st))}.` + ADDRESS_HTML;
    render(); window.yogaRefreshStatus?.();
  } catch (err) {
    $('fpay').disabled = false; total();
    if (err.message === 'FREE_CLASS_BOOKED') {
      rescheduleOk = true;
      $('ferr').innerHTML = `<b>You already have a free class booked:</b> ${esc(err.details || 'an upcoming class')}. Would you like to cancel that booking and book this class instead?`;
      $('fpay').textContent = 'Yes, cancel it and book this class';
      return;
    }
    if (err.message === 'LOGIN_TO_RESCHEDULE') { rescheduleOk = false; $('ferr').textContent = 'To move your free class, please log in first with the email you booked with, then try again.'; return; }
    if (err.message === 'LAST_CHANCE_CONFIRM') {
      lastChanceOk = true;
      $('ferr').innerHTML = '<b>Please note:</b> you booked a free class before and did not come. This is your last chance to book a First Class Free. If you can make it, tap the button again to confirm.';
      $('fpay').textContent = 'Book my last free class';
      return;
    }
    /* An unexpected error: show a short reason so it can be looked into, and keep the details in the browser console. */
    console.error('First Class Free booking failed', err);
    $('ferr').textContent = FREE_ERRORS[err.message] || 'Something went wrong and you are not booked yet. Please try again. (' + String(err && (err.message || err.name) || 'unknown').slice(0, 80) + ')';
  }
}

window.yogaOpenCheckout = openCheckout;
load().then(afterPayment);
}
