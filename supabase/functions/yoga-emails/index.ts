// Sends Yoga with Selin's queued emails (yoga.email_outbox) from yoga@selinebeci.com (booking emails carry a private move/cancel link).
// Same as Bloom Yoga Ballina's send-emails, in Selin Ebeci branding. Receipts include a Book your classes button;
// booking confirmations go out as a Google Calendar invite from Selin's "Yoga with Selin" calendar (gcal.ts),
// or as an email while Google Calendar isn't connected. A cancelled or moved booking removes its invite.
// Triggered by the database whenever an email is queued (and every 5 minutes for retries); it only sends what is queued.
import { createClient } from "npm:@supabase/supabase-js@2";
import { gapi, ready } from "./gcal.ts";
import { SIGNATURE } from "./signature.ts";
import { sendGmail } from "./gmail.ts";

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
// The plain-text copy sent alongside each email (links kept as "text (url)").
function toText(h: string) {
  return h.replace(/<(style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, u, t) => { const x = t.replace(/<[^>]+>/g, "").trim(); return x && !u.startsWith("tel:") && !u.startsWith("mailto:") && x !== u ? `${x} (${u})` : x; })
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|tr|h\d|div|li)>/gi, "\n\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
// Texts go through the same ClickSend account as the hypnotherapy reminders (CLICKSEND_USERNAME, CLICKSEND_API_KEY, SMS_FROM).
function auPhone(raw: string) {
  const d = String(raw ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("61")) return "+" + d;
  if (d.startsWith("0")) return "+61" + d.slice(1);
  return d ? "+61" + d : "";
}
async function sendSms(raw: string, body: string) {
  const user = Deno.env.get("CLICKSEND_USERNAME"), key = Deno.env.get("CLICKSEND_API_KEY"), to = auPhone(raw);
  if (!user || !key || !to) return;
  const from = Deno.env.get("SMS_FROM") || undefined;
  const r = await fetch("https://rest.clicksend.com/v3/sms/send", {
    method: "POST", headers: { Authorization: "Basic " + btoa(`${user}:${key}`), "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ source: "yoga", body, to, ...(from ? { from } : {}) }] }),
  });
  const j = await r.json().catch(() => ({}));
  const st = j?.data?.messages?.[0]?.status;
  if (!r.ok || (st && st !== "SUCCESS")) throw new Error(`sms ${r.status}: ${st ?? ""}`);
}
// After an offer email has gone (3 for $45, or the options when a 3 for $45 is finished): its text, once. A failed text never stops the email.
async function offerText(o: any, m: any) {
  if (!["free_class_offer", "pass_finished"].includes(o.kind) || !m.sms || !m.phone) return null;
  try { await sendSms(m.phone, m.sms); return null; } catch (e) { console.error("offer sms", (e as Error).message); return "Text not sent: " + (e as Error).message; }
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
    (renewal ? `<p>Your ${esc(pr.name)} renews automatically each ${esc(pr.billing_interval)}. Cancel anytime yourself in <a href="${ACCOUNT}" style="color:${OLIVE}">My Account</a>. No contracts, no setup fee, no obligations.</p>` : "") +
    `<p><a href="${PAGE}#classes" style="display:inline-block;background:${OLIVE};color:#fff;text-decoration:none;border-radius:10px 0;padding:12px 22px;font-size:15px;font-weight:600">Book your classes</a></p>` +
    `<p>You can see your plans and classes any time in <a href="${ACCOUNT}" style="color:${OLIVE}">My Account</a>.</p>${SIGNATURE}`);
  return { to: st?.email, subject: `Your receipt from Yoga with Selin – ${pr?.name || "purchase"}`, html };
}

async function booking(o: any) {
  const { data: b } = await db.from("class_bookings")
    .select("id,status,paid_with,student_pass_id,membership_id,manage_token,students(first_name,email),class_sessions(kind,title,starts_at,ends_at,class_styles(name),locations(name,address,directions)),student_passes(products(name)),memberships(products(name))")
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
    // A private link to move or cancel this booking, no login needed.
    `<p><b>Can't make it?</b> Move your class to another day or cancel it here, no login needed:</p>
<p><a href="${PAGE}manage/?b=${(b as any).manage_token}" style="display:inline-block;background:${OLIVE};color:#fff;text-decoration:none;border-radius:10px 0;padding:12px 22px;font-size:15px;font-weight:600">Change or cancel my booking</a></p>` +
    (b.paid_with === "intro_offer" ? "" : `<p style="font-size:13px;color:${MUTED}">Cancel 12 or more hours before the class and it goes back to your plan; later than that is a late cancel.</p>`) +
    `${SIGNATURE}`);
  const when = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(new Date(c.starts_at));
  const where = (loc?.name ? loc.name + ", " : "") + (loc?.address || "565 Coolamon Scenic Drive, Coorabell NSW 2479");
  const who = [st?.first_name].filter(Boolean).join(" ") || st?.email || "";
  const subject = `You're booked: ${name}, ${when} at ${time(c.starts_at)}`;
  // The confirmation as a Google Calendar invite, when Google Calendar is connected. If that fails, the email goes instead.
  if (st?.email) {
    try {
      const g = await ready();
      if (g) {
        const manage = `${PAGE}manage/?b=${(b as any).manage_token}`;
        const description = [
          `Hi ${st.first_name || "there"}, your spot is booked. I look forward to seeing you on the mat.`, "",
          `${name}`, `${dayLong(c.starts_at)}, ${time(c.starts_at)} to ${time(c.ends_at)}`, where, used ? `Booked with: ${used}` : "", "",
          loc?.directions || "",
          "Please arrive 5 to 10 minutes early, and please bring a water bottle.",
          "We practise together in a shared space, so I kindly ask you not to wear perfume or other strong scents to class. Thank you!", "",
          "Can't make it? Move your class to another day or cancel it here, no login needed:", manage,
          b.paid_with === "intro_offer" ? "" : "Cancel 12 or more hours before the class and it goes back to your plan; later than that is a late cancel.", "",
          "Questions? Email yoga@selinebeci.com", "", "With love,", "Selin",
        ].filter((l, i, all) => l !== "" || (all[i - 1] ?? "") !== "").join("\n");
        const ev = await gapi(g.access, "POST", `/calendars/${encodeURIComponent(g.calendar)}/events?sendUpdates=all`, {
          summary: `${name} with Selin at Coorabell Hall`, location: where, description,
          start: { dateTime: c.starts_at, timeZone: TZ }, end: { dateTime: c.ends_at, timeZone: TZ },
          attendees: [{ email: st.email, displayName: who || undefined }],
          guestsCanInviteOthers: false, guestsCanModify: false, guestsCanSeeOtherGuests: false,
          reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 120 }] },
          source: { title: "Change or cancel my booking", url: manage },
        });
        await db.from("class_bookings").update({ gcal_event_id: ev.id }).eq("id", b.id);
        return { calendar: true, to: st.email, subject, provider_id: "gcal:" + ev.id };
      }
    } catch (e) { console.error("calendar invite", (e as Error).message); }
  }
  return { to: st?.email, subject, html };
}

// The booking was cancelled or moved: remove its calendar invite (Google tells the student it was cancelled).
async function calendarCancel(o: any) {
  const { data: b } = await db.from("class_bookings").select("id,status,gcal_event_id,students(email)").eq("id", o.booking_id).maybeSingle();
  if (!b?.gcal_event_id) return { skip: "no calendar invite" };
  if (b.status === "booked") return { skip: "booking active again" };
  const g = await ready();
  if (!g) return { skip: "Google Calendar not connected" };
  try { await gapi(g.access, "DELETE", `/calendars/${encodeURIComponent(g.calendar)}/events/${encodeURIComponent(b.gcal_event_id)}?sendUpdates=all`); }
  catch (e) { if (![404, 410].includes((e as any).status)) throw e; }
  await db.from("class_bookings").update({ gcal_event_id: null }).eq("id", b.id);
  return { calendar: true, to: (b as any).students?.email || "(student)", subject: "Calendar invite cancelled", provider_id: "gcal-cancel:" + b.gcal_event_id };
}

// When the 3 Classes for $45 is used up: the ways to keep coming (a Drop In on the timetable, or join a weekly plan straight away).
async function passFinished(o: any) {
  const { data: sp } = await db.from("student_passes").select("id,students(first_name,email,phone),products(name)").eq("id", o.student_pass_id).maybeSingle();
  if (!sp) return null;
  const st: any = (sp as any).students;
  const passName = (sp as any).products?.name || "class pass";
  const { data: prods } = await db.from("products").select("slug,name,price_cents,billing_interval,is_active")
    .in("slug", ["drop-in", "one-class-weekly", "unlimited-weekly"]).eq("is_active", true);
  const P: Record<string, any> = Object.fromEntries((prods || []).map((p: any) => [p.slug, p]));
  const blurb: Record<string, string> = {
    "drop-in": "Join a single class whenever it suits you. Or just show up and pay $30 cash at the door, no booking needed.",
    "one-class-weekly": "A weekly subscription for one Coorabell class each week.",
    "unlimited-weekly": "A weekly subscription for unlimited Coorabell yoga classes.",
  };
  // Drop In opens the timetable (it is bought with a class); the weekly plans open /yoga/plans, where they can join
  // straight away and choose the day their plan starts, without booking a class first.
  const LINK: Record<string, [string, string]> = {
    "drop-in": [`${PAGE}?package=drop-in#classes`, "Book a Drop In"],
    "one-class-weekly": [`${PAGE}plans?plan=one-class-weekly#buy`, "Join One Class a Week"],
    "unlimited-weekly": [`${PAGE}plans?plan=unlimited-weekly#buy`, "Join Unlimited"],
  };
  const option = (slug: string) => {
    const p = P[slug];
    if (!p) return "";
    const price = money(p.price_cents) + (p.billing_interval ? " a " + p.billing_interval : "");
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;background:#fff;border-radius:12px 0"><tr>
<td style="padding:14px 16px"><div style="font-weight:700;font-size:16px">${esc(p.name)} <span style="color:${OLIVE}">${esc(price)}</span></div>
<div style="font-size:14px;color:${MUTED};padding:4px 0 10px">${esc(blurb[slug])}</div>
<a href="${LINK[slug][0]}" style="display:inline-block;background:${OLIVE};color:#fff;text-decoration:none;border-radius:10px 0;padding:8px 16px;font-size:14px;font-weight:600">${LINK[slug][1]}</a></td></tr></table>`;
  };
  const html = layout("Keep your practice going", `<p>Hi ${esc(st?.first_name || "there")},</p>
<p>That was the last class of your ${esc(passName)}. I hope you've enjoyed your time on the mat at Coorabell Hall!</p>
<p>To keep coming to class, choose the option that suits you best. You can join a weekly plan straight from the buttons below and choose the day it starts, without booking a class first:</p>` +
    option("drop-in") + option("one-class-weekly") + option("unlimited-weekly") +
    `<p>Or go to the <a href="${PAGE}#classes" style="color:${OLIVE}">timetable</a> and click <b>Book now</b> next to the class you'd like to book to see all the options to choose from.</p>` +
    `<p>If you're not sure which is right for you, just reply to this email and I'll help.</p>${SIGNATURE}`);
  // Also a text with the options, so they see them straight away.
  const short = (slug: string, label: string) => P[slug] ? `${label} ${money(P[slug].price_cents)}${P[slug].billing_interval ? "/wk" : ""}` : "";
  const opts = [short("drop-in", "Drop In"), short("one-class-weekly", "One Class a Week"), short("unlimited-weekly", "Unlimited")].filter(Boolean);
  const sms = st?.phone ? `Hi ${st.first_name || "there"}, that was the last class on your ${passName}! To keep coming: ${opts.join(", ")}. At www.selinebeci.com/yoga, click Book now next to the class you'd like to book to see all the options to choose from. xo Selin` : null;
  return { to: st?.email, subject: `Your ${passName} is complete – here's how to keep going`, html, sms, phone: st?.phone || null };
}

// After someone is checked in to their First Class Free: Selin's 3 Classes for $45 offer (her Bloom wording), sent once the class is over.
async function freeClassOffer(o: any) {
  const { data: st } = await db.from("students").select("first_name,email,phone").eq("id", o.student_id).maybeSingle();
  if (!st) return null;
  const { data: had } = await db.from("student_passes").select("id,products!inner(slug)").eq("student_id", o.student_id).eq("products.slug", "3-for-45").limit(1);
  if (had?.length) return { skip: "already has a 3 Classes for $45" };
  const name = esc(st.first_name || "there");
  const html = layout(`${st.first_name || "Hi"}, lovely to meet you today!`, `<p>Hi ${name},</p>
<p>It was wonderful to spend time with you in class. We hope you enjoyed it!</p>
<p>As a thank you for showing up and being part of the Yoga with Selin community at Coorabell Hall, we would love to extend a special offer:</p>
<p style="font-family:Georgia,'Times New Roman',serif;font-size:20px;color:${OLIVE};margin:18px 0">3 CLASS PASS FOR $45<br><span style="font-family:Helvetica,Arial,sans-serif;font-size:14px;color:${MUTED}">(normally $90, you save $45)</span></p>
<p>This offer is only valid for one week from now, but once booked, it never expires. Even if you are going away or have a specific start date in mind, you can still purchase this special one-time offer now and start when you are ready.</p>
<p>We've reserved this offer for you for the next week only:</p>
<p><a href="${PAGE}three-for-45/" style="display:inline-block;background:${OLIVE};color:#fff;text-decoration:none;border-radius:10px 0;padding:12px 22px;font-size:15px;font-weight:600">Get my 3 Class Pass for $45</a></p>
<p>We'll also be in your inbox each week with the theme for upcoming classes, so you always know what to expect before you arrive.</p>
<p>We're always here if you have any questions or suggestions.</p>
<p>Hope to see you back on the mat soon,</p>
${SIGNATURE}`);
  return { to: st.email, subject: `${st.first_name || "Hi"}, lovely to meet you today!`, html,
    // Also a text, so they know the offer is waiting in their inbox (it may land in Gmail's Promotions tab).
    sms: st.phone ? `Hi ${st.first_name || "there"}, lovely to have you in class today! Your 3 classes for $45 offer is in your inbox. Book here: www.selinebeci.com/yoga/three-for-45 xo Selin` : null,
    phone: st.phone || null };
}

Deno.serve(async () => {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return new Response(JSON.stringify({ waiting: "RESEND_API_KEY not set" }), { headers: { "Content-Type": "application/json" } });
  // Due now (send_after passed) and not older than 2 days, so an email scheduled weeks ahead still goes out on its day.
  const since = new Date(Date.now() - 2 * 864e5).toISOString();
  const { data: queue } = await db.from("email_outbox").select("*").eq("status", "pending").gte("send_after", since)
    .lte("send_after", new Date().toISOString()).lt("attempts", 5).order("created_at").limit(25);
  let sent = 0;
  for (const o of queue || []) {
    // Claim it, so two runs at once never send the same email twice.
    const { data: claimed } = await db.from("email_outbox").update({ attempts: o.attempts + 1 })
      .eq("id", o.id).eq("attempts", o.attempts).eq("status", "pending").select("id");
    if (!claimed?.length) continue;
    try {
      const m: any = o.kind === "receipt" ? await receipt(o) : o.kind === "booking_confirmation" ? await booking(o)
        : o.kind === "pass_finished" ? await passFinished(o) : o.kind === "free_class_offer" ? await freeClassOffer(o) : o.kind === "calendar_cancel" ? await calendarCancel(o) : { skip: "unknown email" };
      if (!m || m.skip || !m.to) {
        await db.from("email_outbox").update({ status: "skipped", error: m?.skip || "no email address" }).eq("id", o.id);
        continue;
      }
      if (m.calendar) { // sent by Google Calendar
        await db.from("email_outbox").update({ status: "sent", sent_at: new Date().toISOString(), to_email: m.to, subject: m.subject, provider_id: m.provider_id, error: null }).eq("id", o.id);
        sent++; continue;
      }
      // The 3 for $45 offer goes through Selin's Gmail (as yoga@selinebeci.com) when it's connected.
      // If Gmail isn't connected or fails, it goes the usual way.
      if (o.kind === "free_class_offer") {
        let gid: string | null = null;
        try { gid = await sendGmail({ from: REPLY_TO, fromName: m.fromName || "Yoga with Selin", replyTo: REPLY_TO, to: m.to, subject: m.subject, html: m.html, text: toText(m.html) }); }
        catch (e) { console.error("gmail", (e as Error).message); }
        if (gid) {
          await db.from("email_outbox").update({ status: "sent", sent_at: new Date().toISOString(), to_email: m.to, subject: m.subject, provider_id: gid, error: await offerText(o, m) }).eq("id", o.id);
          sent++; continue;
        }
      }
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ from: m.fromName ? `${m.fromName} <${REPLY_TO}>` : FROM, to: [m.to], reply_to: REPLY_TO, subject: m.subject, html: m.html, text: toText(m.html) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.message || "Resend " + r.status);
      await db.from("email_outbox").update({ status: "sent", sent_at: new Date().toISOString(), to_email: m.to, subject: m.subject, provider_id: j.id, error: await offerText(o, m) }).eq("id", o.id);
      sent++;
    } catch (e) {
      const last = o.attempts + 1 >= 5;
      await db.from("email_outbox").update({ status: last ? "failed" : "pending", error: (e as Error).message }).eq("id", o.id);
    }
  }
  return new Response(JSON.stringify({ sent }), { headers: { "Content-Type": "application/json" } });
});
