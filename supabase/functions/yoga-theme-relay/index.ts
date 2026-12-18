// Sends the weekly Yoga with Selin theme email from yoga@selinebeci.com, for the theme-emails function in the
// Bloom project (which writes the email and keeps the weekly schedule). Only that function can use it: it must
// send the shared secret kept in yoga.private_settings (theme_relay_secret). The sender is fixed here.
// POST { secret, emails: [{ to, subject, html, unsubscribe_url }] }  (at most 100 per call)  -> { sent, ids }
// POST { secret, sms: { to, body } }  -> sends one text through Selin's ClickSend account (Bloom's offer texts)
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "yoga" } });
const FROM = "Yoga with Selin <yoga@selinebeci.com>";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

function auPhone(raw: string) {
  const d = String(raw ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("61")) return "+" + d;
  if (d.startsWith("0")) return "+61" + d.slice(1);
  return d ? "+61" + d : "";
}
async function sms(m: any) {
  const user = Deno.env.get("CLICKSEND_USERNAME"), key = Deno.env.get("CLICKSEND_API_KEY"), to = auPhone(m?.to);
  const text = String(m?.body || "").slice(0, 612);
  if (!user || !key) return json({ error: "ClickSend not set up" }, 503);
  if (!to || !text) return json({ error: "to and body needed" }, 400);
  const from = Deno.env.get("SMS_FROM") || undefined;
  const r = await fetch("https://rest.clicksend.com/v3/sms/send", {
    method: "POST", headers: { Authorization: "Basic " + btoa(`${user}:${key}`), "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ source: "bloom", body: text, to, ...(from ? { from } : {}) }] }),
  });
  const j = await r.json().catch(() => ({}));
  const st = j?.data?.messages?.[0]?.status;
  if (!r.ok || (st && st !== "SUCCESS")) return json({ error: `sms ${r.status}: ${st ?? ""}` }, 502);
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const body = await req.json().catch(() => ({}));
  const { data: s } = await db.from("private_settings").select("value").eq("key", "theme_relay_secret").maybeSingle();
  if (!s?.value || body.secret !== s.value) return json({ error: "not allowed" }, 403);
  if (body.sms) return await sms(body.sms);
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return json({ error: "RESEND_API_KEY not set" }, 503);
  const emails = Array.isArray(body.emails) ? body.emails.slice(0, 100) : [];
  if (!emails.length) return json({ sent: 0, ids: [] });
  const batch = emails.map((e: any) => ({
    from: FROM, to: [String(e.to)], reply_to: "yoga@selinebeci.com", subject: String(e.subject), html: String(e.html),
    headers: e.unsubscribe_url ? { "List-Unsubscribe": `<${e.unsubscribe_url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined,
  }));
  const r = await fetch("https://api.resend.com/emails/batch", {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify(batch),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: j?.message || "Resend " + r.status }, 502);
  return json({ sent: batch.length, ids: (j?.data || []).map((x: any) => x.id) });
});
