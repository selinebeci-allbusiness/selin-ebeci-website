// Sends Yoga with Selin's queued emails (yoga.email_outbox): a receipt after every payment and a confirmation after
// every booking, from yoga@selinebeci.com. Same as Bloom Yoga Ballina's send-emails, in Selin Ebeci branding.
// Triggered by the database whenever an email is queued (and every 5 minutes for retries); it only sends what is queued.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "yoga" } });
const FROM = "Yoga with Selin <yoga@selinebeci.com>";
const REPLY_TO = "yoga@selinebeci.com";
const PAGE = "https://www.selinebeci.com/yoga/";
const ACCOUNT = "https://www.selinebeci.com/yoga/account/";
const TZ = "Australia/Sydney";
const INK = "#4D4953", OLIVE = "#504D42", MUTED = "#7B7781", LINE = "#D7DEE4";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (c: number, cur = "AUD") => (cur.toUpperCase() === "AUD" ? "$" : cur.toUpperCase() + " ") + (c / 100).toFixed(2).replace(/\.00$/, "");
const dayLong = (d: string) => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(d));
const time = (d: string) => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(d)).replace(" ", "").toLowerCase();

function layout(title: string, body: string) {
  return `<!doctype html><html><body style="margin:0;background:#E3E9EC;font-family:Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#E3E9EC url(https://www.selinebeci.com/assets/img/marble-bg.jpg) center/cover;padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#F3F5F6;border-radius:18px 0;padding:28px">
<tr><td style="font-family:Georgia,'Times New Roman',serif;color:${OLIVE};font-size:24px;letter-spacing:.02em;padding-bottom:2px">Selin Ebeci</td></tr>
<tr><td style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;font-weight:700;color:${MUTED}">Yoga with Selin · Coorabell Hall</td></tr>
<tr><td style="font-family:Georgia,'Times New Roman',serif;color:${OLIVE};font-size:22px;padding:18px 0 10px">${esc(title)}</td></tr>
<tr><td style="font-size:15px;line-height:1.6">${body}</td></tr>
<tr><td style="padding-top:24px;border-top:1px solid ${LINE};font-size:13px;color:${MUTED}">
Yoga with Selin · Coorabell Hall, 565 Coolamon Scenic Drive, Coorabell NSW<br>
Questions? Just reply to this email. · <a href="${ACCOUNT}" style="color:${OLIVE}">My Account</a></td></tr>
</table></td></tr></table></body></html>`;
}
const row = (k: string, v: string) =>
  `<tr><td style="padding:6px 0;color:${MUTED};width:42%">${esc(k)}</td><td style="padding:6px 0;font-weight:600">${v}</td></tr>`;
const table = (rows: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0;border-top:1px solid ${LINE};border-bottom:1px solid ${LINE}">${rows}</table>`;

async function receipt(o: any) {
  const { data: p } = await db.from("payments")
    .select("id,amount_cents,currency,created_at,stripe_payment_intent_id,stripe_invoice_id,membership_id,products(name,kind,billing_interval),students(first_name,email)")
    .eq("id", o.payment_id).maybeSingle();
  if (!p) return null;
  const st: any = p.students, pr: any = p.products;
  const renewal = !!pr?.billing_interval;
  const ref = (p.stripe_payment_intent_id || p.stripe_invoice_id || p.id).slice(-10).toUpperCase();
  const html = layout("Your receipt", `<p>Hi ${esc(st?.first_name || "there")},</p>
<p>Thank you for your payment. Here is your receipt.</p>` + table(
    row("Item", esc(pr?.name || "Purchase") + (renewal ? ` <span style="font-weight:400;color:${MUTED}">(billed every ${esc(pr.billing_interval)})</span>` : "")) +
    row("Amount paid", money(p.amount_cents, p.currency || "AUD")) +
    row("Date", esc(dayLong(p.created_at))) +
    row("Paid by", "Card (Stripe)") +
    row("Reference", esc(ref))) +
    (renewal ? `<p>Your ${esc(pr.name)} renews automatically each ${esc(pr.billing_interval)}. You can cancel any time by replying to this email.</p>` : "") +
    `<p>You can see your plans and classes any time in <a href="${ACCOUNT}" style="color:${OLIVE}">My Account</a>.</p><p>With love,<br>Selin</p>`);
  return { to: st?.email, subject: `Your receipt from Yoga with Selin – ${pr?.name || "purchase"}`, html };
}

async function booking(o: any) {
  const { data: b } = await db.from("class_bookings")
    .select("id,status,paid_with,student_pass_id,membership_id,students(first_name,email),class_sessions(kind,title,starts_at,ends_at,class_styles(name),locations(name,address,directions)),student_passes(products(name)),memberships(products(name))")
    .eq("id", o.booking_id).maybeSingle();
  if (!b) return null;
  if (b.status !== "booked") return { skip: "booking no longer active" };
  const st: any = b.students, c: any = b.class_sessions;
  const name = c?.title || c?.class_styles?.name || "Yoga with Selin";
  const loc = c?.locations;
  const used = (b as any).memberships?.products?.name || (b as any).student_passes?.products?.name ||
    ({ payment: "Paid separately", comp: "Complimentary" } as Record<string, string>)[b.paid_with] || "";
  const html = layout("You're booked!", `<p>Hi ${esc(st?.first_name || "there")},</p>
<p>Your spot is booked. I look forward to seeing you on the mat.</p>` + table(
    row("Class", esc(name)) +
    row("Date", esc(dayLong(c.starts_at))) +
    row("Time", esc(time(c.starts_at) + " to " + time(c.ends_at))) +
    row("Where", esc((loc?.name ? loc.name + ", " : "") + (loc?.address || "565 Coolamon Scenic Drive, Coorabell NSW 2479"))) +
    (used ? row("Booked with", esc(used)) : "")) +
    (loc?.directions ? `<p>${esc(loc.directions)}</p>` : "") +
    `<p>Please arrive 5 to 10 minutes early, and please bring a water bottle.</p>` +
    `<p>We practise together in a shared space, so I kindly ask you not to wear perfume or other strong scents to class. Thank you!</p>` +
    (b.paid_with === "payment"
      ? `<p><b>Can't make it?</b> Please reply to this email as soon as you can so I can offer your spot to someone else.</p>`
      : `<p><b>Can't make it?</b> You can cancel in <a href="${ACCOUNT}" style="color:${OLIVE}">My Account</a>. Cancel 12 or more hours before the class and it goes back to your plan; later than that is a late cancel.</p>`) +
    `<p>With love,<br>Selin</p>`);
  const when = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(new Date(c.starts_at));
  return { to: st?.email, subject: `You're booked: ${name}, ${when} at ${time(c.starts_at)}`, html };
}

Deno.serve(async () => {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return new Response(JSON.stringify({ waiting: "RESEND_API_KEY not set" }), { headers: { "Content-Type": "application/json" } });
  const since = new Date(Date.now() - 2 * 864e5).toISOString();
  const { data: queue } = await db.from("email_outbox").select("*").eq("status", "pending").gte("created_at", since)
    .lte("send_after", new Date().toISOString()).lt("attempts", 5).order("created_at").limit(25);
  let sent = 0;
  for (const o of queue || []) {
    // Claim it, so two runs at once never send the same email twice.
    const { data: claimed } = await db.from("email_outbox").update({ attempts: o.attempts + 1 })
      .eq("id", o.id).eq("attempts", o.attempts).eq("status", "pending").select("id");
    if (!claimed?.length) continue;
    try {
      const m: any = o.kind === "receipt" ? await receipt(o) : o.kind === "booking_confirmation" ? await booking(o) : { skip: "not used for yoga" };
      if (!m || m.skip || !m.to) {
        await db.from("email_outbox").update({ status: "skipped", error: m?.skip || "no email address" }).eq("id", o.id);
        continue;
      }
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ from: FROM, to: [m.to], reply_to: REPLY_TO, subject: m.subject, html: m.html }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.message || "Resend " + r.status);
      await db.from("email_outbox").update({ status: "sent", sent_at: new Date().toISOString(), to_email: m.to, subject: m.subject, provider_id: j.id, error: null }).eq("id", o.id);
      sent++;
    } catch (e) {
      const last = o.attempts + 1 >= 5;
      await db.from("email_outbox").update({ status: last ? "failed" : "pending", error: (e as Error).message }).eq("id", o.id);
    }
  }
  return new Response(JSON.stringify({ sent }), { headers: { "Content-Type": "application/json" } });
});
