/* Yoga with Selin: student login (email and password, or Google) and what the logged-in student has.
   Same as Bloom Yoga Ballina's timetable login, on the Selin Ebeci Supabase project (schema "yoga"). */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const SB_URL = 'https://tcglzmwtmkylvhrxxosg.supabase.co';
const SB_KEY = 'sb_publishable_RHOEkqHvd8CshT8TGewO9Q_Av9JtgDG';
const sb = createClient(SB_URL, SB_KEY, {db: {schema: 'yoga'}, auth: {persistSession: true, detectSessionInUrl: true}});
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let mode = 'in', user = null;
const here = () => location.href.split('#')[0].split('?')[0];

function setMode(m) {
  mode = m;
  $('tabIn').setAttribute('aria-pressed', m === 'in'); $('tabUp').setAttribute('aria-pressed', m === 'up');
  document.querySelectorAll('#aform .up').forEach(el => el.hidden = m !== 'up'); $('aforgot').hidden = m !== 'in';
  $('apassLabel').textContent = m === 'up' ? 'New password' : 'Password';
  $('agoogleLabel').textContent = m === 'up' ? 'Create account with Google' : 'Continue with Google';
  $('aOpt1').textContent = m === 'up' ? 'Option 1: Create account with Google' : 'Option 1: Log in with Google';
  $('aOpt2').textContent = m === 'up' ? 'Option 2: Create account with your email' : 'Option 2: Log in with your email';
  $('atitle').textContent = m === 'up' ? 'Create your account' : 'Welcome back';
  $('apass').autocomplete = m === 'up' ? 'new-password' : 'current-password';
  $('asubmit').textContent = m === 'up' ? 'Create my account' : 'Log in';
  $('aerr').textContent = ''; $('amsg').style.display = 'none';
}
const openAuth = () => { setMode('in'); $('authSheet').classList.add('open'); document.documentElement.classList.add('yt-lock'); $('aemail').focus(); };
window.yogaOpenAuth = openAuth;
const closeAuth = () => { $('authSheet').classList.remove('open'); if (!$('sheet').classList.contains('open')) document.documentElement.classList.remove('yt-lock'); };
const say = t => { $('amsg').textContent = t; $('amsg').style.display = 'block'; };
const nameOf = u => u?.user_metadata?.full_name || u?.user_metadata?.name || '';

function paintBar() {
  $('authbar').innerHTML = user
    ? `<span>Hi ${esc(nameOf(user).split(' ')[0] || user.email)}</span><a class="ghost" href="/yoga/account/">My Account</a><button class="ghost" id="logoutBtn" type="button">Log out</button>`
    : `<button class="ghost" id="loginBtn" type="button">Log in</button>`;
}
function prefill() {
  if (!user) return;
  if (nameOf(user)) $('fname').value = nameOf(user);
  $('femail').value = user.email || '';
  if (!$('fphone').value) $('fphone').value = user.user_metadata?.phone || '';
}

const GOOGLE_ICON = $('agoogle').querySelector('svg').outerHTML;
/* Sign-in choices inside the Book now window. */
function paintWho() {
  const box = $('cwho'); if (!box) return;
  if (user) {
    box.className = 'who in';
    box.innerHTML = `<p>Booking as <b>${esc(nameOf(user) || user.email)}</b></p><button class="link" id="cswitch" type="button">Not you?</button>`;
    $('cguest').hidden = true; $('cacct').hidden = true;
    prefill();
    /* Logged in (e.g. with Google) but no mobile number on file yet: ask for it here. */
    const haveId = !!($('fname').value.trim() && $('femail').value.trim());
    /* Logged in without a mobile on file (e.g. with Google): ask for it, First Class Free included, so they can get a text. */
    const needPhone = !window.yogaPhone && !user.user_metadata?.phone;
    document.querySelectorAll('#guestFields .gf-id').forEach(el => el.hidden = haveId);
    $('guestFields').hidden = haveId && !needPhone;
    $('guestFields').dataset.needPhone = needPhone ? '1' : '';
    $('guestFields').classList.toggle('only-phone', haveId);
  } else if (freeNow()) {
    $('guestFields').dataset.needPhone = ''; $('guestFields').classList.remove('only-phone'); document.querySelectorAll('#guestFields .gf-id').forEach(el => el.hidden = false);
    /* First Class Free: no password and no account. Just name, email and mobile, then book.
       The booking is saved to their email, so My Account shows it if they log in with that email later. */
    box.className = 'who out';
    box.innerHTML = `<div class="lopt"><p class="lopt-h" id="cOpt1">Quickest: create your account with Google</p>
      <button class="google" id="cgoogle" type="button">${GOOGLE_ICON}<span id="cGoogleLabel">Create account with Google</span></button></div>
      <div class="or big">or just add your details</div>`;
    $('cguest').hidden = false;
    $('cguest').innerHTML = 'Been here before? <button class="link" id="clogin" type="button" style="padding:0">Log in</button>';
    $('cacct').hidden = true; $('guestFields').hidden = false;
  } else {
    box.className = 'who out';
    box.innerHTML = `<div class="lopt"><p class="lopt-h" id="cOpt1">Option 1: Log in with Google</p>
      <button class="google" id="cgoogle" type="button">${GOOGLE_ICON}<span id="cGoogleLabel">Continue with Google</span></button></div>
      <div class="or big">or</div>`;
    $('cguest').hidden = true; $('cacct').hidden = false; $('guestFields').hidden = true;
    $('guestFields').dataset.needPhone = ''; $('guestFields').classList.remove('only-phone'); document.querySelectorAll('#guestFields .gf-id').forEach(el => el.hidden = false);
    setCMode(cmode);
  }
}
function freeNow() {
  return document.documentElement.classList.contains('free-only') || document.querySelector('input[name=opt]:checked')?.value === 'first-class-free';
}
document.addEventListener('yoga:mode', () => paintWho());
$('opts').addEventListener('change', () => paintWho());
/* Booking a free class is usually someone's first visit: open on Create account, with Log in as the option. */
document.addEventListener('yoga:checkout', () => {
  const free = document.documentElement.classList.contains('free-only') || document.querySelector('input[name=opt]:checked')?.value === 'first-class-free';
  cmode = free ? 'up' : 'in'; paintWho();
});

let cmode = 'in';
function setCMode(m) {
  cmode = m;
  document.querySelectorAll('#cacct .cup').forEach(el => el.hidden = m !== 'up');
  $('cPass').autocomplete = m === 'up' ? 'new-password' : 'current-password';
  $('cSwitchText').textContent = m === 'up' ? 'Already have an account?' : 'New here?';
  $('cSwitch').textContent = m === 'up' ? 'Log in' : 'Create an account';
  if ($('cOpt1')) $('cOpt1').textContent = m === 'up' ? 'Option 1: Create account with Google' : 'Option 1: Log in with Google';
  $('cOpt2').textContent = m === 'up' ? 'Option 2: Create account with your email' : 'Option 2: Log in with your email';
  if ($('cGoogleLabel')) $('cGoogleLabel').textContent = m === 'up' ? 'Create account with Google' : 'Continue with Google';
}
$('cSwitch').addEventListener('click', () => { setCMode(cmode === 'up' ? 'in' : 'up'); $('ferr').textContent = ''; });
/* Not logged in yet: log in or create the account first, then carry on with the booking. */
$('form').addEventListener('submit', async e => {
  if (user || $('cacct').hidden) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const err = t => { $('ferr').textContent = t; };
  if ($('rest').inert) return;
  const freeSel = document.querySelector('input[name=opt]:checked')?.value === 'first-class-free';
  if (freeSel && !document.querySelector('input[name=where]:checked')) return err('Please tell us whether you are local or visiting.');
  const email = $('cEmail').value.trim(), pw = $('cPass').value, name = $('cName').value.trim(), phone = $('cPhone').value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) return err('Please add a valid email.');
  if (pw.length < 8) return err('Your password needs at least 8 characters.');
  if (cmode === 'up' && !name) return err('Please add your name.');
  if (cmode === 'up' && pw !== $('cPass2').value) return err('The two passwords don\'t match.');
  err(''); const btn = $('fpay'), label = btn.textContent; btn.disabled = true;
  try {
    if (cmode === 'up') {
      btn.textContent = 'Creating your account…';
      const { data, error } = await sb.auth.signUp({email, password: pw, options: {data: {full_name: name, phone}, emailRedirectTo: here()}});
      if (error) throw new Error(/already registered/i.test(error.message) ? 'You already have an account with this email. Tap "Log in" below.' : error.message);
      if (!data.session) throw new Error('We sent you an email: tap the link in it to confirm your account, then come back to book.');
      user = data.session.user;
    } else {
      btn.textContent = 'Logging in…';
      const { data, error } = await sb.auth.signInWithPassword({email, password: pw});
      if (error) throw new Error(/invalid login/i.test(error.message) ? 'That email and password don\'t match.' : error.message);
      user = data.user;
    }
    $('fname').value = nameOf(user) || name; $('femail').value = user.email || email;
    $('fphone').value = user.user_metadata?.phone || phone;
    paintWho(); btn.disabled = false; btn.textContent = label;
    await loadStatus();
    $('form').requestSubmit();
  } catch (ex) { err(ex.message); btn.disabled = false; btn.textContent = label; }
}, true);

/* What the logged-in student has: their bookings, plans and passes. */
async function loadStatus() {
  window.yogaStatus = null; window.yogaBooked = []; window.yogaProducts = null; window.yogaPhone = null;
  if (user) {
    const bp = await sb.rpc('bookable_products');
    if (!bp.error) window.yogaProducts = bp.data;
    const me = await sb.from('students').select('phone').maybeSingle();
    window.yogaPhone = me.data?.phone || null;
    const bk = await sb.from('class_bookings').select('session_id').in('status', ['booked', 'attended']);
    window.yogaBooked = (bk.data || []).map(b => b.session_id);
    const [m, p] = await Promise.all([
      sb.from('memberships').select('status,started_at,cancel_at,products(name,kind,slug,credits)').eq('status', 'active'),
      sb.from('student_passes').select('credits_total,credits_used,starts_at,expires_at,status,products(name,kind,slug,applies_to)').eq('status', 'active')
    ]);
    const now = new Date().toISOString();
    const mems = (m.data || []).filter(x => x.products?.kind === 'membership');
    const day = d => new Date(d).toLocaleDateString('en-AU', {day: 'numeric', month: 'long', timeZone: 'Australia/Sydney'});
    const usable = (p.data || []).filter(x => (x.products?.applies_to || ['class']).includes('class') && (['drop_in', 'class_pass'].includes(x.products?.kind) || x.products?.slug === '3-for-45') && (!x.expires_at || x.expires_at > now));
    const t = d => new Date(d).getTime();
    /* A plan covers classes from the day it starts (a plan bought ahead starts later), and a cancelled plan
       still covers classes before the end of its paid week (cancel_at). */
    const until = (x, at) => (!x.started_at || t(at) >= t(x.started_at)) && (!x.cancel_at || t(at) < t(x.cancel_at));
    const covers = (x, at) => x.credits_total == null
      ? (!x.starts_at || t(x.starts_at) <= t(at)) && (!x.expires_at || t(at) < t(x.expires_at))
      : x.credits_used < x.credits_total && (!x.expires_at || t(at) < t(x.expires_at));
    /* Unlimited first, then One Class a Week (the database checks that week's class is still free), then a Drop In. */
    const pkgAt = at => {
      const unlimited = mems.find(x => x.products.credits == null && until(x, at));
      const weekly = mems.find(x => x.products.credits != null && until(x, at));
      if (unlimited) return {name: unlimited.products.name, detail: 'Included in your weekly plan.'};
      if (weekly) return {name: weekly.products.name, detail: 'One class each week, included in your plan.'};
      const c = usable.filter(x => covers(x, at)).sort((a, b) => (b.products?.kind === 'drop_in') - (a.products?.kind === 'drop_in'));
      return c[0] ? {name: c[0].products.name, detail: c[0].credits_total == null
        ? 'Unlimited classes until ' + day(new Date(new Date(c[0].expires_at) - 1)) + '.'
        : 'You have ' + (c[0].credits_total - c[0].credits_used) + ' left.'} : null;
    };
    window.yogaStatus = {classPkg: pkgAt(now), pkgAt, day, subscribed: mems.filter(x => !x.cancel_at).map(x => x.products.slug)};
  }
  paintWho();
  document.dispatchEvent(new Event('yoga:status'));
}
window.yogaCancel = async (id, late) => {
  const { data, error } = await sb.rpc('cancel_booking', {p_session_id: id, p_confirm_late: late});
  if (error) throw new Error(error.message);
  loadStatus();
  return data;
};
window.yogaBookWithMine = async id => {
  const { data, error } = await sb.rpc('book_class_with_my_package', {p_session_id: id});
  if (error) throw new Error(error.message);
  loadStatus();
  return data;
};
window.yogaRefreshStatus = () => loadStatus();
window.yogaAccessToken = async () => (await sb.auth.getSession()).data.session?.access_token;
sb.auth.onAuthStateChange((_e, session) => { user = session?.user || null; paintBar(); paintWho(); setTimeout(loadStatus, 0); });
/* "Member login" links (#login) open the login panel straight away. */
sb.auth.getSession().then(({data}) => { if (location.hash === '#login' && !data.session) openAuth(); });

document.addEventListener('click', async e => {
  const a = e.target.closest('[data-yt-login]');
  if (a) { e.preventDefault(); if (user) location.href = '/yoga/account/'; else openAuth(); return; }
  const t = e.target.closest('.yt button'); if (!t) return;
  if (t.id === 'loginBtn' || t.id === 'clogin') openAuth();
  else if (t.id === 'cswitch') { await sb.auth.signOut(); ['fname','femail','fphone'].forEach(i => $(i).value = ''); }
  else if (t.id === 'logoutBtn') await sb.auth.signOut();
  else if (t.id === 'aclose') closeAuth();
  else if (t.id === 'tabIn') setMode('in');
  else if (t.id === 'tabUp') setMode('up');
  else if (t.dataset.id) setTimeout(prefill, 0);
  else if (t.id === 'agoogle' || t.id === 'cgoogle') {
    /* Remember the class, the booking mode (free / holiday) and the chosen option, so the booking carries on after Google. */
    if ($('sheet').classList.contains('open') && $('sheet').dataset.id) sessionStorage.setItem('yogaResume', JSON.stringify({
      id: $('sheet').dataset.id, mode: new URLSearchParams(location.search).get('offer') || 'all',
      opt: document.querySelector('input[name=opt]:checked')?.value || null,
      where: document.querySelector('input[name=where]:checked')?.value || null}));
    const { error } = await sb.auth.signInWithOAuth({provider: 'google', options: {redirectTo: here()}});
    if (error) { (t.id === 'agoogle' ? $('aerr') : $('ferr')).textContent = 'Google sign-in is not available yet. Please use your email for now.'; }
  } else if (t.id === 'aforgot') {
    const email = $('aemail').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) { $('aerr').textContent = 'Type your email above first.'; return; }
    const { error } = await sb.auth.resetPasswordForEmail(email, {redirectTo: here()});
    $('aerr').textContent = error ? error.message : ''; if (!error) say('Check your inbox for a link to set a new password.');
  }
});
$('authSheet').addEventListener('click', e => { if (e.target.id === 'authSheet') closeAuth(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAuth(); });

$('aform').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('aemail').value.trim(), password = $('apass').value, name = $('aname').value.trim(), phone = $('aphone').value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) { $('aerr').textContent = 'Please add a valid email.'; return; }
  if (password.length < 8) { $('aerr').textContent = 'Your password needs at least 8 characters.'; return; }
  if (mode === 'up' && !name) { $('aerr').textContent = 'Please add your name.'; return; }
  if (mode === 'up' && password !== $('apass2').value) { $('aerr').textContent = 'The two passwords don\'t match.'; return; }
  $('aerr').textContent = ''; $('asubmit').disabled = true;
  try {
    if (mode === 'up') {
      const { data, error } = await sb.auth.signUp({email, password, options: {data: {full_name: name, phone}, emailRedirectTo: here()}});
      if (error) throw error;
      if (data.session) closeAuth(); else say('Nearly there. We sent you an email; tap the link in it to finish creating your account.');
    } else {
      const { error } = await sb.auth.signInWithPassword({email, password});
      if (error) throw error;
      closeAuth();
    }
  } catch (err) {
    $('aerr').textContent = /invalid login/i.test(err.message) ? 'That email and password don\'t match.' : err.message || 'Something went wrong. Please try again.';
  } finally { $('asubmit').disabled = false; }
});

/* Password reset links land back here: ask for the new password. */
sb.auth.onAuthStateChange(async ev => {
  if (ev !== 'PASSWORD_RECOVERY') return;
  const pw = prompt('Choose a new password (at least 8 characters)');
  if (pw && pw.length >= 8) await sb.auth.updateUser({password: pw});
});
