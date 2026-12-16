/* Mobile number above the Stripe payment form. It is required: the payment form only opens
   once a valid mobile is in the box. A number already on file fills the box and the form opens straight away.
   yogaPayGate({mount, phone, open(phone) -> checkout id (mounts Stripe; throws Error with a message to show), save(checkoutId, phone)}) */
(function () {
  const digits = v => String(v || '').replace(/\D/g, '');
  /* Typing: open the form only once the number looks complete (e.g. 0412 345 678 or +61 412 345 678). */
  const complete = v => { const d = digits(v); return (d[0] === '0' && d.length === 10) || (d.startsWith('61') && d.length === 11) || (/^\s*\+/.test(v) && !d.startsWith('61') && d.length >= 9 && d.length <= 15); };
  /* Leaving the box or pressing Enter: accept any reasonable number. */
  const valid = v => { const d = digits(v); return d.length >= 8 && d.length <= 15; };
  window.yogaPayGate = function (o) {
    const parent = o.mount.parentNode;
    let wrap = parent.querySelector('.pay-mobile');
    if (!wrap) {
      wrap = document.createElement('div'); wrap.className = 'pay-mobile';
      wrap.innerHTML = '<label class="field"><span>Mobile <b class="req">*</b></span><input type="tel" autocomplete="tel" inputmode="tel" required placeholder="0412 345 678"></label><p class="pay-mobile-hint" role="status"></p>';
      parent.insertBefore(wrap, o.mount);
    }
    const old = wrap.querySelector('input'), inp = old.cloneNode(false), hint = wrap.querySelector('.pay-mobile-hint');
    old.replaceWith(inp);
    inp.value = o.phone || '';
    let checkoutId = null, saved = '', busy = false, timer = 0;
    const say = (t, err) => { hint.textContent = t || ''; hint.classList.toggle('err', !!err); };
    const ASK = 'Please add your mobile number to continue to payment.';
    o.mount.classList.add('pay-wait');
    const go = async () => {
      if (busy || checkoutId) return;
      busy = true; say('Opening secure payment…');
      try { checkoutId = await o.open(inp.value.trim()); saved = inp.value.trim(); say(''); o.mount.classList.remove('pay-wait'); }
      catch (e) { say(e.message, true); }
      finally { busy = false; }
    };
    const commit = () => {
      if (!valid(inp.value)) { say(inp.value.trim() ? 'Please enter a valid mobile number.' : ASK, true); return; }
      if (!checkoutId) return go();
      if (inp.value.trim() !== saved) { saved = inp.value.trim(); Promise.resolve(o.save(checkoutId, saved)).then(() => say('Mobile number updated.')).catch(() => {}); }
    };
    inp.addEventListener('input', () => {
      clearTimeout(timer);
      if (checkoutId) return;
      say(complete(inp.value) ? '' : ASK);
      if (complete(inp.value)) timer = setTimeout(go, 500);
    });
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
    if (valid(inp.value)) go();
    else { say(ASK); setTimeout(() => inp.focus(), 60); }
  };
})();
