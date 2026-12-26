// Meta Conversions API for selinebeci.com: the server-side copy of the pixel's PageView, Lead and Schedule events.
// The page sends the event here with the same event ID it gave the pixel, so Meta counts each event once (deduplication).
// Adds the visitor's IP address and browser from this request, and hashes name, email and phone (SHA-256) before
// they leave. Needs the META_CAPI_TOKEN secret (from Meta Events Manager); until it is set, events are not sent.
// Optional META_TEST_EVENT_CODE sends events to the Test events tab while checking the setup.

const PIXEL_ID = "1191668803412601"; // Meta dataset "Selin Ebeci Website"
const GRAPH = "https://graph.facebook.com/v21.0";
const ORIGINS = ["https://www.selinebeci.com", "https://selinebeci.com"];
const EVENTS = ["PageView", "Lead", "Schedule"];

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) || o.startsWith("http://localhost") ? o : ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Content-Type": "application/json",
  };
}

async function sha256(v: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Australian numbers to the international format Meta expects (61 + number, digits only).
function phoneDigits(p: string) {
  let d = p.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0") && d.length === 10) d = "61" + d.slice(1);
  return d;
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "METHOD" }), { status: 405, headers: h });
  let b: any = {};
  try { b = await req.json(); } catch { /* empty */ }

  const name = String(b.event_name || "");
  const id = String(b.event_id || "").slice(0, 100);
  const url = String(b.event_source_url || "");
  if (!EVENTS.includes(name) || !id || !/^https:\/\/(www\.)?selinebeci\.com\//.test(url) || /^https:\/\/(www\.)?selinebeci\.com\/yoga/.test(url)) {
    return new Response(JSON.stringify({ error: "INVALID" }), { status: 400, headers: h });
  }
  const token = Deno.env.get("META_CAPI_TOKEN");
  if (!token) return new Response(JSON.stringify({ waiting: "META_CAPI_TOKEN not set" }), { headers: h });

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || undefined;
  const user: Record<string, unknown> = {
    client_ip_address: ip,
    client_user_agent: req.headers.get("user-agent") || undefined,
  };
  if (typeof b.fbp === "string" && b.fbp.startsWith("fb.")) user.fbp = b.fbp.slice(0, 200);
  if (typeof b.fbc === "string" && b.fbc.startsWith("fb.")) user.fbc = b.fbc.slice(0, 500);
  const email = String(b.email || "").trim().toLowerCase();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) user.em = [await sha256(email)];
  const phone = phoneDigits(String(b.phone || ""));
  if (phone.length >= 8) user.ph = [await sha256(phone)];
  const fn = String(b.first_name || "").trim().toLowerCase();
  if (fn) user.fn = [await sha256(fn)];
  const ln = String(b.last_name || "").trim().toLowerCase();
  if (ln) user.ln = [await sha256(ln)];
  user.country = [await sha256("au")];

  const payload: Record<string, unknown> = {
    data: [{
      event_name: name,
      event_time: Math.floor(Date.now() / 1000),
      event_id: id,
      event_source_url: url.slice(0, 1000),
      action_source: "website",
      user_data: user,
    }],
  };
  const test = Deno.env.get("META_TEST_EVENT_CODE");
  if (test) payload.test_event_code = test;

  const r = await fetch(`${GRAPH}/${PIXEL_ID}/events?access_token=${encodeURIComponent(token)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("meta capi", r.status, j?.error?.message);
    return new Response(JSON.stringify({ error: "META", status: r.status }), { status: 502, headers: h });
  }
  return new Response(JSON.stringify({ ok: true, received: j.events_received ?? null }), { headers: h });
});
