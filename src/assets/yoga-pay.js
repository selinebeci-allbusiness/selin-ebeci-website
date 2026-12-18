/* A Mobile box right above the Stripe payment form, on the same screen. The payment form opens straight away;
   until a valid mobile is typed the form can't be clicked (so the number is required), then it unlocks.
   yogaPayGate({mount, phone, open(phone) -> checkout id (mounts Stripe; throws Error with a message to show), save(checkoutId, phone)}) */
(function () {
  const digits = v => String(v || '').replace(/\D/g, '');
  const valid = v => { const d = digits(v); return d.length >= 8 && d.length <= 15; };
  window.yogaPayGate = function (o) {
    const parent = o.mount.parentNode;
    parent.querySelectorAll('.pay-mobile, .pay-lock').forEach(el => el.remove());
    const wrap = document.createElement('div'); wrap.className = 'pay-mobile';
    wrap.innerHTML = '<label class="field"><span>Mobile <b class="req">*</b></span><input type="tel" autocomplete="tel" inputmode="tel" required placeholder="0412 345 678"></label><p class="pay-mobile-hint" role="status"></p>';
    parent.insertBefore(wrap, o.mount);
    /* The lock sits over the payment form while the mobile is missing. */
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    const lock = document.createElement('div'); lock.className = 'pay-lock';
    parent.appendChild(lock);
    const inp = wrap.querySelector('input'), hint = wrap.querySelector('.pay-mobile-hint');
    inp.value = o.phone || '';
    /* Already have their mobile (e.g. from their First Class Free): don't show the box, go straight to payment. */
    if (valid(o.phone)) wrap.hidden = true;
    let checkoutId = null, saved = (o.phone || '').trim();
    const say = (t, err) => { hint.textContent = t || ''; hint.classList.toggle('err', !!err); };
    const place = () => { lock.style.top = o.mount.offsetTop + 'px'; lock.style.height = Math.max(o.mount.offsetHeight, 420) + 'px'; };
    const paint = () => {
      const ok = valid(inp.value);
      lock.hidden = ok; place();
      say(ok ? '' : 'Please add your mobile number to pay.', !ok && inp.value.trim() !== '');
      if (ok && checkoutId && inp.value.trim() !== saved) { saved = inp.value.trim(); Promise.resolve(o.save(checkoutId, saved)).catch(() => {}); }
    };
    lock.addEventListener('click', () => { inp.focus(); say('Please add your mobile number to pay.', true); });
    inp.addEventListener('input', paint);
    inp.addEventListener('change', paint);
    if (window.ResizeObserver) new ResizeObserver(place).observe(o.mount);
    paint();
    if (!valid(inp.value)) setTimeout(() => inp.focus(), 60);
    o.open(valid(inp.value) ? inp.value.trim() : '')
      .then(id => { checkoutId = id; paint(); setTimeout(place, 1500); })
      /* The payment couldn't open (e.g. the 3 for $45 offer isn't open for this account): say why, clearly, where the payment form would be. */
      .catch(e => { lock.remove(); wrap.hidden = true; const m = document.createElement('p'); m.className = 'pay-error'; m.textContent = e.message; o.mount.replaceChildren(m); o.mount.style.minHeight = '0'; });
  };
})();
