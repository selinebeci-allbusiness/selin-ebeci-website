(() => {
  "use strict";
  const get = (id) => document.getElementById(id);
  const root = get("classes");
  if (!root) return;
  const url = "https://tcglzmwtmkylvhrxxosg.supabase.co";
  const key = "sb_publishable_RHOEkqHvd8CshT8TGewO9Q_Av9JtgDG";
  const endpoint = url + "/functions/v1/coorabell";
  const date = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit",
  });
  const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
  const authForm = get("yoga-auth-form");
  const modal = get("yoga-class-dialog");
  const classNote = get("yoga-class-note");
  const messages = {
    unavailable: "That class is no longer available. Please try another class.",
    no_package: "Choose a plan below to book this class.",
    already_booked: "You already have a booking for this class.",
    membership_exists: "You already have a yoga membership. Use it to book or contact Selin to change your plan.",
    checkout_in_progress: "You already have a checkout in progress. Finish it, or try again after your place is released.",
    payments_unavailable: "Online payment is temporarily unavailable. Email yoga@selinebeci.com for help.",
    awaiting_payment: "Payment is still being confirmed. Refresh your account shortly.",
    not_paid: "Payment has not been completed.",
    payment_recorded: "Your payment was recorded. Check My classes or choose another available class using your plan.",
    sign_in: "Sign in with a verified student email to continue.",
  };
  let auth;
  let session = null;
  let account = null;
  let schedule;
  let preferredPlan = "";
  let wantedClass = "";
  let authMode = "sign-in";
  let stripeCheckout;
  let classLoading = false;

  function make(tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }

  function button(text, action, cls = "btn ghost") {
    const el = make("button", text, cls);
    el.type = "button";
    el.addEventListener("click", async () => {
      el.disabled = true;
      try { await action(); }
      catch (_) { (modal.open ? get("yoga-checkout-status") : get("yoga-status")).textContent = "Something went wrong. Please try again."; }
      finally { el.disabled = false; }
    });
    return el;
  }

  async function api(action, fields = {}) {
    const token = action ? (await auth.auth.getSession()).data.session?.access_token : null;
    const reply = await fetch(endpoint, action ? {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + (token || ""), apikey: key },
      body: JSON.stringify({ action, ...fields }),
    } : {});
    return await reply.json();
  }

  function status(message) { get("yoga-status").textContent = message; }
  function checkout(message) { get("yoga-checkout-status").textContent = message; }

  async function refreshClasses() {
    if (classLoading) return;
    classLoading = true;
    try {
      const next = await api(null);
      if (!Array.isArray(next.classes) || !Array.isArray(next.plans)) throw Error("Timetable unavailable");
      schedule = next;
      renderClasses();
    } catch (_) {
      classNote.textContent = "The timetable is temporarily unavailable. Email yoga@selinebeci.com for class information.";
    } finally { classLoading = false; }
  }

  function renderClasses() {
    const selected = schedule.plans.find(plan => plan.slug === preferredPlan);
    const label = get("yoga-plan-label");
    label.hidden = !selected;
    label.textContent = selected ? "Selected plan: " + selected.name : "";
    const list = get("yoga-class-list");
    list.replaceChildren();
    classNote.textContent = schedule.classes.length
      ? "Class times are shown in Coorabell local time."
      : "The first class is Thursday 21 January 2027. Booking opens when class times are published.";
    for (const item of schedule.classes) {
      const row = make("article", null, "yoga-class");
      const details = make("div");
      details.append(make("strong", item.title), make("p", date.format(new Date(item.starts_at)) + " · " + (item.location || "Coorabell Hall")));
      const booked = account?.bookings?.some(record => record.class_id === item.id && record.status === "booked");
      const action = booked ? make("span", "Booked") : button(item.available ? "Choose class" : "Join waitlist", () => chooseClass(item));
      row.append(details, action);
      list.append(row);
    }
  }

  async function chooseClass(item) {
    if (!session) {
      wantedClass = item.id;
      status("Sign in or create an account to continue booking.");
      get("student-login").scrollIntoView();
      authForm.elements.email.focus({ preventScroll: true });
      return;
    }
    if (!item.available) {
      const r = await api("waitlist", { session: item.id });
      status(r.status === "waitlisted" ? "You are on the waitlist for this class." : r.status === "available" ? "A place is available. Choose the class to book." : messages[r.status || r.error] || "The waitlist is unavailable.");
      await refreshClasses();
      return;
    }
    get("yoga-class-title").textContent = item.title + " · " + date.format(new Date(item.starts_at));
    const choices = get("yoga-class-choice");
    choices.replaceChildren();
    checkout("");
    if (!modal.open) modal.showModal();
    const hasPlan = account?.passes?.length || account?.memberships?.some(row => row.status === "active");
    if (hasPlan) choices.append(button("Book with my plan", async () => {
      const r = await api("book", { session: item.id });
      if (r.status === "booked") {
        modal.close();
        status("Your class is booked.");
        await refreshAccount();
        await refreshClasses();
      } else checkout(messages[r.status || r.error] || "Booking is temporarily unavailable.");
    }, "btn"));
    for (const plan of schedule.plans) {
      const label = make("label");
      const radio = make("input");
      radio.type = "radio";
      radio.name = "yoga-purchase-plan";
      radio.value = plan.slug;
      radio.checked = plan.slug === (preferredPlan || schedule.plans[0]?.slug);
      label.append(radio, document.createTextNode(" " + plan.name + " · " + money.format(plan.price_cents / 100) + (plan.billing_interval ? " per week" : " per class")));
      choices.append(label);
    }
    if (schedule.plans.length) choices.append(button("Continue to payment", async () => {
      const chosen = choices.querySelector("input:checked")?.value;
      if (!chosen) { checkout("Choose a plan to continue."); return; }
      const r = await api("checkout", { session: item.id, plan: chosen });
      if (r.error) { checkout(messages[r.error] || "Payment could not open. Please try again."); return; }
      if (r.clientSecret && r.publishableKey && window.Stripe) {
        const stripe = window.Stripe(r.publishableKey);
        stripeCheckout = await stripe.initEmbeddedCheckout({
          clientSecret: r.clientSecret,
          onComplete: () => { finishCheckout(r.session).catch(() => checkout("Could not confirm your payment. Refresh My classes shortly.")); },
        });
        choices.hidden = true;
        stripeCheckout.mount("#yoga-stripe");
      } else if (r.url && new URL(r.url).hostname === "checkout.stripe.com") {
        location.assign(r.url);
      } else checkout("Payment could not open. Please try again.");
    }, "btn"));
  }

  async function finishCheckout(checkoutId) {
    const r = await api("confirm", { session: checkoutId });
    const message = r.status === "booked" ? "Payment received. Your class is booked." : messages[r.status || r.error] || "Your payment could not be confirmed yet.";
    if (modal.open) modal.close();
    status(message);
    const next = new URL(location.href);
    next.searchParams.delete("yoga_checkout");
    history.replaceState(null, "", next);
    await refreshAccount();
    await refreshClasses();
  }

  async function refreshAccount() {
    const panel = get("yoga-account");
    panel.replaceChildren();
    authForm.hidden = Boolean(session);
    get("yoga-sign-out").hidden = !session;
    panel.hidden = !session;
    get("yoga-login-title").textContent = session ? "My classes" : "Student login";
    get("yoga-account-link").textContent = session ? "My classes" : "Student login";
    if (!session) { account = null; if (schedule) renderClasses(); return; }
    account = await api("account");
    if (account.error) {
      status(messages[account.error] || "Your account is temporarily unavailable.");
      return;
    }
    if (schedule) renderClasses();
    for (const pass of account.passes) panel.append(make("p", pass.name + " · " + pass.remaining + " remaining"));
    for (const membership of account.memberships) panel.append(make("p", membership.name + " · " + membership.status.replace("_", " ")));
    if (account.memberships.length) panel.append(button("Manage membership", async () => {
      const portal = await api("manage_membership");
      if (portal.url && new URL(portal.url).hostname === "billing.stripe.com") location.assign(portal.url);
      else status("Email yoga@selinebeci.com for help with your membership.");
    }));
    const upcoming = account.bookings.filter(row => row.status === "booked" && new Date(row.starts_at) > new Date());
    if (!upcoming.length) panel.append(make("p", "You have no upcoming classes."));
    for (const row of upcoming) {
      const item = make("article", null, "yoga-class");
      const caption = make("div");
      caption.append(make("strong", row.title), make("p", date.format(new Date(row.starts_at))));
      item.append(caption, button("Cancel class", async () => {
        if (!window.confirm("Cancel this class? Cancellations within 12 hours still count toward your plan.")) return;
        const r = await api("cancel", { booking: row.id, acceptLate: true });
        status(r.status === "canceled" ? "Your class has been canceled." : messages[r.error || r.status] || "This class could not be canceled.");
        await refreshAccount();
        await refreshClasses();
      }));
      panel.append(item);
    }
  }

  function setAuthMode(mode) {
    authMode = mode;
    const password = authForm.elements.password;
    const needPassword = mode !== "reset";
    get("yoga-password-field").hidden = !needPassword;
    authForm.elements.email.parentElement.hidden = mode === "recovery";
    authForm.elements.email.required = mode !== "recovery";
    password.required = needPassword;
    password.autocomplete = mode === "sign-in" ? "current-password" : "new-password";
    get("yoga-auth-submit").textContent = { "sign-in": "Sign in", reset: "Send reset link", recovery: "Set new password" }[mode];
    get("yoga-create-account").hidden = mode === "recovery";
    get("yoga-reset-password").textContent = mode === "sign-in" ? "Forgot password?" : "Back to sign in";
  }

  async function submitAuth(mode) {
    const email = authForm.elements.email.value;
    const password = authForm.elements.password.value;
    const redirect = "https://www.selinebeci.com/yoga/";
    let result;
    if (mode === "reset") result = await auth.auth.resetPasswordForEmail(email, { redirectTo: redirect });
    else if (mode === "recovery") result = await auth.auth.updateUser({ password });
    else if (mode === "create") result = await auth.auth.signUp({ email, password, options: { emailRedirectTo: redirect } });
    else result = await auth.auth.signInWithPassword({ email, password });
    if (result.error) { status(result.error.message); return; }
    authForm.elements.password.value = "";
    if (mode === "create" && !result.data.session) status("Check your email to confirm your account, then return here to book.");
    else if (mode === "reset") status("Check your email for a password reset link.");
    else if (mode === "recovery") {
      setAuthMode("sign-in");
      session = (await auth.auth.getSession()).data.session;
      status("Your password has been updated.");
      await refreshAccount();
    }
  }

  modal.addEventListener("close", () => {
    if (stripeCheckout) stripeCheckout.destroy();
    stripeCheckout = undefined;
    get("yoga-class-choice").hidden = false;
    get("yoga-stripe").replaceChildren();
  });

  for (const link of document.querySelectorAll("[data-yoga-plan]")) link.addEventListener("click", () => {
    preferredPlan = link.dataset.yogaPlan;
    if (schedule) renderClasses();
  });

  refreshClasses();
  if (!window.supabase) { status("Student login is temporarily unavailable."); return; }
  auth = window.supabase.createClient(url, key, { auth: { storageKey: "coorabell-yoga-students" } });
  authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    get("yoga-auth-submit").disabled = true;
    try { await submitAuth(authMode); }
    catch (_) { status("Please try again."); }
    finally { get("yoga-auth-submit").disabled = false; }
  });
  get("yoga-create-account").addEventListener("click", async () => {
    if (!authForm.reportValidity()) return;
    get("yoga-create-account").disabled = true;
    try { await submitAuth("create"); }
    catch (_) { status("Your account could not be created. Please try again."); }
    finally { get("yoga-create-account").disabled = false; }
  });
  get("yoga-reset-password").addEventListener("click", () => setAuthMode(authMode === "sign-in" ? "reset" : "sign-in"));
  get("yoga-sign-out").addEventListener("click", () => auth.auth.signOut());
  auth.auth.onAuthStateChange((event, activeSession) => {
    session = activeSession;
    if (event === "PASSWORD_RECOVERY") { setAuthMode("recovery"); authForm.hidden = false; get("student-login").scrollIntoView(); return; }
    setTimeout(async () => {
      try {
        if (authMode === "recovery") return;
        await refreshAccount();
        const pending = new URLSearchParams(location.search).get("yoga_checkout");
        if (pending && session) await finishCheckout(pending);
        const item = wantedClass && schedule?.classes.find(row => row.id === wantedClass);
        if (item && session) { wantedClass = ""; await chooseClass(item); }
      } catch (_) { status("Your account could not load. Please try again."); }
    }, 0);
  });
})();
