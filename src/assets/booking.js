/* Selin Ebeci booking widget. Talks to the Supabase "booking" function.
   Usage: <div class="sb-booking" data-business="selin-ebeci" data-type="strategy"></div>
          <div class="sb-manage"></div>  (on /booking, reads ?token=) */
(function () {
  "use strict";
  var API = "https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/booking";
  var clientTz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || "Australia/Sydney";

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
  function get(params) {
    return fetch(API + "?" + new URLSearchParams(params)).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Error"); return j; }); });
  }
  function post(body) {
    return fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Error"); return j; }); });
  }
  function fmt(iso, opts) { return new Intl.DateTimeFormat("en-AU", Object.assign({ timeZone: clientTz }, opts)).format(new Date(iso)); }
  function dayKey(iso) { return new Intl.DateTimeFormat("en-CA", { timeZone: clientTz }).format(new Date(iso)); }
  function tzLabel() { try { return fmt(new Date().toISOString(), { timeZoneName: "long" }).split(", ").pop(); } catch (e) { return clientTz; } }

  function Booking(root) {
    var business = root.getAttribute("data-business"), type = root.getAttribute("data-type");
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
        .then(function (res) { state.info = res[0]; state.slots = res[1].slots || []; showDays(); })
        .catch(function (e) { fail("Sorry, the calendar couldn't load (" + e.message + ")."); });
    }

    function showDays() {
      var byDay = {};
      state.slots.forEach(function (s) { var k = dayKey(s.start); (byDay[k] = byDay[k] || []).push(s); });
      // 7 days starting today (in the visitor's time zone), plus any edge day the slots fall on
      var days = [], now = Date.now();
      for (var i = 0; i < 7; i++) days.push(dayKey(new Date(now + i * 86400000).toISOString()));
      Object.keys(byDay).forEach(function (k) { if (days.indexOf(k) < 0) days.push(k); });
      days.sort();
      if (!state.slots.length) return fail("There are no times available online this week. Please check back soon.");
      var cols = days.map(function (k) {
        var noon = new Date(k + "T12:00:00Z").toISOString();
        var list = (byDay[k] || []).map(function (s) {
          return el("button", { type: "button", class: "sbk-time", onclick: function () { state.slot = s; showForm(); } }, [fmt(s.start, { hour: "numeric", minute: "2-digit" })]);
        });
        return el("div", { class: "sbk-col" + (list.length ? "" : " is-empty") }, [
          el("div", { class: "sbk-colhead" }, [
            el("span", { class: "sbk-dow", text: new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short" }).format(new Date(noon)) }),
            el("span", { class: "sbk-date", text: new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(noon)) }),
          ]),
          el("div", { class: "sbk-coltimes" }, list.length ? list : [el("span", { class: "sbk-none", text: "No times" })]),
        ]);
      });
      render([
        el("div", { class: "sbk-head" }, [el("h3", { text: "Choose a time" }), el("p", { class: "sbk-small", text: "Times shown in " + tzLabel() + "." })]),
        el("div", { class: "sbk-week" }, cols),
      ]);
    }

    function field(f) {
      var id = "sbk-f-" + f.id, label = el("label", { for: id, text: f.label + (f.required ? " *" : "") }), input;
      if (f.field_type === "yesno") {
        input = el("select", { id: id, name: f.id, required: f.required }, [el("option", { value: "", text: "Please choose" }), el("option", { value: "yes", text: "Yes" }), el("option", { value: "no", text: "No" })]);
      } else if (f.field_type === "dropdown") {
        input = el("select", { id: id, name: f.id, required: f.required }, [el("option", { value: "", text: "Please choose" })].concat((f.options || []).map(function (o) { return el("option", { value: o, text: o }); })));
      } else if (f.field_type === "textarea") {
        input = el("textarea", { id: id, name: f.id, rows: "3", required: f.required });
      } else {
        input = el("input", { id: id, name: f.id, type: "text", required: f.required });
      }
      return el("div", { class: "sbk-field" }, [label, input]);
    }

    function showForm(errMsg) {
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
      ].concat((info.fields || []).map(field)).concat([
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

    function submit(ev) {
      ev.preventDefault();
      var form = ev.target, fd = new FormData(form), answers = {};
      (state.info.fields || []).forEach(function (f) { var v = fd.get(f.id); if (v !== null && v !== "") answers[f.id] = v; });
      var btn = form.querySelector("button[type=submit]"); btn.disabled = true; btn.textContent = "Booking…";
      post({ action: "book", business: business, type: type, start: state.slot.start, timezone: clientTz,
        first_name: fd.get("first_name"), last_name: fd.get("last_name"), email: fd.get("email"), phone: fd.get("phone"), answers: answers })
        .then(function (r) { done(r.booking, fd.get("email")); })
        .catch(function (e) {
          if (/taken/i.test(e.message)) { state.slots = state.slots.filter(function (x) { return x.start !== state.slot.start; }); fail2(e.message); }
          else { btn.disabled = false; btn.textContent = "Confirm booking"; var p = form.querySelector(".sbk-error") || el("p", { class: "sbk-error", role: "alert" }); p.textContent = e.message; form.insertBefore(p, form.querySelector(".sbk-actions")); }
        });
    }
    function fail2(msg) { showDays(); root.insertBefore(el("p", { class: "sbk-error", role: "alert", text: msg }), root.firstChild); }

    function done(b, email) {
      render([el("div", { class: "sbk-done", role: "status" }, [
        el("span", { class: "label", text: "You're booked" }),
        el("h3", { text: fmt(b.start, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) }),
        el("p", { text: "Thank you. A confirmation is on its way to " + email + "." }),
        b.video_link ? el("p", {}, ["Join online: ", el("a", { href: b.video_link, target: "_blank", rel: "noopener", text: b.video_link })]) : el("p", { text: "Selin will send you the video call link before your session." }),
        el("p", { class: "sbk-small" }, [el("a", { href: "/booking?token=" + encodeURIComponent(b.token), text: "View or cancel this booking" })]),
      ])]);
      root.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    start();
  }

  function Manage(root) {
    root.classList.add("sbk");
    var token = new URLSearchParams(location.search).get("token");
    function render(nodes) { root.innerHTML = ""; nodes.forEach(function (n) { if (n) root.appendChild(n); }); }
    if (!token) return render([el("p", { class: "sbk-error", text: "This link is missing its booking code. Please use the link in your confirmation email." })]);
    render([el("p", { class: "sbk-status", text: "Loading your booking…" })]);
    get({ action: "booking", token: token }).then(function (r) {
      var b = r.booking, canceled = b.status === "canceled";
      render([
        el("span", { class: "label", text: canceled ? "Cancelled" : "Your booking" }),
        el("h3", { text: (b.appointment_types && b.appointment_types.name) || "Session" }),
        el("p", { class: "sbk-when", text: fmt(b.starts_at, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) }),
        !canceled && b.video_link ? el("p", {}, ["Join online: ", el("a", { href: b.video_link, target: "_blank", rel: "noopener", text: b.video_link })]) : null,
        b.can_cancel ? el("button", { type: "button", class: "btn ghost", text: "Cancel this booking", onclick: function (ev) {
          ev.target.disabled = true;
          post({ action: "cancel", token: token }).then(function () { Manage(root); }).catch(function (e) { ev.target.disabled = false; root.appendChild(el("p", { class: "sbk-error", text: e.message })); });
        } }) : (!canceled ? el("p", { class: "sbk-small" }, ["Need to change this booking? Call ", el("a", { href: "tel:+61466480926", text: "0466 480 926" }), " or email ", el("a", { href: "mailto:hello@selinebeci.com", text: "hello@selinebeci.com" }), "."]) : null),
        canceled ? el("p", {}, [el("a", { class: "btn", href: "/strategy#book", text: "Book a new time" })]) : null,
      ]);
    }).catch(function (e) { render([el("p", { class: "sbk-error", text: e.message })]); });
  }

  function init() {
    Array.prototype.forEach.call(document.querySelectorAll(".sb-booking"), Booking);
    Array.prototype.forEach.call(document.querySelectorAll(".sb-manage"), Manage);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
