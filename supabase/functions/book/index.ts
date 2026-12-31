// Beyond the Familiar (selinebeci.com/book): $4.99 AUD digital book on the hypnotherapy Stripe account (STRIPE_SECRET_KEY).
//   POST {action:"checkout", ui?:"embedded", utm_*} -> embedded checkout client secret (with STRIPE_PUBLISHABLE_KEY), else a Checkout URL
//   GET  ?session_id=cs_...                     -> confirms payment with Stripe, records the order, emails the buyer once,
//                                                  alerts Selin once, sends Meta Purchase once, returns short-lived download links
//   GET  ?d=<signed>                            -> download links from the email link (signature checked, no payment check)
//   GET  ?sweep=1                               -> (cron) finds paid sessions from the last 2 days that never reached the thank-you page
// The book lives in the private Storage bucket "book" as beyond-the-familiar.pdf.
import { createClient } from "jsr:@supabase/supabase-js@2";

const SITE = "https://www.selinebeci.com";
const ORIGINS = [SITE, "https://selinebeci.com"];
const PRICE_CENTS = 499;
const PRODUCT = "Beyond the Familiar (digital book)";
const FILES = [
  { path: "beyond-the-familiar.pdf", label: "Download the book (PDF)", name: "Beyond-the-Familiar-Selin-Ebeci.pdf" },
];
const ADMIN = Deno.env.get("ADMIN_NOTIFY_EMAIL") || "hello@selinebeci.com";
const FROM = "Selin Ebeci <hello@selinebeci.com>";
const PIXEL_ID = "1191668803412601";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) || o.startsWith("http://localhost") ? o : ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Content-Type": "application/json",
  };
}
const json = (h: Record<string, string>, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: h });

function form(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === "") continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => typeof item === "object" ? form(item as any, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item)));
    else if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}
async function stripe(method: "GET" | "POST", path: string, body?: Record<string, unknown>) {
  const url = `https://api.stripe.com/v1/${path}`;
  const r = await fetch(method === "GET" && body ? `${url}?${form(body)}` : url, {
    method,
    headers: { Authorization: `Bearer ${Deno.env.get("STRIPE_SECRET_KEY")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: method === "POST" && body ? form(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`Stripe ${r.status}: ${data?.error?.message ?? "error"}`);
  return data;
}

const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
async function sendEmail(to: string, subject: string, html: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return false;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html, reply_to: "hello@selinebeci.com" }),
  });
  if (!r.ok) throw new Error(`email ${r.status}: ${await r.text()}`);
  return true;
}
async function sha256(v: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Download links in emails carry a signature, so they open the book without asking Stripe again.
// Only this function can make one (it signs with a server-side key), and it only does so after a payment is confirmed.
async function sign(data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("book-dl:" + Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return Array.from(mac).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
const dlLink = async (data: string) => `${SITE}/book/thank-you/?d=${encodeURIComponent(data + "." + await sign(data))}`;
async function verify(token: string) {
  const i = token.lastIndexOf(".");
  if (i < 1) return null;
  const data = token.slice(0, i), sig = token.slice(i + 1);
  return sig.length === 32 && sig === await sign(data) ? data : null;
}
async function fileLinks() {
  const links = [];
  for (const f of FILES) {
    const { data } = await db.storage.from("book").createSignedUrl(f.path, 60 * 60 * 6, { download: f.name });
    if (data?.signedUrl) links.push({ label: f.label, url: data.signedUrl });
  }
  return links;
}

function buyerEmail(first: string, link: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#4D4953;font-size:15px;line-height:1.6">
<p>Hi ${esc(first || "there")},</p>
<p>Thank you for buying <strong>Beyond the Familiar</strong>. I'm so glad it's in your hands.</p>
<p>Your book is ready to download here:</p>
<p style="margin:24px 0"><a href="${link}" style="background:#504D42;color:#fff;text-decoration:none;padding:13px 24px;border-radius:14px 0;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;font-size:13px">Get your book</a></p>
<p>This link is yours to keep, so you can come back to download the book again on any device.</p>
<p>A few suggestions as you read: take your time with the reflection questions, give yourself space for the journaling prompts in Part Four, and start a little success journal. Small shifts count.</p>
<p>When you're ready to go deeper, I'd love to meet you in a free 30-minute strategy session: <a href="${SITE}/strategy/" style="color:#72595C">selinebeci.com/strategy</a></p>
<p>With love,<br>Selin</p>
<p style="font-size:12px;color:#91767A;margin-top:28px">Selin Ebeci Hypnotherapy · Byron Bay NSW and online · hello@selinebeci.com<br>Questions about your order? Just reply to this email.</p></div>`;
}

// Confirms a Checkout Session and does the one-time work. Returns the order row, or null if not a paid book order.
async function confirm(sessionId: string) {
  let s: any;
  try { s = await stripe("GET", `checkout/sessions/${sessionId}`); }
  catch (e) { if (String(e).includes("Stripe 404")) return null; throw e; }
  if (s.payment_status !== "paid" || s.metadata?.product !== "book") return null;
  const email = (s.customer_details?.email || s.customer_email || "").toLowerCase();
  const name = s.customer_details?.name || "";
  await db.from("book_orders").upsert({
    stripe_session_id: s.id, email, name, amount_cents: s.amount_total, currency: s.currency,
    utm_source: s.metadata?.utm_source || null, utm_campaign: s.metadata?.utm_campaign || null,
    utm_term: s.metadata?.utm_term || null, utm_content: s.metadata?.utm_content || null,
    paid_at: new Date((s.created ?? Date.now() / 1000) * 1000).toISOString(),
  }, { onConflict: "stripe_session_id", ignoreDuplicates: true });
  const { data: o } = await db.from("book_orders").select("*").eq("stripe_session_id", s.id).single();
  const link = await dlLink("o:" + o.id);
  const first = name.split(" ")[0];

  // Each step claims its column first, so two requests at once can't double-send.
  if (!o.emailed_at && email) {
    const { data: claim } = await db.from("book_orders").update({ emailed_at: new Date().toISOString() }).eq("id", o.id).is("emailed_at", null).select("id");
    if (claim?.length) {
      try { await sendEmail(email, "Your copy of Beyond the Familiar", buyerEmail(first, link)); }
      catch (e) { console.error(e); await db.from("book_orders").update({ emailed_at: null }).eq("id", o.id); }
    }
  }
  if (!o.alerted_at) {
    const { data: claim } = await db.from("book_orders").update({ alerted_at: new Date().toISOString() }).eq("id", o.id).is("alerted_at", null).select("id");
    if (claim?.length) {
      const ad = [o.utm_campaign, o.utm_content].filter(Boolean).join(" · ");
      await sendEmail(ADMIN, `Book sale: ${name || email} ($${(s.amount_total / 100).toFixed(2)})`,
        `<div style="font-family:Arial,sans-serif;color:#4D4953;font-size:15px;line-height:1.6"><p><strong>New book sale</strong></p>
<p>${esc(name)}<br>${esc(email)}<br>$${(s.amount_total / 100).toFixed(2)} ${String(s.currency).toUpperCase()}${ad ? `<br>Ad: ${esc(ad)}` : ""}</p>
<p>They've been emailed their download link.</p></div>`).catch((e) => console.error(e));
    }
  }
  if (!o.capi_sent_at && Deno.env.get("META_CAPI_TOKEN")) {
    const { data: claim } = await db.from("book_orders").update({ capi_sent_at: new Date().toISOString() }).eq("id", o.id).is("capi_sent_at", null).select("id");
    if (claim?.length) {
      const user: Record<string, unknown> = { country: [await sha256("au")] };
      if (email) user.em = [await sha256(email)];
      if (first) user.fn = [await sha256(first.toLowerCase())];
      const payload = { data: [{ event_name: "Purchase", event_time: Math.floor(Date.now() / 1000), event_id: s.id, action_source: "website",
        event_source_url: `${SITE}/book/thank-you/`, user_data: user, custom_data: { currency: "AUD", value: s.amount_total / 100, content_name: PRODUCT } }] };
      await fetch(`https://graph.facebook.com/v21.0/${PIXEL_ID}/events?access_token=${encodeURIComponent(Deno.env.get("META_CAPI_TOKEN")!)}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch((e) => console.error(e));
    }
  }
  return { order: o, first, email, amount: s.amount_total };
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const url = new URL(req.url);
  try {
    if (req.method === "POST") {
      let b: any = {};
      try { b = await req.json(); } catch { /* empty */ }
      if (b.action !== "checkout") return json(h, { error: "ACTION" }, 400);
      const clip = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : undefined);
      const meta = { product: "book", utm_source: clip(b.utm_source), utm_campaign: clip(b.utm_campaign), utm_term: clip(b.utm_term), utm_content: clip(b.utm_content) };
      // Embedded checkout (a payment panel on the page) once STRIPE_PUBLISHABLE_KEY is set; Stripe's own page until then.
      const pk = Deno.env.get("STRIPE_PUBLISHABLE_KEY") || "";
      const embedded = b.ui === "embedded" && pk.startsWith("pk_");
      const thanks = `${SITE}/book/thank-you/?session_id={CHECKOUT_SESSION_ID}`;
      const s = await stripe("POST", "checkout/sessions", {
        mode: "payment",
        line_items: [{ quantity: 1, price_data: { currency: "aud", unit_amount: PRICE_CENTS, product_data: { name: PRODUCT, description: "The Identity Shift Method™ by Selin Ebeci. Digital book (PDF)." } } }],
        metadata: meta,
        payment_intent_data: { metadata: meta, description: PRODUCT },
        customer_creation: "if_required",
        billing_address_collection: "auto",
        allow_promotion_codes: true,
        ...(embedded ? { ui_mode: "embedded_page", return_url: thanks } : { success_url: thanks, cancel_url: `${SITE}/book/#order` }),
      });
      return json(h, embedded ? { client_secret: s.client_secret, publishable_key: pk } : { url: s.url });
    }

    if (url.searchParams.get("sweep")) {
      const since = Math.floor(Date.now() / 1000) - 2 * 86400;
      const list = await stripe("GET", "checkout/sessions", { limit: 100, "created[gte]": since, status: "complete" } as any);
      let done = 0;
      for (const s of list.data ?? []) {
        if (s.metadata?.product !== "book" || s.payment_status !== "paid") continue;
        const { data: o } = await db.from("book_orders").select("emailed_at,alerted_at").eq("stripe_session_id", s.id).maybeSingle();
        if (o?.emailed_at && o?.alerted_at) continue;
        await confirm(s.id); done++;
      }
      return json(h, { ok: true, processed: done });
    }

    // Download link from the email: signature only, no payment check.
    const d = url.searchParams.get("d");
    if (d) {
      const data = await verify(d);
      if (!data) return json(h, { error: "INVALID_LINK" }, 403);
      let first = "";
      if (data.startsWith("o:")) {
        const { data: o } = await db.from("book_orders").select("id,name,downloads").eq("id", data.slice(2)).maybeSingle();
        if (o) { first = (o.name || "").split(" ")[0]; await db.from("book_orders").update({ downloads: (o.downloads ?? 0) + 1 }).eq("id", o.id); }
      }
      const links = await fileLinks();
      return json(h, { ok: true, first_name: first, links, ready: links.length === FILES.length, from_email: true });
    }

    const sid = url.searchParams.get("session_id") || "";
    if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(sid)) return json(h, { error: "INVALID" }, 400);
    const c = await confirm(sid);
    if (!c) return json(h, { error: "NOT_PAID" }, 402);
    const links = await fileLinks();
    await db.from("book_orders").update({ downloads: (c.order.downloads ?? 0) + 1 }).eq("id", c.order.id);
    return json(h, { ok: true, first_name: c.first, email: c.email, value: c.amount / 100, links, ready: links.length === FILES.length });
  } catch (e) {
    console.error(e);
    return json(h, { error: "SERVER" }, 500);
  }
});
