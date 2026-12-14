/* Package session booking: sessions left, upcoming sessions, Online / In person (Byron Bay) choice, then the calendar.
   Usage: SbSessions(element, creditCode, { hello: element }) — needs /assets/booking.js loaded first. */
(function () {
  "use strict";
  var API = "https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/booking";
  var OFFERS_API = "https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/offers";
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  var MODES = [
    { type: "session-online", title: "Online", sub: "On Google Meet, from a quiet room at home" },
    { type: "session-byron", title: "In person, Byron Bay", sub: "2/4 Ti-Tree Place, Byron Bay NSW 2481" },
  ];

  window.SbSessions = function (root, code, opts) {
    opts = opts || {};
    var tz = (function () { try { var z = localStorage.getItem("sbk_tz"); if (z) return z; } catch (e) {} return Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Sydney"; })();
    function when(iso) { return new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso)); }

    root.classList.add("bs");
    root.textContent = "";
    var hello = opts.hello || root.appendChild(el("p", "lead bs-hello"));
    hello.setAttribute("role", "status");
    hello.textContent = "Loading your sessions…";
    var upcoming = root.appendChild(el("div", "bs-upcoming")); upcoming.hidden = true;
    var pick = root.appendChild(el("div", "bs-pick")); pick.hidden = true;
    pick.appendChild(el("h2", "bs-q", "Where would you like this session?"));
    var group = pick.appendChild(el("div", "bs-modes"));
    group.setAttribute("role", "radiogroup"); group.setAttribute("aria-label", "Session type");
    var modes = MODES.map(function (m) {
      var b = el("button", "bs-mode"); b.type = "button";
      b.setAttribute("role", "radio"); b.setAttribute("aria-checked", "false"); b.setAttribute("data-type", m.type);
      b.appendChild(el("span", "bs-mode-title", m.title)); b.appendChild(el("span", "bs-mode-sub", m.sub));
      b.addEventListener("click", function () { choose(b); });
      return group.appendChild(b);
    });
    pick.appendChild(el("p", "sbk-small bs-note", "Each session is 90 minutes. You can book up to 7 days ahead, and reschedule or cancel up to 24 hours before."));
    var cal = pick.appendChild(el("div", "bs-cal"));
    var again = root.appendChild(el("div", "bs-again")); again.hidden = true;
    var againBtn = again.appendChild(el("button", "btn", "Book another session")); againBtn.type = "button";
    var renewal = root.appendChild(el("section", "bs-upcoming")); renewal.hidden = true;
    var renewalRequest = 0;

    function showRenewal(fullyBooked) {
      var request = ++renewalRequest;
      renewal.hidden = !fullyBooked;
      renewal.textContent = "";
      if (!fullyBooked) return;
      renewal.appendChild(el("h2", "bs-q", "Book more sessions"));
      var details = renewal.appendChild(el("div"));
      details.appendChild(el("p", "sbk-small", "Loading your options…"));
      fetch(OFFERS_API, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "renewal_offer", c: code }) })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (request !== renewalRequest) return;
          details.textContent = "";
          if (r.paid && (r.book_url || r.next_url)) {
            var book = details.appendChild(el("a", "btn", "Book sessions from your new package"));
            book.href = r.book_url || r.next_url;
            return;
          }
          if (!r.next_url || !Array.isArray(r.options) || !r.options.length) throw new Error("No purchase options");
          details.appendChild(el("p", "sbk-small", "Choose an option to see the full details and pay."));
          var list = details.appendChild(el("ul", "bs-list"));
          r.options.forEach(function (option) {
            var row = list.appendChild(el("li"));
            var link = row.appendChild(el("a", "bs-option", option.label));
            link.href = r.next_url + "&o=" + encodeURIComponent(option.slug);
            if (option.price) row.appendChild(el("span", "bs-type", option.price));
          });
        })
        .catch(function () {
          if (request !== renewalRequest) return;
          details.textContent = "Purchase options couldn't load. Please refresh, or contact Selin on 0466 480 926.";
        });
    }

    function choose(btn) {
      modes.forEach(function (b) { b.setAttribute("aria-checked", b === btn ? "true" : "false"); });
      cal.textContent = "";
      var box = el("div", "sb-booking");
      box.setAttribute("data-business", "selin-ebeci");
      box.setAttribute("data-type", btn.getAttribute("data-type"));
      box.setAttribute("data-credit", code);
      cal.appendChild(box);
      window.SbBooking(box);
    }
    function render(d) {
      var left = d.remaining, n = d.sessions_total, s = n > 1 ? "s" : "";
      var fullyBooked = left === 0 && n > 0 && d.sessions_used >= n;
      var message = left > 0 ? "You have " + left + " of " + n + " session" + s + " left to book."
        : fullyBooked ? "You've booked all " + n + " session" + s + " in your package."
        : "There are no sessions available to book from this package. Please contact Selin on 0466 480 926.";
      hello.textContent = d.first_name ? "Hi " + d.first_name + ", " + message[0].toLowerCase() + message.slice(1) : message;
      upcoming.textContent = "";
      if (d.upcoming && d.upcoming.length) {
        upcoming.appendChild(el("p", "label", "Your upcoming sessions"));
        var ul = upcoming.appendChild(el("ul", "bs-list"));
        d.upcoming.forEach(function (b) {
          var li = ul.appendChild(el("li"));
          li.appendChild(el("span", "bs-when", when(b.start)));
          li.appendChild(el("span", "bs-type", b.type || ""));
          var a = li.appendChild(el("a", null, "Reschedule or cancel")); a.href = "/booking?token=" + encodeURIComponent(b.token);
        });
        upcoming.hidden = false;
      } else upcoming.hidden = true;
      pick.hidden = left <= 0;
      if (left <= 0) again.hidden = true;
      showRenewal(fullyBooked);
    }
    function load() {
      return fetch(API + "?action=credit&c=" + encodeURIComponent(code)).then(function (r) { return r.json(); }).then(function (d) {
        if (d.error) { hello.textContent = d.error; return null; }
        render(d); return d;
      }).catch(function () { hello.textContent = "Sorry, your sessions couldn't load. Please refresh, or call Selin on 0466 480 926."; });
    }
    root.addEventListener("sbk:booked", function () {
      load().then(function (d) {
        if (!d) return;
        pick.hidden = false;
        modes.forEach(function (b) { b.disabled = true; });
        if (d.remaining > 0) again.hidden = false;
      });
    });
    againBtn.addEventListener("click", function () {
      again.hidden = true; cal.textContent = "";
      modes.forEach(function (b) { b.disabled = false; b.setAttribute("aria-checked", "false"); });
      pick.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    if (!/^[0-9a-f-]{36}$/i.test(code || "")) { hello.textContent = "This page opens from the link in your payment email. Please use that link, or call Selin on 0466 480 926."; return; }
    load();
  };
})();
