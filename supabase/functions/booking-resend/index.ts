// Resend a hypnotherapy booking's confirmation email (with the reschedule/cancel buttons and calendar invite),
// e.g. after a client's email address has been corrected in app.selinebeci.com.
// Only for signed-in admins (Authorization: Bearer <admin session>). Uses the same email and signature as the booking function.
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
const ADMIN_EMAIL = Deno.env.get("ADMIN_NOTIFY_EMAIL");
// New-booking alerts: brand.admin_email per business, else the ADMIN_NOTIFY_EMAIL secret.
const adminTo = (biz: any): string | undefined => (biz?.brand?.admin_email as string) || ADMIN_EMAIL || undefined;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
async function isAdmin(req: Request) {
  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) return false;
  const { data: { user }, error } = await sb.auth.getUser(auth.slice(7));
  if (error || !user) return false;
  const { data } = await sb.from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
  return !!data;
}

const mins = (n: number) => n * 60000;
// Sender per business: brand.email_from (e.g. info@authenticselfhypnotherapy.com.au), else EMAIL_FROM secret, else a default.
function fromHeader(biz: any) {
  const addr = biz?.brand?.email_from as string | undefined;
  if (addr) return `${biz.name} <${addr}>`;
  return Deno.env.get("EMAIL_FROM") ?? `${biz?.name ?? "Selin Ebeci Hypnotherapy"} <bookings@selinebeci.com>`;
}
// Copy of every client email goes to the business: brand.bcc_email, else the alert address, else the business email.
const bccTo = (biz: any): string | undefined => (biz?.brand?.bcc_email as string) || adminTo(biz) || biz?.email || undefined;
async function sendEmail(to: string, subject: string, html: string, from: string, replyTo?: string, bcc?: string, attachments?: unknown[]) {
  if (!RESEND_KEY) return { skipped: true };
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, html, reply_to: replyTo, ...(bcc && bcc.toLowerCase() !== to.toLowerCase() ? { bcc } : {}), ...(attachments?.length ? { attachments } : {}) }),
  });
  if (!r.ok) throw new Error(`email ${r.status}: ${await r.text()}`);
  return { sent: true };
}
const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
function fmtWhen(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
}
async function notify(bookingId: string, clientId: string, kind: string, to: string, subject: string, html: string, biz: any, copyBusiness = true, attachments?: unknown[]) {
  const replyTo = kind === "admin_alert" ? undefined : (biz?.brand?.email_from ?? biz?.email ?? undefined);
  const { data: n } = await sb.from("notifications").insert({ booking_id: bookingId, client_id: clientId, channel: "email", kind }).select("id").single();
  try {
    const r = await sendEmail(to, subject, html, fromHeader(biz), replyTo, kind === "admin_alert" || !copyBusiness ? undefined : bccTo(biz), attachments);
    await sb.from("notifications").update(r.skipped ? { status: "skipped", error: "No email provider configured" } : { status: "sent", sent_at: new Date().toISOString() }).eq("id", n!.id);
    return r.skipped ? "Email sending is not set up." : "";
  } catch (e) {
    await sb.from("notifications").update({ status: "failed", error: String(e) }).eq("id", n!.id);
    return "The email could not be sent. Please try again.";
  }
}

function signature(biz: any) {
  return (biz.brand?.email_signature_html as string) ||
    `<p>Warmly,<br>Selin<br><span style="color:#91767A">${esc(biz.name)}${biz.phone ? " · " + esc(biz.phone) : ""}</span></p>`;
}
function emailShell(biz: any, inner: string) {
  const br = biz.brand ?? {};
  const bg = br.background ?? "#F3F5F6", accent = br.accent ?? "#72595C", text = br.text ?? "#4D4953";
  return `<div style="background:${bg};padding:28px 12px;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:18px 0;overflow:hidden">
<div style="background:${br.header ?? accent};color:${br.header_text ?? "#ffffff"};padding:18px 28px;font-family:Georgia,'Times New Roman',serif;font-size:20px;letter-spacing:.02em">${esc(biz.name)}</div>
<div style="padding:28px;color:${text};font-size:16px;line-height:1.65">${inner.replaceAll("{{accent}}", accent).replaceAll("{{text}}", text)}${signature(biz)}</div>
</div></div>`;
}
function confirmationHtml(biz: any, type: any, first: string, startsAt: string, tz: string, video: string | null, token: string, verb: "confirmed" | "rescheduled") {
  const when = fmtWhen(startsAt, tz);
  const noticeMinutes = type.cancel_notice_minutes ?? 1440;
  const deadline = fmtWhen(new Date(Date.parse(startsAt) - mins(noticeMinutes)).toISOString(), tz);
  const notice = noticeMinutes === 1440 ? " (24 hours before the appointment)" : "";
  const br = biz.brand ?? {};
  const base = `${biz.website}/booking?token=${token}`;
  const btn = (br.button as string) ?? "#504D42", panel = (br.panel as string) ?? "#F3F5F6";
  const b = (href: string, label: string, solid: boolean) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:0 8px 8px 0;padding:12px 22px;text-decoration:none;font-weight:bold;font-size:13px;letter-spacing:.1em;text-transform:uppercase;border-radius:16px 0;${solid ? `background:${btn};color:#ffffff;border:1px solid ${btn}` : `background:#ffffff;border:1px solid ${btn};color:${btn}`}">${label}</a>`;
  const tpl = type.confirmation_email ?? {};
  const intro = verb === "rescheduled"
    ? `<p style="margin:0 0 10px">Hello beautiful soul,</p><p style="margin:0 0 10px">Your session has been moved. Here are your new details.</p>`
    : (tpl.intro_html ?? `<p style="margin:0 0 10px">Hi ${esc(first)},</p>`);
  const box = `<div style="background:${panel};border-radius:16px 0;padding:20px 22px;margin:20px 0 8px">
<p style="margin:0 0 4px;font-size:12px;font-weight:bold;letter-spacing:.14em;text-transform:uppercase;color:{{accent}}">${verb === "rescheduled" ? "Your new time" : "Your session"}</p>
<p style="margin:0 0 2px;font-family:Georgia,'Times New Roman',serif;font-size:21px">${esc(when)}</p>
<p style="margin:0 0 12px;font-size:14px">${esc(type.name)} · ${esc(String(type.duration_minutes))} minutes</p>
${video ? `<p style="margin:0 0 12px">Join online: <a href="${esc(video)}" style="color:{{accent}}">${esc(video)}</a></p>` : (type.google_meet ? `<p style="margin:0 0 12px;font-size:14px">Your Google Meet link will be added to your calendar invite.</p>` : "")}
<div>${b(base + "&do=reschedule", "Reschedule appointment", true)}${b(base + "&do=cancel", "Cancel", false)}</div>
<p style="margin:4px 0 8px;font-size:13px"><strong>Deadline to reschedule or cancel online: ${esc(deadline)}</strong>${notice}.</p>
<p style="margin:0;font-size:13px">To reschedule, choose a new time and confirm it on your booking page. Your appointment stays booked until you confirm a change. If the deadline has passed, contact Selin directly.</p>
</div>`;
  const meetHtml = video ? `<a href="${esc(video)}" style="color:{{accent}}">${esc(video)}</a>` : "it will be on your calendar invite";
  return emailShell(biz, (intro + box + (tpl.details_html ?? "")).replaceAll("{{first_name}}", esc(first)).replaceAll("{{video_link}}", meetHtml));
}

// Calendar invite (.ics) inside our own email. Uses Google's iCalUID when there is a Google event, so the same entry updates.
function icsEsc(t: string) { return String(t ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n"); }
function icsDate(iso: string) { return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); }
function icsInvite(method: "REQUEST" | "CANCEL", b: { id: string; google_event_id?: string | null; starts_at: string; ends_at: string; video_link?: string | null; manage_token: string },
  type: any, biz: any, client: { name: string; email: string }) {
  const uid = b.google_event_id ? `${b.google_event_id}@google.com` : `${b.id}@selinebeci.com`;
  const org = (biz?.brand?.admin_email as string) || (biz?.brand?.email_from as string) || biz?.email || "hello@selinebeci.com";
  const desc = `${type.name} with Selin (${biz.name}).${b.video_link ? `\nJoin with Google Meet: ${b.video_link}` : ""}\nReschedule or cancel: ${biz.website}/booking?token=${b.manage_token}`;
  const lines = [
    "BEGIN:VCALENDAR", "PRODID:-//Selin Ebeci//Booking//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", `METHOD:${method}`,
    "BEGIN:VEVENT", `UID:${uid}`, `SEQUENCE:${Math.floor(Date.now() / 1000)}`, `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(b.starts_at)}`, `DTEND:${icsDate(b.ends_at)}`,
    `SUMMARY:${icsEsc(`${type.name} with Selin`)}`, `DESCRIPTION:${icsEsc(desc)}`,
    `LOCATION:${icsEsc(b.video_link || type.location_address || "Online")}`, ...(b.video_link ? [`URL:${b.video_link}`] : []),
    `ORGANIZER;CN="${String(biz.name).replace(/"/g, "")}":mailto:${org}`,
    `ATTENDEE;CN="${String(client.name).replace(/"/g, "")}";ROLE=REQ-PARTICIPANT;PARTSTAT=${method === "CANCEL" ? "DECLINED" : "NEEDS-ACTION"};RSVP=FALSE:mailto:${client.email}`,
    `STATUS:${method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`, "TRANSP:OPAQUE",
    ...(method === "REQUEST" ? ["BEGIN:VALARM", "TRIGGER:-PT30M", "ACTION:DISPLAY", "DESCRIPTION:Reminder", "END:VALARM"] : []),
    "END:VEVENT", "END:VCALENDAR",
  ];
  const folded = lines.map((l) => { const out: string[] = []; while (l.length > 74) { out.push(l.slice(0, 74)); l = " " + l.slice(74); } out.push(l); return out.join("\r\n"); }).join("\r\n") + "\r\n";
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(folded)));
  return [{ filename: method === "CANCEL" ? "cancel.ics" : "invite.ics", content: b64, content_type: `text/calendar; charset=utf-8; method=${method}` }];
}

// Google Calendar (the same connection the booking function uses).
const G_ID = Deno.env.get("GOOGLE_CLIENT_ID"), G_SECRET = Deno.env.get("GOOGLE_CLIENT_SECRET");
const G_ACCOUNT = (Deno.env.get("GOOGLE_CALENDAR_ACCOUNT") ?? "hello@selinebeci.com").toLowerCase();
async function googleAccess(): Promise<string | null> {
  if (!G_ID || !G_SECRET) return null;
  const { data: c } = await sb.from("google_connections").select("refresh_token").eq("email", G_ACCOUNT).maybeSingle();
  if (!c) return null;
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: G_ID, client_secret: G_SECRET, refresh_token: c.refresh_token, grant_type: "refresh_token" }) });
  const t = await r.json();
  if (!r.ok) { console.error("google token", t); return null; }
  return t.access_token;
}
const G_CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
async function gcal(method: string, path: string, body?: unknown) {
  const tok = await googleAccess();
  if (!tok) return null;
  const r = await fetch(G_CAL + path, { method, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok && r.status !== 410 && r.status !== 404) { console.error("gcal", method, r.status, await r.text()); return null; }
  return r.status === 204 ? {} : await r.json().catch(() => ({}));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!(await isAdmin(req))) return json({ error: "Admin access required." }, 403);
  const body = await req.json().catch(() => ({}));
  const id = String(body.booking_id ?? "");
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return json({ error: "Invalid booking ID." }, 400);
  const { data: b } = await sb.from("bookings").select("*, appointment_types(*), businesses(*), clients(*)").eq("id", id).maybeSingle();
  if (!b || b.status !== "confirmed") return json({ error: "Only confirmed upcoming appointments can be resent." }, 400);
  const t: any = b.appointment_types, biz: any = b.businesses, c: any = b.clients;
  if (!c?.email) return json({ error: "This client has no email address." }, 400);
  const { data: loc } = await sb.from("locations").select("kind, address").eq("id", t.location_id).maybeSingle();
  t.location_address = loc?.kind === "in_person" ? loc.address : null;
  // Keep the calendar event's guest in step with the client's current email (no Google email; ours carries the invite).
  if (b.google_event_id) {
    try { await gcal("PATCH", `/${encodeURIComponent(b.google_event_id)}?sendUpdates=none`, { attendees: [{ email: c.email, displayName: `${c.first_name} ${c.last_name ?? ""}`.trim() }] }); }
    catch (e) { console.error("resend gcal", e); }
  }
  const tz = b.client_timezone || "Australia/Sydney";
  const when = fmtWhen(b.starts_at, tz);
  const html = confirmationHtml(biz, t, c.first_name, b.starts_at, tz, b.video_link, b.manage_token, "confirmed");
  const err = await notify(b.id, c.id, "confirmation", c.email, `Confirmed: ${t.name}, ${when}`, html, biz, false, icsInvite("REQUEST", b, t, biz, { name: `${c.first_name} ${c.last_name ?? ""}`.trim(), email: c.email }));
  if (err) return json({ error: err }, 502);
  return json({ ok: true, to: c.email });
});
