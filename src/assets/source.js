/* Which ad or link someone came from (UTM tags in the address), for the Ads tab in app.selinebeci.com.
   The last ad is remembered in this browser for 30 days, so a sign-up or booking made later still counts for it.
   People who arrive without UTM tags aren't recorded. */
(function () {
  "use strict";
  var API = "https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/campaign-visit", KEY = "sbSource", KEEP = 30 * 864e5;
  function saved() { try { var s = JSON.parse(localStorage.getItem(KEY)); return s && Date.now() - s.at < KEEP ? s : null; } catch (e) { return null; } }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, function (c) { return (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16); });
  }
  function send(kind, s, extra) {
    var b = { kind: kind, visit: s.visit, source: s.source, medium: s.medium, campaign: s.campaign, term: s.term, content: s.content, path: location.pathname };
    for (var k in extra || {}) b[k] = extra[k];
    try { fetch(API, { method: "POST", body: JSON.stringify(b), keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(function () {}); } catch (e) {}
  }
  // Called after a free guide sign-up ("guide") and a strategy session booking ("booking", with its token).
  window.sbSource = function (kind, extra) { var s = saved(); if (s) send(kind, s, extra); };
  // The remembered ad's tags, for the Leads list (utm_content is the ad's name in Meta).
  window.sbSourceTags = function () { var s = saved(); return s ? { utm_source: s.source, utm_campaign: s.campaign, utm_term: s.term, utm_content: s.content } : {}; };

  var q = new URLSearchParams(location.search), get = function (n) { return (q.get("utm_" + n) || "").slice(0, 200); };
  if (get("source") || get("campaign") || get("content")) {
    var now = { source: get("source"), medium: get("medium"), campaign: get("campaign"), term: get("term"), content: get("content") }, old = saved();
    var tag = JSON.stringify(now);
    // A refresh, or the back button, is the same visit.
    if (old && old.tag === tag && Date.now() - old.at < 18e5) return;
    now.tag = tag; now.at = Date.now(); now.visit = uuid();
    try { localStorage.setItem(KEY, JSON.stringify(now)); } catch (e) {}
    send("visit", now);
  }
})();
