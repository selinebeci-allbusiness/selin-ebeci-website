// Yoga with Selin "Get in Touch" form (selinebeci.com/yoga/contact): emails the message to yoga@selinebeci.com
// through Resend, with the sender as reply-to so Selin can answer straight from her inbox.
const TO = "yoga@selinebeci.com";
const FROM = "Yoga with Selin website <yoga@selinebeci.com>";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const clip = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "BAD_METHOD" }, 405);
  let b: any = {};
  try { b = await req.json(); } catch { return json({ error: "BAD_REQUEST" }, 400); }
  if (b.website) return json({ ok: true }); // a bot filled in the hidden field: pretend it worked
  const d = { first: clip(b.first_name, 80), last: clip(b.last_name, 80), email: clip(b.email, 200).toLowerCase(),
    phone: clip(b.phone, 40), found: clip(b.found, 60), message: clip(b.message, 5000) };
  if (!d.first || !d.last || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email) || !d.message) return json({ error: "MISSING_FIELDS" }, 400);
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return json({ error: "EMAIL_NOT_CONFIGURED" }, 503);
  const row = (k: string, v: string) => v ? `<tr><td style="padding:4px 12px 4px 0;color:#7B7781">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>` : "";
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;color:#4D4953;font-size:15px;line-height:1.6">
<p><b>New message from the Yoga with Selin website (Get in Touch)</b></p>
<table>${row("Name", d.first + " " + d.last)}${row("Email", d.email)}${row("Phone", d.phone)}${row("Found us through", d.found)}</table>
<p style="white-space:pre-wrap;border-top:1px solid #D7DEE4;padding-top:12px">${esc(d.message)}</p>
<p style="color:#7B7781;font-size:13px">Reply to this email to answer ${esc(d.first)} directly.</p></div>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [TO], reply_to: d.email, subject: `Yoga enquiry from ${d.first} ${d.last}`, html }),
  });
  if (!r.ok) { console.error("resend", r.status, await r.text()); return json({ error: "SEND_FAILED" }, 502); }
  return json({ ok: true });
});
