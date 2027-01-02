/* Selin Ebeci booking widget. Talks to the Supabase "booking" function.
   Usage: <div class="sb-booking" data-business="selin-ebeci" data-type="strategy"></div>
          (add data-done="/strategy/booked" to send the client to that page, with ?token=, after they book)
          <div class="sb-manage"></div>  (on /booking, reads ?token=)
          <div class="sb-booked"></div>  (on /strategy/booked, reads ?token=)
          <div class="sb-booking" data-business="selin-ebeci" data-type="session-online" data-credit="CODE"></div>
            (package sessions: no contact form, books from the client's package; fires "sbk:booked" on the element) */
(function () {
  "use strict";
  var API = "https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/booking";
  var TZ_KEY = "sbk_tz";
  function validTz(z) { try { new Intl.DateTimeFormat("en-AU", { timeZone: z }); return !!z; } catch (e) { return false; } }
  var savedTz = null; try { savedTz = localStorage.getItem(TZ_KEY); } catch (e) {}
  var clientTz = (validTz(savedTz) && savedTz) || (Intl.DateTimeFormat().resolvedOptions().timeZone) || "Australia/Sydney";
  function setTz(z) { if (!validTz(z)) return; clientTz = z; try { localStorage.setItem(TZ_KEY, z); } catch (e) {} }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === "text") n.textContent = attrs[k];
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) n.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  // Turns whatever the client typed (7/3, 0703, 7 March, 1990-03-07...) into DD/MM. null if it can't tell.
  function normBday(raw) {
    var v = String(raw == null ? "" : raw).trim().toLowerCase();
    if (!v) return "";
    var months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    var mi = -1;
    months.forEach(function (m, i) { if (mi < 0 && new RegExp("\\b" + m).test(v)) mi = i; });
    var nums = (v.match(/\d+/g) || []).map(function (n) { return n; });
    var d = 0, m = 0;
    if (mi >= 0) { m = mi + 1; var dn = nums.filter(function (n) { return n.length <= 2; })[0]; d = dn ? +dn : 0; }
    else if (nums.length === 1) {
      var s = nums[0];
      if (s.length === 8) { s = /^(19|20)/.test(s) ? s.slice(6, 8) + s.slice(4, 6) : s.slice(0, 4); }
      if (s.length === 6) s = s.slice(0, 4);
      if (s.length === 4) { d = +s.slice(0, 2); m = +s.slice(2, 4); }
      else if (s.length === 3) { d = +s.slice(0, 1); m = +s.slice(1, 3); if (m > 12) { d = +s.slice(0, 2); m = +s.slice(2); } }
    } else if (nums.length >= 2) {
      if (nums[0].length === 4 && nums.length >= 3) { d = +nums[2]; m = +nums[1]; }
      else { d = +nums[0]; m = +nums[1]; if (m > 12 && d <= 12) { var t = d; d = m; m = t; } }
    }
    var max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (m < 1 || m > 12 || d < 1 || d > max[m - 1]) return null;
    return (d < 10 ? "0" : "") + d + "/" + (m < 10 ? "0" : "") + m;
  }
  // Selin's private "book now" link (?quick=<code>) lets the person book times inside the usual notice period.
  // Remembered for this browser tab so it survives moving between pages.
  var quick = (function () {
    try {
      var q = new URLSearchParams(location.search).get("quick");
      if (q) sessionStorage.setItem("sbQuick", q);
      return q || sessionStorage.getItem("sbQuick") || "";
    } catch (e) { return new URLSearchParams(location.search).get("quick") || ""; }
  })();
  function get(params) {
    if (quick && params.action === "slots") params.quick = quick;
    return fetch(API + "?" + new URLSearchParams(params)).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Error"); return j; }); });
  }
  function post(body) {
    if (quick && body.action === "book") body.quick = quick;
    return fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) { var err = new Error(j.error || "Error"); err.fieldId = j.field_id; throw err; } return j; }); });
  }
  function fmt(iso, opts) { return new Intl.DateTimeFormat("en-AU", Object.assign({ timeZone: clientTz }, opts)).format(new Date(iso)); }
  function dayKey(iso) { return new Intl.DateTimeFormat("en-CA", { timeZone: clientTz }).format(new Date(iso)); }
  function tzLabel() { try { return fmt(new Date().toISOString(), { timeZoneName: "long" }).split(", ").pop(); } catch (e) { return clientTz; } }
  function tzOffset(z) { try { return new Intl.DateTimeFormat("en-AU", { timeZone: z, timeZoneName: "shortOffset" }).formatToParts(new Date()).filter(function (p) { return p.type === "timeZoneName"; })[0].value; } catch (e) { return ""; } }
  var TZ_FALLBACK = ["Australia/Sydney","Australia/Melbourne","Australia/Brisbane","Australia/Adelaide","Australia/Darwin","Australia/Perth","Australia/Hobart","Pacific/Auckland","Asia/Singapore","Asia/Tokyo","Asia/Dubai","Europe/London","Europe/Paris","Europe/Istanbul","America/New_York","America/Chicago","America/Denver","America/Los_Angeles","UTC"];
  function allZones() { try { var z = Intl.supportedValuesOf("timeZone"); return z && z.length ? z : TZ_FALLBACK; } catch (e) { return TZ_FALLBACK; } }
  // "Times shown in <zone>" where the zone is a link that opens a time zone picker.
  function tzLine(onChange) {
    var wrap = el("p", { class: "sbk-small sbk-tzline" });
    function closed() {
      wrap.innerHTML = "";
      wrap.appendChild(document.createTextNode("Times shown in "));
      wrap.appendChild(el("button", { type: "button", class: "sbk-tzlink", "aria-label": "Change time zone, currently " + tzLabel(), text: tzLabel() + " (" + clientTz.replace(/_/g, " ") + ")", onclick: open }));
      wrap.appendChild(document.createTextNode("."));
    }
    function open() {
      wrap.innerHTML = "";
      var zones = allZones();
      if (zones.indexOf(clientTz) < 0) zones = [clientTz].concat(zones);
      var sel = el("select", { id: "sbk-tz", class: "sbk-tzselect" }, zones.map(function (z) {
        return el("option", { value: z, selected: z === clientTz, text: z.replace(/_/g, " ") + (tzOffset(z) ? " (" + tzOffset(z) + ")" : "") });
      }));
      wrap.appendChild(el("label", { for: "sbk-tz", text: "Your time zone " }));
      wrap.appendChild(sel);
      wrap.appendChild(el("button", { type: "button", class: "sbk-link", text: "Done", onclick: function () { var z = sel.value; if (z !== clientTz) { setTz(z); onChange(); } else closed(); } }));
      sel.addEventListener("change", function () { setTz(sel.value); onChange(); });
      sel.focus();
    }
    closed();
    return wrap;
  }

  function weekView(slots, onPick) {
    var byDay = {};
    slots.forEach(function (s) { var k = dayKey(s.start); (byDay[k] = byDay[k] || []).push(s); });
    var days = [], now = Date.now();
    for (var i = 0; i < 7; i++) days.push(dayKey(new Date(now + i * 86400000).toISOString()));
    Object.keys(byDay).forEach(function (k) { if (days.indexOf(k) < 0) days.push(k); });
    days.sort();
    return el("div", { class: "sbk-week" }, days.map(function (k) {
      var noon = new Date(k + "T12:00:00Z");
      var list = (byDay[k] || []).map(function (s) {
        return el("button", { type: "button", class: "sbk-time", onclick: function () { onPick(s); } }, [fmt(s.start, { hour: "numeric", minute: "2-digit" })]);
      });
      return el("div", { class: "sbk-col" + (list.length ? "" : " is-empty") }, [
        el("div", { class: "sbk-colhead" }, [
          el("span", { class: "sbk-dow", text: new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short" }).format(noon) }),
          el("span", { class: "sbk-date", text: new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", day: "numeric", month: "short" }).format(noon) }),
        ]),
        el("div", { class: "sbk-coltimes" }, list.length ? list : [el("span", { class: "sbk-none", text: "No times" })]),
      ]);
    }));
  }
  var LONG = { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };

  function Booking(root) {
    var business = root.getAttribute("data-business"), type = root.getAttribute("data-type"), credit = root.getAttribute("data-credit");
    var state = { info: null, slots: [], day: null, slot: null };
    root.classList.add("sbk");
    function render(nodes) { root.innerHTML = ""; nodes.forEach(function (n) { if (n) root.appendChild(n); }); }
    function loading(msg) { render([el("p", { class: "sbk-status", role: "status", text: msg || "Loading available times…" })]); }
    function fail(msg) {
      render([el("p", { class: "sbk-error", role: "alert", text: msg }),
        el("p", { class: "sbk-small" }, ["Prefer to book by phone? Call ", el("a", { href: "tel:+61466480926", text: "0466 480 926" }), "."])]);
    }

    function start() {
      loading();
      Promise.all([get({ action: "type", business: business, type: type }), get({ action: "slots", business: business, type: type, days: 7 })])
        .then(function (res) { state.info = res[0]; state.slots = res[1].slots || []; if (detailsFirst()) showDetails(); else showDays(); })
        .catch(function (e) { fail("Sorry, the calendar couldn't load (" + e.message + ")."); });
    }

    // Free sessions (the strategy session): the client gives their contact details first, chooses a time,
    // then answers the client form and confirms.
    // Paid and package bookings keep choosing a time first.
    function detailsFirst() { return !credit && state.info && !state.info.type.price_cents; }

    function showDays() {
      if (!state.slots.length) return fail(credit ? "There are no times available for this kind of session in the next 7 days. Please check back soon." : "There are no times available online this week. Please check back soon.");
      var who = detailsFirst() && state.who;
      render([
        who ? el("p", { class: "sbk-small sbk-who" }, ["Booking for " + who.first_name + " " + who.last_name + " (" + who.email + ") · ",
          el("button", { type: "button", class: "sbk-link", text: "Change details", onclick: function () { showDetails(); } })]) : null,
        el("div", { class: "sbk-head" }, [el("h3", { text: who ? "Now choose a time" : "Choose a time" }), tzLine(showDays)]),
        weekView(state.slots, function (s) { state.slot = s; if (who) showConfirm(); else showForm(); }),
      ]);
    }

    // Step 1 for free sessions: name, email and phone.
    function showDetails(errMsg) {
      var info = state.info, w = state.who || {};
      var form = el("form", { class: "sbk-form", onsubmit: saveDetails }, [
        el("div", { class: "sbk-row" }, [
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-first", text: "First name *" }), el("input", { id: "sbk-first", name: "first_name", autocomplete: "given-name", required: true, value: w.first_name || "" })]),
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-last", text: "Last name *" }), el("input", { id: "sbk-last", name: "last_name", autocomplete: "family-name", required: true, value: w.last_name || "" })]),
        ]),
        el("div", { class: "sbk-row" }, [
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-email", text: "Email *" }), el("input", { id: "sbk-email", name: "email", type: "email", autocomplete: "email", required: true, value: w.email || "" })]),
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-phone", text: "Phone *" }), el("input", { id: "sbk-phone", name: "phone", type: "tel", autocomplete: "tel", required: true, value: w.phone || "" })]),
        ]),
        errMsg ? el("p", { class: "sbk-error", role: "alert", text: errMsg }) : null,
        el("div", { class: "sbk-actions" }, [el("button", { type: "submit", class: "btn", text: "Next: choose a time" })]),
      ]);
      render([
        el("div", { class: "sbk-head" }, [el("h3", { text: "Your details" }),
          el("p", { class: "sbk-small", text: info.type.name + " · " + info.type.duration_minutes + " minutes · Free" })]),
        form,
      ]);
      if (state.who) form.querySelector("button[type=submit]").focus();
    }
    function saveDetails(ev) {
      ev.preventDefault();
      var fd = new FormData(ev.target);
      state.who = { first_name: String(fd.get("first_name")).trim(), last_name: String(fd.get("last_name")).trim(),
        email: String(fd.get("email")).trim(), phone: String(fd.get("phone")).trim(), answers: (state.who && state.who.answers) || {} };
      // Add them to MailerLite straight away (group "Strategy Session - Details Entered"), even if they don't finish booking.
      try {
        fetch(API.replace(/booking$/, "ml-subscribe"), { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
          body: JSON.stringify(Object.assign({ list: "strategy_details", first_name: state.who.first_name, last_name: state.who.last_name, email: state.who.email, phone: state.who.phone },
            window.sbSourceTags ? window.sbSourceTags() : {})) }).catch(function () {});
      } catch (e) {}
      // A past no-show is stopped here, before choosing a time. If the check can't run, carry on: booking checks again.
      var btn = ev.target.querySelector("button[type=submit]");
      if (btn) { btn.disabled = true; btn.textContent = "One moment…"; }
      var w = state.who;
      post({ action: "precheck", business: business, type: type, first_name: w.first_name, last_name: w.last_name, email: w.email, phone: w.phone })
        .then(function (r) { if (r && r.blocked) return blockedMsg(r.message); next(); })
        .catch(next);
      function next() { showDays(); root.scrollIntoView({ behavior: "smooth", block: "start" }); }
    }

    // Step 3 for free sessions: the chosen time, the client form questions, then confirm.
    function showConfirm(errMsg, fieldId) {
      var s = state.slot, info = state.info, w = state.who;
      function keepAnswers() { w.answers = readAnswers(form); }
      var form = el("form", { class: "sbk-form sbk-compactform", onsubmit: submitWithDetails }, [
      ].concat((info.fields || []).length ? [el("div", { class: "sbk-formhead" }, [
          el("h4", { text: (info.form && info.form.name) || "Client form" }),
          info.form && info.form.description ? el("p", { class: "sbk-small", text: info.form.description }) : null,
        ])] : []).concat((info.fields || []).map(field)).concat([
        errMsg && !fieldId ? el("p", { class: "sbk-error", role: "alert", text: errMsg }) : null,
        el("div", { class: "sbk-actions" }, [
          el("button", { type: "submit", class: "btn", text: "Confirm booking" }),
          el("button", { type: "button", class: "sbk-link", text: "Choose a different time", onclick: function () { keepAnswers(); showDays(); } }),
        ]),
      ]));
      // A compact summary, so the questions and the Confirm button fit on the screen.
      render([
        el("div", { class: "sbk-chosen sbk-compact" }, [
          el("p", { class: "sbk-when", text: fmt(s.start, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) + " · Free 30-minute session" }),
          el("p", { class: "sbk-small" }, [w.first_name + " " + w.last_name + " · " + w.email + " · ",
            el("button", { type: "button", class: "sbk-link", text: "Change", onclick: function () { keepAnswers(); showDetails(); } })]),
        ]),
        form,
      ]);
      // Bring back answers given earlier, if they went back to change the time or their details.
      Object.keys(w.answers || {}).forEach(function (k) {
        var inp = form.querySelector('[name="' + k + '"]');
        if (inp) { if (inp.type === "checkbox") inp.checked = true; else { inp.value = w.answers[k]; inp.dispatchEvent(new Event("input")); } }
      });
      if (fieldId) flagField(form, fieldId, errMsg);
      else root.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    function readAnswers(form) {
      var fd = new FormData(form), answers = {};
      (state.info.fields || []).forEach(function (f) { var v = fd.get(f.id); if (v !== null && v !== "") answers[f.id] = f.field_type === "birthday" ? (normBday(v) || v) : v; });
      return answers;
    }
    function submitWithDetails(ev) {
      ev.preventDefault();
      var form = ev.target, fd = new FormData(form), w = state.who, btn = form.querySelector("button[type=submit]");
      form.querySelectorAll(".sbk-invalid").forEach(function (n) { n.classList.remove("sbk-invalid"); var m = n.querySelector(".sbk-fieldmsg"); if (m) m.remove(); });
      var wrong = (state.info.fields || []).filter(function (f) { return f.must_answer && String(fd.get(f.id) || "").toLowerCase() !== String(f.must_answer).toLowerCase(); })[0];
      if (wrong) return flagField(form, wrong.id, wrong.must_message || "Please check this answer.");
      w.answers = readAnswers(form);
      btn.disabled = true; btn.textContent = "Booking…";
      var payload = { action: "book", business: business, type: type, start: state.slot.start, timezone: clientTz,
        first_name: w.first_name, last_name: w.last_name, email: w.email, phone: w.phone, coupon: "", answers: w.answers };
      post(payload)
        .then(function (r) { booked(r, payload, w.email, { first_name: w.first_name, last_name: w.last_name, phone: w.phone }); })
        .catch(function (e) {
          if (e.fieldId) return showConfirm(e.message, e.fieldId);
          if (/taken/i.test(e.message)) { state.slots = state.slots.filter(function (x) { return x.start !== state.slot.start; }); fail2(e.message); }
          else showConfirm(e.message);
        });
    }

    function field(f) {
      if (f.field_type === "checkbox") return checkField(f);
      var id = "sbk-f-" + f.id, label = el("label", { for: id, text: f.label + (f.required ? " *" : "") }), input;
      if (f.field_type === "yesno") {
        input = el("select", { id: id, name: f.id, required: f.required }, [el("option", { value: "", text: "Please choose" }), el("option", { value: "yes", text: "Yes" }), el("option", { value: "no", text: "No" })]);
      } else if (f.field_type === "dropdown") {
        input = el("select", { id: id, name: f.id, required: f.required }, [el("option", { value: "", text: "Please choose" })].concat((f.options || []).map(function (o) { return el("option", { value: o, text: o }); })));
      } else if (f.field_type === "textarea") {
        // Starts small (one line) and grows as the client types, so the form doesn't look long.
        input = el("textarea", { id: id, name: f.id, rows: "1", required: f.required,
          oninput: function (ev) { var t = ev.target; t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; } });
      } else if (f.field_type === "birthday") {
        input = el("input", { id: id, name: f.id, type: "text", placeholder: "DD/MM", autocomplete: "off", required: f.required,
          onblur: function (ev) { var n = normBday(ev.target.value); if (n) ev.target.value = n; } });
      } else {
        input = el("input", { id: id, name: f.id, type: "text", required: f.required });
      }
      return el("div", { class: "sbk-field" }, [label, input]);
    }
    function checkField(f) {
      var id = "sbk-f-" + f.id, o = f.options || {}, text = [f.label];
      if (o.link_url) {
        var parts = f.label.split(o.link_text || "\u0000");
        text = parts.length > 1 ? [parts[0], el("a", { href: o.link_url, target: "_blank", rel: "noopener", text: o.link_text }), parts.slice(1).join(o.link_text)] : [f.label, " ", el("a", { href: o.link_url, target: "_blank", rel: "noopener", text: "Read them here" })];
      }
      return el("div", { class: "sbk-field sbk-check" }, [el("label", { for: id }, [
        el("input", { id: id, name: f.id, type: "checkbox", value: "yes", required: f.required }),
        el("span", {}, text.concat(f.required ? [" *"] : [])),
      ])]);
    }

    function showForm(errMsg) {
      if (credit) return showCreditConfirm(errMsg);
      var s = state.slot, info = state.info;
      var form = el("form", { class: "sbk-form", novalidate: false, onsubmit: submit }, [
        el("div", { class: "sbk-row" }, [
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-first", text: "First name *" }), el("input", { id: "sbk-first", name: "first_name", autocomplete: "given-name", required: true })]),
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-last", text: "Last name *" }), el("input", { id: "sbk-last", name: "last_name", autocomplete: "family-name", required: true })]),
        ]),
        el("div", { class: "sbk-row" }, [
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-email", text: "Email *" }), el("input", { id: "sbk-email", name: "email", type: "email", autocomplete: "email", required: true })]),
          el("div", { class: "sbk-field" }, [el("label", { for: "sbk-phone", text: "Phone *" }), el("input", { id: "sbk-phone", name: "phone", type: "tel", autocomplete: "tel", required: true })]),
        ]),
        info.type.price_cents ? el("div", { class: "sbk-field sbk-coupon" }, [el("label", { for: "sbk-coupon", text: "Coupon code" }), el("input", { id: "sbk-coupon", name: "coupon", autocomplete: "off", autocapitalize: "characters", spellcheck: "false" })]) : null,
      ].concat((info.fields || []).length ? [el("div", { class: "sbk-formhead" }, [
          el("h4", { text: (info.form && info.form.name) || "Client form" }),
          info.form && info.form.description ? el("p", { class: "sbk-small", text: info.form.description }) : null,
        ])] : []).concat((info.fields || []).map(field)).concat([
        errMsg ? el("p", { class: "sbk-error", role: "alert", text: errMsg }) : null,
        el("div", { class: "sbk-actions" }, [
          el("button", { type: "submit", class: "btn", text: "Confirm booking" }),
          el("button", { type: "button", class: "sbk-link", text: "Choose a different time", onclick: showDays }),
        ]),
      ]));
      render([
        el("div", { class: "sbk-chosen" }, [
          el("span", { class: "label", text: "Your session" }),
          el("p", { class: "sbk-when", text: fmt(s.start, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) }),
          el("p", { class: "sbk-small", text: info.type.name + " · " + info.type.duration_minutes + " minutes · " + (info.type.price_cents ? "$" + (info.type.price_cents / 100) : "Free") }),
        ]),
        form,
      ]);
      root.querySelector("#sbk-first").focus();
    }

    // Package session: the client is already known from their private link, so just confirm the time.
    function showCreditConfirm(errMsg) {
      var s = state.slot, info = state.info;
      var form = el("form", { class: "sbk-form", onsubmit: submitCredit }, [
        errMsg ? el("p", { class: "sbk-error", role: "alert", text: errMsg }) : null,
        el("div", { class: "sbk-actions" }, [
          el("button", { type: "submit", class: "btn", text: "Confirm booking" }),
          el("button", { type: "button", class: "sbk-link", text: "Choose a different time", onclick: showDays }),
        ]),
      ]);
      render([
        el("div", { class: "sbk-chosen" }, [
          el("span", { class: "label", text: "Your session" }),
          el("p", { class: "sbk-when", text: fmt(s.start, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) }),
          el("p", { class: "sbk-small", text: info.type.name + " · " + info.type.duration_minutes + " minutes · from your package" }),
        ]),
        form,
      ]);
      form.querySelector("button[type=submit]").focus();
    }
    function submitCredit(ev) {
      ev.preventDefault();
      var form = ev.target, btn = form.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "Booking…";
      post({ action: "book", business: business, type: type, start: state.slot.start, timezone: clientTz, credit: credit })
        .then(function (r) {
          render([el("div", { class: "sbk-done", role: "status" }, [
            el("span", { class: "label", text: "You're booked" }),
            el("h3", { text: fmt(r.booking.start, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) }),
            el("p", { text: "Thank you. Your confirmation email and calendar invite are on their way." }),
            r.booking.video_link ? el("p", {}, ["Join online: ", el("a", { href: r.booking.video_link, target: "_blank", rel: "noopener", text: r.booking.video_link })]) : null,
          ])]);
          root.dispatchEvent(new CustomEvent("sbk:booked", { bubbles: true, detail: r }));
        })
        .catch(function (e) {
          if (/taken/i.test(e.message)) { state.slots = state.slots.filter(function (x) { return x.start !== state.slot.start; }); fail2(e.message); }
          else showCreditConfirm(e.message);
        });
    }

    function submit(ev) {
      ev.preventDefault();
      var form = ev.target, fd = new FormData(form), answers = {};
      form.querySelectorAll(".sbk-invalid").forEach(function (n) { n.classList.remove("sbk-invalid"); var m = n.querySelector(".sbk-fieldmsg"); if (m) m.remove(); });
      var wrong = (state.info.fields || []).filter(function (f) { return f.must_answer && String(fd.get(f.id) || "").toLowerCase() !== String(f.must_answer).toLowerCase(); })[0];
      if (wrong) return flagField(form, wrong.id, wrong.must_message || "Please check this answer.");
      (state.info.fields || []).forEach(function (f) { var v = fd.get(f.id); if (v !== null && v !== "") answers[f.id] = f.field_type === "birthday" ? (normBday(v) || v) : v; });
      var btn = form.querySelector("button[type=submit]"); btn.disabled = true; btn.textContent = "Booking…";
      var payload = { action: "book", business: business, type: type, start: state.slot.start, timezone: clientTz,
        first_name: fd.get("first_name"), last_name: fd.get("last_name"), email: fd.get("email"), phone: fd.get("phone"), coupon: (fd.get("coupon") || "").trim(), answers: answers };
      post(payload)
        .then(function (r) { booked(r, payload, fd.get("email"), { first_name: fd.get("first_name"), last_name: fd.get("last_name"), phone: fd.get("phone") }); })
        .catch(function (e) {
          if (e.fieldId) { btn.disabled = false; btn.textContent = "Confirm booking"; return flagField(form, e.fieldId, e.message); }
          if (/taken/i.test(e.message)) { state.slots = state.slots.filter(function (x) { return x.start !== state.slot.start; }); fail2(e.message); }
          else { btn.disabled = false; btn.textContent = "Confirm booking"; var p = form.querySelector(".sbk-error") || el("p", { class: "sbk-error", role: "alert" }); p.textContent = e.message; form.insertBefore(p, form.querySelector(".sbk-actions")); }
        });
    }
    function flagField(form, fieldId, msg) {
      var input = form.querySelector('[name="' + fieldId + '"]'), box = input && input.closest(".sbk-field");
      if (!box) return;
      box.classList.add("sbk-invalid");
      box.appendChild(el("p", { class: "sbk-fieldmsg", role: "alert", text: msg }));
      box.scrollIntoView({ behavior: "smooth", block: "center" });
      input.focus({ preventScroll: true });
      input.addEventListener("change", function () { box.classList.remove("sbk-invalid"); var m = box.querySelector(".sbk-fieldmsg"); if (m) m.remove(); }, { once: true });
    }
    function fail2(msg) { showDays(); root.insertBefore(el("p", { class: "sbk-error", role: "alert", text: msg }), root.firstChild); }

    // What the server said about a booking attempt: booked, blocked, or they already have a strategy session.
    function booked(r, payload, email, who) {
      if (r.blocked) return blockedMsg(r.message);
      if (r.existing) return existingMsg(r.existing, payload, email, who);
      done(r.booking, email, who);
    }
    function existingMsg(x, payload, email, who) {
      var when = function (iso) { return fmt(iso, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }); };
      var err = el("p", { class: "sbk-error", role: "alert", hidden: true });
      function keep() {
        render([el("div", { class: "sbk-done", role: "status" }, [
          el("span", { class: "label", text: "Your session stays the same" }),
          el("h3", { text: when(x.start) }),
          el("p", { text: "Your original confirmation email has the details and the link to join. I look forward to meeting you!" }),
        ])]);
        root.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      function move(ev) {
        var btn = ev.target; btn.disabled = true; btn.textContent = "Moving…";
        post(Object.assign({}, payload, { existing: "move" }))
          .then(function (r) { booked(r, payload, email, who); })
          .catch(function (e) {
            if (/taken/i.test(e.message)) { state.slots = state.slots.filter(function (s) { return s.start !== payload.start; }); return fail2(e.message); }
            btn.disabled = false; btn.textContent = "Move it to the new time"; err.textContent = e.message; err.hidden = false;
          });
      }
      render([el("div", { class: "sbk-done sbk-existing", role: "status" }, [
        el("span", { class: "label", text: "You already have a strategy session booked" }),
        el("h3", { text: when(x.start) }),
        el("p", { class: "sbk-small", text: x.type }),
      ].concat(x.can_move ? [
        el("p", {}, ["You've just chosen ", el("strong", { text: when(payload.start) }), ". Would you like to move your session to this new time, or keep the one you already have?"]),
        err,
        el("div", { class: "sbk-actions", style: "justify-content:center;flex-wrap:wrap" }, [
          el("button", { type: "button", class: "btn", text: "Move it to the new time", onclick: move }),
          el("button", { type: "button", class: "sbk-link", text: "Keep my existing time", onclick: keep }),
        ]),
      ] : [
        el("p", { text: "It's less than 24 hours away, so it can't be moved online. If you need to change it, please " + x.contact + "." }),
        el("div", { class: "sbk-actions", style: "justify-content:center" }, [el("button", { type: "button", class: "btn", text: "Keep my existing time", onclick: keep })]),
      ]))]);
      root.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    function blockedMsg(msg) {
      render([el("div", { class: "sbk-done sbk-blocked", role: "status" }, [
        el("span", { class: "label", text: "We can't book this session" }),
      ].concat(String(msg || "").split(/\n\s*\n/).map(function (para, i) {
        para = para.trim();
        // A short first line without a full stop is shown as a subheading.
        return i === 0 && para.length < 60 && !/[.!?]$/.test(para) ? el("h4", { class: "sbk-blocked-sub", text: para }) : el("p", { text: para });
      })).concat([
        el("p", { class: "sbk-small", text: "If you have any questions, please get in touch." }),
      ]))]);
      root.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    function done(b, email, who) {
      var donePage = root.getAttribute("data-done");
      if (donePage && b.token) {
        // The link stays here in case the browser doesn't follow the redirect, or the client comes back to this page.
        var href = donePage + "?token=" + encodeURIComponent(b.token);
        render([el("div", { class: "sbk-done", role: "status" }, [
          el("span", { class: "label", text: "You're booked" }),
          el("p", {}, [el("a", { href: href, text: "See your booking details" })]),
        ])]);
        // Tell Meta a session was booked: the pixel, and the Conversions API with the name, email and phone
        // (hashed on the server before they go to Meta). Then give it a moment to send before leaving.
        if (window.sbTrack) { try { window.sbTrack("Schedule", Object.assign({ email: email }, who || {})); } catch (e) {} }
        else if (window.fbq) { try { window.fbq("track", "Schedule"); } catch (e) {} }
        if (window.sbSource) window.sbSource("booking", { token: b.token }); // which ad the booking came from
        setTimeout(function () { location.assign(href); }, window.fbq ? 600 : 0);
        return;
      }
      render([el("div", { class: "sbk-done", role: "status" }, [
        el("span", { class: "label", text: "You're booked" }),
        el("h3", { text: fmt(b.start, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) }),
        el("p", { text: "Thank you. A confirmation is on its way to " + email + "." }),
        b.video_link ? el("p", {}, ["Join online: ", el("a", { href: b.video_link, target: "_blank", rel: "noopener", text: b.video_link })]) : el("p", { text: "Selin will send you the video call link before your session." }),
        el("p", { class: "sbk-small" }, ["You can reschedule or cancel from your confirmation email, or ", el("a", { href: "/booking?token=" + encodeURIComponent(b.token), text: "here" }), "."]),
      ])]);
      root.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    start();
  }

  function Manage(root, notice) {
    root.classList.add("sbk");
    var params = new URLSearchParams(location.search), token = params.get("token"), want = params.get("do");
    var clientDetails = null;
    var supportEmail = location.hostname.endsWith("authenticselfhypnotherapy.com.au") ? "info@authenticselfhypnotherapy.com.au" : "hello@selinebeci.com";
    function render(nodes) {
      root.innerHTML = "";
      if (clientDetails) root.appendChild(clientDetails);
      nodes.forEach(function (n) { if (n) root.appendChild(n); });
    }
    function contact() { return el("p", { class: "sbk-small" }, ["Need help? Call ", el("a", { href: "tel:+61466480926", text: "0466 480 926" }), " or email ", el("a", { href: "mailto:" + supportEmail, text: supportEmail }), "."]); }
    if (!token) return render([el("p", { class: "sbk-error", text: "This link is missing its booking code. Please use the link in your confirmation email." })]);
    render([el("p", { class: "sbk-status", text: "Loading your booking…" })]);
    get({ action: "booking", token: token }).then(function (r) {
      var b = r.booking, at = b.appointment_types || {}, biz = b.businesses || {}, canceled = b.status === "canceled";
      if (biz.email) supportEmail = biz.email;
      var client = b.client || {};
      if (client.first_name || client.email) {
        clientDetails = el("p", { class: "sbk-small" }, [
          client.first_name ? el("strong", { text: "Hi " + client.first_name + "," }) : null,
          client.first_name && client.email ? el("br") : null,
          client.email ? el("span", { text: "Email on this booking: " + client.email }) : null,
        ]);
      }
      if (!savedTz && validTz(b.client_timezone)) clientTz = b.client_timezone;
      function summary() {
        return [
          notice ? el("p", { class: "sbk-ok", role: "status", text: notice }) : null,
          el("span", { class: "label", text: canceled ? "Cancelled" : "Your booking" }),
          el("h3", { text: at.name || "Session" }),
          el("p", { class: "sbk-when", text: fmt(b.starts_at, LONG) }),
          !canceled && b.video_link ? el("p", {}, ["Join online: ", el("a", { href: b.video_link, target: "_blank", rel: "noopener", text: b.video_link })]) : null,
        ];
      }
      function showMain() {
        render(summary().concat([
          b.can_cancel ? el("div", { class: "sbk-actions" }, [
            el("button", { type: "button", class: "btn", text: "Reschedule", onclick: showReschedule }),
            el("button", { type: "button", class: "btn ghost", text: "Cancel booking", onclick: showCancel }),
          ]) : null,
          !b.can_cancel && !canceled ? el("p", { class: "sbk-small", text: "Bookings can be changed online up to 24 hours before the session." }) : null,
          canceled ? el("p", {}, [el("a", { class: "btn", href: "/strategy#book", text: "Book a new time" })]) : null,
          contact(),
        ]));
      }
      function showCancel() {
        render(summary().concat([
          el("p", { text: "Are you sure you want to cancel this session?" }),
          el("div", { class: "sbk-actions" }, [
            el("button", { type: "button", class: "btn", text: "Yes, cancel it", onclick: function (ev) {
              ev.target.disabled = true; ev.target.textContent = "Cancelling…";
              post({ action: "cancel", token: token }).then(function () { Manage(root, "Your booking has been cancelled. A confirmation email is on its way."); })
                .catch(function (e) { root.appendChild(el("p", { class: "sbk-error", role: "alert", text: e.message })); ev.target.disabled = false; ev.target.textContent = "Yes, cancel it"; });
            } }),
            el("button", { type: "button", class: "sbk-link", text: "Keep my booking", onclick: showMain }),
          ]),
        ]));
      }
      function changeDeadline() {
        return new Date(Date.parse(b.starts_at) - (at.cancel_notice_minutes == null ? 1440 : at.cancel_notice_minutes) * 60000);
      }
      function showChangeClosed(action) {
        var rescheduling = action === "reschedule";
        var deadline = fmt(changeDeadline().toISOString(), LONG);
        var closed = rescheduling ? "Online rescheduling is closed" : "Online cancellation is closed";
        var cutoffMessage = rescheduling ? "The online rescheduling deadline was " : "The online cancellation deadline was ";
        var help = rescheduling ? "To request a change, contact Selin directly." : "To request a late cancellation, contact Selin directly.";
        render([
          el("h3", { text: closed }),
          el("p", {}, [at.name || "Your appointment", " · ", fmt(b.starts_at, LONG)]),
          el("p", { class: "sbk-error", role: "status", text: "Your appointment is still booked. " + cutoffMessage + deadline + "." }),
          el("p", { class: "sbk-small", text: help }),
          contact(),
        ]);
      }
      function showReschedule(err) {
        render([el("p", { class: "sbk-status", text: "Loading available times…" })]);
        get({ action: "slots", business: biz.slug, type: at.slug, days: 7 }).then(function (sl) {
          var slots = (sl.slots || []).filter(function (s) { return s.start !== new Date(b.starts_at).toISOString(); });
          render([
            typeof err === "string" ? el("p", { class: "sbk-error", role: "alert", text: err }) : null,
            el("span", { class: "label", text: "Reschedule" }),
            el("p", { class: "sbk-small", text: "Currently booked: " + fmt(b.starts_at, LONG) }),
            el("div", { class: "sbk-head" }, [el("h3", { text: "Choose a new time" }), tzLine(function () { showReschedule(); })]),
            el("p", { class: "sbk-small", text: "Confirm any change before " + fmt(changeDeadline().toISOString(), LONG) + ". Your current time stays booked until you confirm a new one." }),
            slots.length ? weekView(slots, confirmMove) : el("p", { text: "There are no other times available this week." }),
            el("div", { class: "sbk-actions" }, [el("button", { type: "button", class: "sbk-link", text: "Keep my current time", onclick: showMain })]),
          ]);
        }).catch(function (e) { render([el("p", { class: "sbk-error", text: e.message }), contact()]); });
      }
      function confirmMove(s) {
        render([
          el("span", { class: "label", text: "Confirm new time" }),
          el("p", { class: "sbk-small", text: "From: " + fmt(b.starts_at, LONG) }),
          el("p", { class: "sbk-when", text: "To: " + fmt(s.start, LONG) }),
          el("div", { class: "sbk-actions" }, [
            el("button", { type: "button", class: "btn", text: "Confirm new time", onclick: function (ev) {
              ev.target.disabled = true; ev.target.textContent = "Saving…";
              post({ action: "reschedule", token: token, start: s.start, timezone: clientTz }).then(function () { Manage(root, "Done. Your session has been moved, and a confirmation email is on its way."); })
                .catch(function (e) { showReschedule(e.message); });
            } }),
            el("button", { type: "button", class: "sbk-link", text: "Choose a different time", onclick: showReschedule }),
          ]),
        ]);
      }
      var attendanceRecorded = b.status === "completed" || b.status === "no_show";
      var futureSessionWithOutcome = attendanceRecorded && Date.parse(b.starts_at) > Date.now();
      if (!notice && (want === "reschedule" || want === "cancel")) {
        if (b.can_cancel) {
          if (want === "reschedule") showReschedule();
          else showCancel();
        } else if (canceled) render(summary().concat([
          el("p", { class: "sbk-status", role: "status", text: "This appointment has already been cancelled." }),
          contact(),
        ]));
        else if (b.status === "confirmed" || (futureSessionWithOutcome && changeDeadline().getTime() <= Date.now())) showChangeClosed(want);
        else if (attendanceRecorded) render(summary().concat([
          el("p", { class: "sbk-status", role: "status", text: "This appointment is marked " + (b.status === "completed" ? "Attended" : "No show") + ". Contact Selin directly to change it." }),
          contact(),
        ]));
        else showMain();
      } else showMain();
    }).catch(function (e) { render([el("p", { class: "sbk-error", text: e.message }), contact()]); });
  }

  // Confirmation page after a free strategy session is booked (/strategy/booked?token=...).
  function Booked(root) {
    var token = new URLSearchParams(location.search).get("token");
    var manage = "/booking?token=" + encodeURIComponent(token || "");
    function render(nodes) { root.innerHTML = ""; nodes.forEach(function (n) { if (n) root.appendChild(n); }); }
    function help() { return el("p", { class: "sbk-small" }, ["Need help? Call ", el("a", { href: "tel:+61466480926", text: "0466 480 926" }), " or email ", el("a", { href: "mailto:hello@selinebeci.com", text: "hello@selinebeci.com" }), "."]); }
    function row(label, value) { return el("div", {}, [el("dt", { text: label }), el("dd", {}, [value])]); }
    if (!token) return render([el("h1", { text: "Your booking" }), el("p", { text: "To see your booking, please use the link in your confirmation email." }), help()]);
    get({ action: "booking", token: token }).then(function (r) {
      var b = r.booking, client = b.client || {};
      if (b.status === "canceled") return render([el("h1", { text: "This session has been cancelled" }), el("p", {}, [el("a", { class: "btn", href: "/strategy#book", text: "Book a new time" })]), help()]);
      if (!savedTz && validTz(b.client_timezone)) clientTz = b.client_timezone;
      var length = Math.round((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / 60000);
      render([
        el("span", { class: "label", text: "You're booked" }),
        el("h1", { text: "Thank you" + (client.first_name ? ", " + client.first_name : "") + ". Your free strategy session is confirmed." }),
        el("dl", { class: "booked-details" }, [
          row("Date", fmt(b.starts_at, { weekday: "long", day: "numeric", month: "long", year: "numeric" })),
          row("Time", fmt(b.starts_at, { hour: "numeric", minute: "2-digit" }) + ", " + tzLabel()),
          row("Length", length + " minutes"),
          row("Where", b.video_link ? el("span", {}, ["Online, on Google Meet: ", el("a", { href: b.video_link, target: "_blank", rel: "noopener", text: b.video_link.replace(/^https?:\/\//, "") })]) : "Online. Your video link will be on your calendar invite."),
        ]),
        el("p", { text: "Your confirmation email and calendar invite are on their way" + (client.email ? " to " + client.email : "") + ". Can't see them? Check your junk or promotions folder." }),
        b.can_cancel ? el("div", { class: "sbk-actions" }, [
          el("a", { class: "btn", href: manage + "&do=reschedule", text: "Reschedule" }),
          el("a", { class: "btn ghost", href: manage + "&do=cancel", text: "Cancel booking" }),
        ]) : null,
        help(),
      ]);
    }).catch(function () {
      render([el("h1", { text: "We couldn't load your booking details" }), el("p", { text: "Your confirmation email has everything you need. You can also try this page again in a moment." }), help()]);
    });
  }

  window.SbBooking = Booking; // lets a page start a calendar later (e.g. after choosing online or in person)
  function init() {
    Array.prototype.forEach.call(document.querySelectorAll(".sb-booking"), Booking);
    Array.prototype.forEach.call(document.querySelectorAll(".sb-manage"), function (r) { Manage(r); });
    Array.prototype.forEach.call(document.querySelectorAll(".sb-booked"), Booked);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
