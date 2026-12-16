// Sends the weekly Yoga with Selin theme email from yoga@selinebeci.com, for the theme-emails function in the
// Bloom project (which writes the email and keeps the weekly schedule). Only that function can use it: it must
// send the shared secret kept in yoga.private_settings (theme_relay_secret). The sender is fixed here.
// POST { secret, emails: [{ to, subject, html, unsubscribe_url }] }  (at most 100 per call)  -> { sent, ids }
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "yoga" } });
const FROM = "Yoga with Selin <yoga@selinebeci.com>";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const body = await req.json().catch(() => ({}));
  const { data: s } = await db.from("private_settings").select("value").eq("key", "theme_relay_secret").maybeSingle();
  if (!s?.value || body.secret !== s.value) return json({ error: "not allowed" }, 403);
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
