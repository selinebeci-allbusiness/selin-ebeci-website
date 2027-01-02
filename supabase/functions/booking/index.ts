// Booking API for the Selin Ebeci / Authentic Self scheduling system.
// Routes (all under /functions/v1/booking):
//   GET  ?action=type&business=selin-ebeci&type=<slug>          -> type details + intake fields
//   GET  ?action=slots&business=..&type=..&from=YYYY-MM-DD&days=N -> available start times (&quick=<code>: no minimum notice)
//   POST {action:"book", ...}                                    -> create booking
//   GET  ?action=booking&token=<manage_token>                     -> booking details
//   POST {action:"cancel", token}                                 -> cancel booking
//   POST {action:"reschedule", token, start}                      -> move booking to a new free time
//   GET  /booking/google/connect   -> one-time Google sign-in for hello@selinebeci.com (Calendar + Meet)
//   GET  /booking/google/callback  -> Google OAuth redirect
//   GET  ?action=reminders          -> send due email/SMS reminders (called by pg_cron)
//   GET  ?action=credit&c=<code>    -> package credit: sessions left + upcoming sessions
//   POST {action:"book", credit:<code>, ...} on a package_only type -> book a session from a paid package
//   POST {action:"admin_book", type_id, local_start, client_id | first_name..., credit_id?} (admin session) -> Selin books anyone, any time
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
const ADMIN_EMAIL = Deno.env.get("ADMIN_NOTIFY_EMAIL");
const VIDEO_LINK = Deno.env.get("DEFAULT_VIDEO_LINK");
// New-booking alerts: brand.admin_email per business, else the ADMIN_NOTIFY_EMAIL secret.
const adminTo = (biz: any): string | undefined => (biz?.brand?.admin_email as string) || ADMIN_EMAIL || undefined;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

// ---------- time helpers ----------
function tzOffsetMin(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - d.getTime()) / 60000;
}
function zoned(date: string, time: string, tz: string) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = new Date(guess - tzOffsetMin(new Date(guess), tz) * 60000);
  t = new Date(guess - tzOffsetMin(t, tz) * 60000);
  return t;
}
const localDate = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
const weekday = (date: string) => new Date(date + "T00:00:00Z").getUTCDay();
const addDays = (date: string, n: number) =>
  new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const mins = (n: number) => n * 60000;
const validTz = (z: unknown): z is string => { if (typeof z !== "string" || !z) return false; try { new Intl.DateTimeFormat("en-AU", { timeZone: z }); return true; } catch { return false; } };
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
// How a session is named in texts: free strategy sessions vs paid package sessions.
const sessionLabel = (t: any) => (t?.payment_mode === "free" ? "free strategy session" : "hypnotherapy session");

// ---------- loaders ----------
async function loadType(business: string, slug: string) {
  const { data: biz } = await sb.from("businesses").select("*").eq("slug", business).eq("is_active", true).maybeSingle();
  if (!biz) return null;
  const { data: type } = await sb.from("appointment_types").select("*")
    .eq("business_id", biz.id).eq("slug", slug).eq("is_active", true).maybeSingle();
  if (!type) return null;
  if (type.location_id) {
    const { data: loc } = await sb.from("locations").select("kind, address").eq("id", type.location_id).maybeSingle();
    type.location_address = loc?.kind === "in_person" ? loc.address : null;
  }
  const { data: tc } = await sb.from("appointment_type_calendars").select("calendar_id").eq("appointment_type_id", type.id);
  const calendarIds = (tc ?? []).map((r) => r.calendar_id);
  const { data: cals } = await sb.from("calendars").select("*").in("id", calendarIds.length ? calendarIds : ["00000000-0000-0000-0000-000000000000"]);
  return { biz, type, calendars: cals ?? [] };
}

// Selin's private "book now" link (selinebeci.com/strategy/?quick=<code>#book): the minimum notice doesn't apply, so a person she
// sends it to can book any free time today. Only the code's SHA-256 is kept here. Ad visitors use the normal link and the normal notice.
const QUICK_HASH = "a35582b4cf7886bc2af19abe4b9ce79151c9597add9f84186c1202441a4a1efc";
async function isQuick(code: unknown) {
  if (typeof code !== "string" || !code || code.length > 64) return false;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  return Array.from(d).map((b) => b.toString(16).padStart(2, "0")).join("") === QUICK_HASH;
}

async function computeSlots(ctx: NonNullable<Awaited<ReturnType<typeof loadType>>>, from: string, days: number, excludeBookingId?: string, noNotice = false) {
  const { type, calendars, biz } = ctx;
  const tz = calendars[0]?.timezone ?? biz.timezone ?? "Australia/Sydney";
  const now = Date.now();
  const today = localDate(new Date(), tz);
  const maxDate = addDays(today, type.max_advance_days ?? 60);
  if (from < today) from = today;
  let to = addDays(from, Math.max(1, Math.min(days, 62)) - 1);
  if (to > maxDate) to = maxDate;
  if (from > to) return { timezone: tz, slots: [] as { start: string; calendar_id: string }[] };

  const calIds = calendars.map((c) => c.id);
  const { data: links } = await sb.from("availability_window_calendars").select("window_id, calendar_id").in("calendar_id", calIds);
  const winIds = [...new Set((links ?? []).map((l) => l.window_id))];
  const { data: windows } = winIds.length
    ? await sb.from("availability_windows").select("*").in("id", winIds)
    : { data: [] as any[] };

  // Days with their own hours (Settings > specific dates): on those days only that date's hours count, not the weekly ones.
  // A day listed with no hours is unavailable.
  const { data: dayRows } = await sb.from("availability_days").select("calendar_id, day").in("calendar_id", calIds).gte("day", from).lte("day", to);
  const ownDay = new Set((dayRows ?? []).map((r) => r.calendar_id + "|" + r.day));
  for (const w of windows ?? []) if (w.specific_date) {
    const c = (links ?? []).find((l) => l.window_id === w.id)?.calendar_id;
    if (c) ownDay.add(c + "|" + w.specific_date);
  }

  const rangeStart = zoned(from, "00:00", tz).toISOString();
  const rangeEnd = zoned(addDays(to, 1), "00:00", tz).toISOString();
  const [{ data: bookings }, { data: blocks }] = await Promise.all([
    sb.from("bookings").select("id, blocked_start, blocked_end, status, hold_expires_at, appointment_type_id, starts_at")
      .in("status", ["held", "pending_payment", "confirmed", "completed", "no_show"]).lt("blocked_start", rangeEnd).gt("blocked_end", rangeStart),
    sb.from("blocks").select("starts_at, ends_at").lt("starts_at", rangeEnd).gt("ends_at", rangeStart),
  ]);
  const busy: [number, number][] = [
    ...(bookings ?? []).filter((b) => b.id !== excludeBookingId).filter((b) => b.status !== "held" || !b.hold_expires_at || Date.parse(b.hold_expires_at) > now)
      .map((b) => [Date.parse(b.blocked_start), Date.parse(b.blocked_end)] as [number, number]),
    ...(blocks ?? []).map((b) => [Date.parse(b.starts_at), Date.parse(b.ends_at)] as [number, number]),
  ];
  const perDay: Record<string, number> = {};
  for (const b of bookings ?? []) if (b.appointment_type_id === type.id && b.id !== excludeBookingId) {
    const d = localDate(new Date(b.starts_at), tz); perDay[d] = (perDay[d] ?? 0) + 1;
  }

  const slots: { start: string; calendar_id: string }[] = [];
  const seen = new Set<string>();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (type.daily_limit && (perDay[d] ?? 0) >= type.daily_limit) continue;
    const wd = weekday(d);
    for (const w of windows ?? []) {
      const cal = (links ?? []).find((l) => l.window_id === w.id)?.calendar_id ?? calIds[0];
      const own = ownDay.has(cal + "|" + d);
      const applies = w.specific_date ? w.specific_date === d : (!own && w.weekday === wd);
      if (!applies) continue;
      if (w.valid_from && d < w.valid_from) continue;
      if (w.valid_until && d > w.valid_until) continue;
      const wStart = zoned(d, w.start_time, tz).getTime();
      const wEnd = zoned(d, w.end_time, tz).getTime();
      for (let s = wStart; s + mins(type.duration_minutes) <= wEnd; s += mins(type.slot_interval_minutes || 30)) {
        const e = s + mins(type.duration_minutes);
        if (s < now + mins(noNotice ? 5 : (type.min_notice_minutes ?? 0))) continue;
        const bs = s - mins(type.padding_before_minutes ?? 0), be = e + mins(type.padding_after_minutes ?? 0);
        if (busy.some(([a, b]) => overlaps(bs, be, a, b))) continue;
        const iso = new Date(s).toISOString();
        if (seen.has(iso)) continue;
        seen.add(iso);
        slots.push({ start: iso, calendar_id: cal });
      }
    }
  }
  slots.sort((a, b) => a.start.localeCompare(b.start));
  return { timezone: tz, slots };
}

// ---------- email ----------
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
// Selin's alerts always show Sydney time; when the client is elsewhere, their local time follows in brackets.
function adminWhen(iso: string, clientTz?: string | null) {
  const syd = fmtWhen(iso, "Australia/Sydney");
  if (!clientTz || !validTz(clientTz) || tzOffsetMin(new Date(iso), clientTz) === tzOffsetMin(new Date(iso), "Australia/Sydney")) return syd;
  const local = new Intl.DateTimeFormat("en-AU", { timeZone: clientTz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  const place = clientTz.split("/").pop()!.replace(/_/g, " ");
  return `${syd} (${local} in ${place})`;
}
async function notify(bookingId: string, clientId: string, kind: string, to: string, subject: string, html: string, biz: any, copyBusiness = true, attachments?: unknown[]) {
  const replyTo = kind === "admin_alert" ? undefined : (biz?.brand?.email_from ?? biz?.email ?? undefined);
  const { data: n } = await sb.from("notifications").insert({ booking_id: bookingId, client_id: clientId, channel: "email", kind }).select("id").single();
  try {
    const r = await sendEmail(to, subject, html, fromHeader(biz), replyTo, kind === "admin_alert" || !copyBusiness ? undefined : bccTo(biz), attachments);
    await sb.from("notifications").update(r.skipped ? { status: "skipped", error: "No email provider configured" } : { status: "sent", sent_at: new Date().toISOString() }).eq("id", n!.id);
  } catch (e) {
    await sb.from("notifications").update({ status: "failed", error: String(e) }).eq("id", n!.id);
  }
}

// Alert to the business: a short summary, then the exact email the client received.
function alertHtml(summary: string, clientHtml: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#333;padding:16px 18px;border:1px solid #ddd;border-radius:10px;margin:0 0 18px">${summary}</div>${clientHtml ? `<p style="font-family:Arial,sans-serif;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#888;margin:0 0 8px">Email sent to the client</p>${clientHtml}` : ""}`;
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

// ---------- calendar invite (.ics) inside our own email, so the client gets one email ----------
// Uses Google's iCalUID when there is a Google event, so a calendar that already has it updates the same entry.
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
  // fold long lines at 74 octets-ish
  const folded = lines.map((l) => { const out: string[] = []; while (l.length > 74) { out.push(l.slice(0, 74)); l = " " + l.slice(74); } out.push(l); return out.join("\r\n"); }).join("\r\n") + "\r\n";
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(folded)));
  return [{ filename: method === "CANCEL" ? "cancel.ics" : "invite.ics", content: b64, content_type: `text/calendar; charset=utf-8; method=${method}` }];
}

// ---------- Google Calendar + Meet ----------
const G_ID = Deno.env.get("GOOGLE_CLIENT_ID"), G_SECRET = Deno.env.get("GOOGLE_CLIENT_SECRET");
const G_ACCOUNT = (Deno.env.get("GOOGLE_CALENDAR_ACCOUNT") ?? "hello@selinebeci.com").toLowerCase();
const G_REDIRECT = "https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/booking/google/callback";
const G_SCOPES = "openid email https://www.googleapis.com/auth/calendar.events";
let gToken: { v: string; exp: number } | null = null;

function htmlPage(title: string, msg: string, status = 200) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font-family:Arial,sans-serif;background:#BDC9D3;color:#4D4953;display:grid;place-items:center;min-height:100vh;margin:0"><div style="background:#fff;padding:32px 36px;border-radius:18px 0;max-width:460px"><h1 style="font-family:Georgia,serif;font-weight:normal;color:#72595C;margin:0 0 12px">${esc(title)}</h1><p style="line-height:1.6;margin:0">${msg}</p></div></body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
function googleConnect() {
  if (!G_ID || !G_SECRET) return htmlPage("Not ready yet", "The Google client ID and secret haven't been saved in Supabase yet.", 400);
  const q = new URLSearchParams({ client_id: G_ID, redirect_uri: G_REDIRECT, response_type: "code", scope: G_SCOPES,
    access_type: "offline", prompt: "consent", login_hint: G_ACCOUNT, include_granted_scopes: "true", state: crypto.randomUUID() });
  return Response.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`, 302);
}
async function googleCallback(url: URL) {
  if (url.searchParams.get("error")) return htmlPage("Not connected", `Google said: ${esc(url.searchParams.get("error")!)}`, 400);
  const code = url.searchParams.get("code");
  if (!code || !G_ID || !G_SECRET) return htmlPage("Not connected", "Something was missing. Please try the connect link again.", 400);
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: G_ID, client_secret: G_SECRET, redirect_uri: G_REDIRECT, grant_type: "authorization_code" }) });
  const t = await r.json();
  if (!r.ok || !t.id_token) return htmlPage("Not connected", `Google refused the sign-in (${esc(t.error ?? r.status)}). Please try again.`, 400);
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(t.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(t.id_token.split(".")[1].length / 4) * 4, "=")), (c) => c.charCodeAt(0))));
  const email = String(claims.email ?? "").toLowerCase();
  if (email !== G_ACCOUNT) return htmlPage("Wrong account", `You signed in as ${esc(email)}. Please use ${esc(G_ACCOUNT)}.`, 403);
  if (!t.refresh_token) return htmlPage("Not connected", "Google didn't give a long-term permission. Please try the connect link again.", 400);
  if (!String(t.scope ?? "").includes("calendar.events")) return htmlPage("Not connected", "Calendar permission wasn't ticked. Please try again and allow calendar access.", 400);
  await sb.from("google_connections").upsert({ email, refresh_token: t.refresh_token, scope: t.scope, connected_at: new Date().toISOString() });
  gToken = null;
  return htmlPage("Google connected", `New bookings will now go onto the ${esc(email)} calendar with a Google Meet link, and clients will get a Google invite. You can close this page.`);
}
async function googleAccess(): Promise<string | null> {
  if (!G_ID || !G_SECRET) return null;
  if (gToken && gToken.exp > Date.now() + 60_000) return gToken.v;
  const { data: c } = await sb.from("google_connections").select("refresh_token").eq("email", G_ACCOUNT).maybeSingle();
  if (!c) return null;
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: G_ID, client_secret: G_SECRET, refresh_token: c.refresh_token, grant_type: "refresh_token" }) });
  const t = await r.json();
  if (!r.ok) { console.error("google token", t); return null; }
  gToken = { v: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 };
  return gToken.v;
}
const G_CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
async function gcal(method: string, path: string, body?: unknown) {
  const tok = await googleAccess();
  if (!tok) return null;
  const r = await fetch(G_CAL + path, { method, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok && r.status !== 410 && r.status !== 404) { console.error("gcal", method, r.status, await r.text()); return null; }
  return r.status === 204 ? {} : await r.json().catch(() => ({}));
}
// Creates the calendar event with a Meet link and invites the client. Never blocks the booking if Google fails.
async function googleCreate(booking: any, type: any, biz: any, client: { first: string; last: string; email: string; phone?: string }) {
  // Free sessions: Meet sessions only. Package sessions: always on Selin's Google Calendar (Meet when online).
  if (!type.google_meet && type.payment_mode !== "package_only") return null;
  try {
    const ev: any = await gcal("POST", "?conferenceDataVersion=1&sendUpdates=none", {
      summary: `${type.name} · ${client.first} ${client.last}`,
      description: `${type.payment_mode === "free" ? "Free strategy session" : type.name} with Selin (${biz.name}).\n\nNeed to change it? Reschedule or cancel here: ${biz.website}/booking?token=${booking.manage_token}`,
      start: { dateTime: booking.starts_at, timeZone: "Australia/Sydney" }, end: { dateTime: booking.ends_at, timeZone: "Australia/Sydney" },
      attendees: client.email ? [{ email: client.email, displayName: `${client.first} ${client.last}`.trim() }] : [],
      ...(type.location_address ? { location: type.location_address } : {}),
      ...(type.google_meet ? { conferenceData: { createRequest: { requestId: booking.id, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
      reminders: { useDefault: true }, guestsCanModify: false, guestsCanInviteOthers: false,
      extendedProperties: { private: { booking_id: booking.id } },
    });
    if (!ev?.id) return null;
    const meet = ev.hangoutLink ?? ev.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === "video")?.uri ?? null;
    await sb.from("bookings").update({ google_event_id: ev.id, ...(meet ? { video_link: meet } : {}) }).eq("id", booking.id);
    booking.google_event_id = ev.id;
    return meet as string | null;
  } catch (e) { console.error("googleCreate", e); return null; }
}
async function googleMove(eventId: string | null, startIso: string, endIso: string) {
  if (!eventId) return;
  try { await gcal("PATCH", `/${encodeURIComponent(eventId)}?sendUpdates=none`, { start: { dateTime: startIso, timeZone: "Australia/Sydney" }, end: { dateTime: endIso, timeZone: "Australia/Sydney" } }); }
  catch (e) { console.error("googleMove", e); }
}
async function googleCancel(eventId: string | null) {
  if (!eventId) return;
  try { await gcal("DELETE", `/${encodeURIComponent(eventId)}?sendUpdates=none`); } catch (e) { console.error("googleCancel", e); }
}

// ---------- reminders (email + SMS), run every 5 minutes by pg_cron ----------
// Safe to call publicly: it only sends reminders that are due, once each (unique index on booking+channel+due time).
function auPhone(raw: string) {
  let d = String(raw ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("61")) return "+" + d;
  if (d.startsWith("0")) return "+61" + d.slice(1);
  return d ? "+61" + d : "";
}
async function sendSms(to: string, body: string, biz: any) {
  const user = Deno.env.get("CLICKSEND_USERNAME"), key = Deno.env.get("CLICKSEND_API_KEY");
  if (!user || !key) return { skipped: true };
  const from = (biz?.brand?.sms_from as string) || Deno.env.get("SMS_FROM") || undefined;
  const r = await fetch("https://rest.clicksend.com/v3/sms/send", {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${user}:${key}`), "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ source: "booking", body, to, ...(from ? { from } : {}) }] }),
  });
  const j = await r.json().catch(() => ({}));
  const st = j?.data?.messages?.[0]?.status;
  if (!r.ok || (st && st !== "SUCCESS")) throw new Error(`sms ${r.status}: ${st ?? JSON.stringify(j).slice(0, 300)}`);
  return { sent: true };
}
function reminderHtml(biz: any, type: any, first: string, when: string, video: string | null, token: string, hours: number) {
  const base = `${biz.website}/booking?token=${token}`;
  const lead = hours >= 24 ? "tomorrow" : `in ${hours === 1 ? "an hour" : hours + " hours"}`;
  return emailShell(biz, `<p style="margin:0 0 10px">Hello beautiful soul,</p>
<p style="margin:0 0 10px">A gentle reminder that your ${esc(type.name)} is ${lead}, on <strong>${esc(when)}</strong>.</p>
${video ? `<p style="margin:0 0 10px">Join on Google Meet: <a href="${esc(video)}" style="color:{{accent}}">${esc(video)}</a></p>` : ""}
${type.location_address && !video
    ? `<p style="margin:0 0 10px">Your session is in person at <strong>${esc(type.location_address)}</strong>. Please turn your phone to airplane mode, avoid wearing perfume, and wear layers so you stay warm.</p>`
    : type.payment_mode === "free"
      ? `<p style="margin:0 0 10px">Please find a quiet room with a good internet connection where you won't be disturbed, and have your questions ready.</p>`
      : `<p style="margin:0 0 10px">Please find a quiet room with a good internet connection where you won't be disturbed, and put your phone on airplane mode.</p>`}
<p style="margin:0 0 10px;font-size:14px">Need to change it? <a href="${esc(base)}&do=reschedule" style="color:{{accent}}">Reschedule</a> or <a href="${esc(base)}&do=cancel" style="color:{{accent}}">cancel</a>${hours >= 24 ? " (up to 24 hours before)" : ""}.</p>
<p style="margin:0 0 10px">${type.payment_mode === "free" ? "I cannot wait to meet you!" : "I look forward to seeing you!"}</p>`);
}
function reminderSms(biz: any, type: any, first: string, when: string, video: string | null, token: string, hours: number) {
  const lead = hours >= 24 ? "tomorrow" : `in ${hours === 1 ? "1 hour" : hours + " hours"}`;
  const link = video ? ` Join: ${video}` : "";
  const manage = hours >= 24 ? ` Change or cancel: ${biz.website}/booking?token=${token}` : "";
  return `Hi ${first}, a reminder of your ${sessionLabel(type)} with Selin ${lead}, ${when}.${type?.location_address && !video ? ` At ${type.location_address}.` : ""}${link}${manage}`;
}
async function handleReminders() {
  const now = Date.now();
  const { data: rows } = await sb.from("bookings")
    .select("id, client_id, starts_at, created_at, video_link, manage_token, client_timezone, appointment_types(*), businesses(*), clients(first_name, email, phone)")
    .eq("status", "confirmed").gt("starts_at", new Date(now).toISOString()).lt("starts_at", new Date(now + mins(26 * 60)).toISOString());
  const out = { email: 0, sms: 0, skipped: 0, failed: 0 };
  const { data: locs } = await sb.from("locations").select("id, kind, address");
  for (const b of rows ?? []) {
    const t: any = b.appointment_types, biz: any = b.businesses, c: any = b.clients;
    const loc = (locs ?? []).find((l) => l.id === t.location_id);
    t.location_address = loc?.kind === "in_person" ? loc.address : null;
    const start = Date.parse(b.starts_at);
    const jobs: { channel: "email" | "sms"; off: number }[] = [
      ...((t.reminder_offsets_minutes ?? []) as number[]).map((off) => ({ channel: "email" as const, off })),
      ...((t.sms_reminder_offsets_minutes ?? []) as number[]).map((off) => ({ channel: "sms" as const, off })),
    ];
    for (const { channel, off } of jobs) {
      const due = start - mins(off);
      if (now < due) continue;                           // not yet
      if (Date.parse(b.created_at) > due) continue;      // booked after this reminder would have gone
      if (channel === "sms" && !c?.phone) continue;
      const { data: n, error } = await sb.from("notifications").insert({ booking_id: b.id, client_id: b.client_id, channel, kind: "reminder", scheduled_for: new Date(due).toISOString(), status: "queued" }).select("id").single();
      if (error || !n) continue;                         // already sent (unique index)
      const hours = Math.round(off / 60);
      try {
        const tz = b.client_timezone || "Australia/Sydney";
        const r = channel === "email"
          ? await sendEmail(c.email, `Reminder: ${t.name}, ${fmtWhen(b.starts_at, tz)}`, reminderHtml(biz, t, c.first_name, fmtWhen(b.starts_at, tz), b.video_link, b.manage_token, hours), fromHeader(biz), biz?.brand?.email_from ?? biz?.email, bccTo(biz))
          : await sendSms(auPhone(c.phone), reminderSms(biz, t, c.first_name, new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(b.starts_at)), b.video_link, b.manage_token, hours), biz);
        await sb.from("notifications").update((r as any).skipped ? { status: "skipped", error: channel === "sms" ? "SMS provider not configured" : "No email provider configured" } : { status: "sent", sent_at: new Date().toISOString() }).eq("id", n.id);
        if ((r as any).skipped) out.skipped++; else out[channel]++;
      } catch (e) {
        out.failed++;
        await sb.from("notifications").update({ status: "failed", error: String(e).slice(0, 500) }).eq("id", n.id);
      }
    }
  }
  return json({ ok: true, ...out });
}

// Text sent straight after booking (types with SMS reminders switched on).
async function confirmSms(booking: any, clientId: string, type: any, biz: any, first: string, phone: string, tz: string) {
  if (!(type.sms_reminder_offsets_minutes ?? []).length || !phone) return;
  const { data: n } = await sb.from("notifications").insert({ booking_id: booking.id, client_id: clientId, channel: "sms", kind: "confirmation", status: "queued" }).select("id").single();
  const when = new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(booking.starts_at));
  const text = `Hi ${first}, your ${sessionLabel(type)} with Selin is confirmed for ${when}.${booking.video_link ? ` Google Meet: ${booking.video_link}` : type.location_address ? ` At ${type.location_address}.` : ""} Details are in your email. Change or cancel: ${biz.website}/booking?token=${booking.manage_token}`;
  try {
    const r = await sendSms(auPhone(phone), text, biz);
    await sb.from("notifications").update((r as any).skipped ? { status: "skipped", error: "SMS provider not configured" } : { status: "sent", sent_at: new Date().toISOString() }).eq("id", n!.id);
  } catch (e) {
    await sb.from("notifications").update({ status: "failed", error: String(e).slice(0, 500) }).eq("id", n!.id);
  }
}

// Turns whatever the client typed (7/3, 0703, 7 March, 1990-03-07...) into DD/MM. null if it can't tell.
function normBday(raw: unknown): string | null {
  var v = String(raw == null ? "" : raw).trim().toLowerCase();
  if (!v) return "";
  var months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  var mi = -1;
  months.forEach(function (m, i) { if (mi < 0 && new RegExp("\\b" + m).test(v)) mi = i; });
  var nums: string[] = v.match(/\d+/g) || [];
  var d = 0, m = 0;
  if (mi >= 0) { m = mi + 1; var dn = nums.filter(function (n) { return n.length <= 2; })[0]; d = dn ? +dn : 0; }
  else if (nums.length === 1) {
    var s = nums[0];
    if (s.length === 8) { s = /^(19|20)/.test(s) ? s.slice(6, 8) + s.slice(4, 6) : s.slice(0, 4); }
    if (s.length === 6) s = s.slice(0, 4);
    if (s.length === 4) { d = +s.slice(0, 2); m = +s.slice(2, 4); }
    else if (s.length === 3) { d = +s.slice(0, 1); m = +s.slice(1, 3); if (m > 12) { d = +s.slice(0, 2); m = +s.slice(2); } }
  } else if (nums.length >= 2) {
    if (nums[0].length === 4 && nums.length >= 3) { d = +nums[2]; m = +nums[1]; }
    else { d = +nums[0]; m = +nums[1]; if (m > 12 && d <= 12) { var t = d; d = m; m = t; } }
  }
  var max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (m < 1 || m > 12 || d < 1 || d > max[m - 1]) return null;
  return (d < 10 ? "0" : "") + d + "/" + (m < 10 ? "0" : "") + m;
}

// ---------- strategy sessions: earlier bookings, and texts to Selin ----------
const isStrategy = (slug: string | null | undefined) => /strateg/i.test(String(slug ?? ""));
// The same person on either site: matched by email, or by phone however it was typed.
async function priorStrategy(email: string, phone: string) {
  const ph = auPhone(phone), local = ph.startsWith("+61") ? "0" + ph.slice(3) : "";
  const phones = [...new Set([ph, local, phone.trim()].filter((p) => p && !/[,()]/.test(p)))];
  const ors = [`email.ilike.${email.replace(/[,()%*\\]/g, "")}`, ...phones.map((p) => `phone.eq.${p}`)];
  const { data: clients } = await sb.from("clients").select("id, email, phone").or(ors.join(","));
  const ids = (clients ?? []).map((c) => c.id);
  if (!ids.length) return { noShow: null as any, upcoming: null as any };
  const { data: rows } = await sb.from("bookings")
    .select("id, client_id, starts_at, ends_at, status, google_event_id, appointment_types(slug, name, cancel_notice_minutes)")
    .in("client_id", ids).in("status", ["confirmed", "no_show"]).order("starts_at");
  const strat = (rows ?? []).filter((b: any) => isStrategy(b.appointment_types?.slug));
  // A no-show is one marked as such, or a session that has ended without Selin marking it attended (completed).
  const noShow = strat.filter((b) => b.status === "no_show" || (b.status === "confirmed" && Date.parse(b.ends_at) < Date.now())).pop() ?? null;
  if (noShow) (noShow as any).client = (clients ?? []).find((c) => c.id === noShow.client_id);
  const up: any = strat.find((b) => b.status === "confirmed" && Date.parse(b.starts_at) > Date.now()) ?? null;
  if (up) up.client = (clients ?? []).find((c) => c.id === up.client_id);
  return { noShow, upcoming: up };
}
function smsWhen(iso: string) {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}
// A text to Selin (brand.admin_sms, else the business phone). Logged with the booking's other notifications.
async function adminSms(bookingId: string, clientId: string, biz: any, body: string) {
  const to = auPhone((biz?.brand?.admin_sms as string) || biz?.phone || "");
  if (!to) return;
  const { data: n } = await sb.from("notifications").insert({ booking_id: bookingId, client_id: clientId, channel: "sms", kind: "admin_alert", status: "queued" }).select("id").single();
  try {
    const r = await sendSms(to, body, biz);
    if (n) await sb.from("notifications").update((r as any).skipped ? { status: "skipped", error: "SMS provider not configured" } : { status: "sent", sent_at: new Date().toISOString() }).eq("id", n.id);
  } catch (e) {
    if (n) await sb.from("notifications").update({ status: "failed", error: String(e).slice(0, 500) }).eq("id", n.id);
  }
}

// Someone who missed a strategy session (or it was never marked attended) tries to book again: they're stopped and asked
// to call or email, and Selin gets a heads-up. The missed date is only shown when both the email and phone match.
async function noShowBlock(biz: any, type: any, c: { first: string; last: string; email: string; phone: string }, missedBooking: any, wanted: string | null) {
  const contact = `call me on ${biz.phone ?? "0466 480 926"} or email ${biz.email ?? "hello@selinebeci.com"}`;
  const missed = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(missedBooking.starts_at));
  const to = adminTo(biz) ?? biz.email;
  if (to) await sendEmail(to, `Heads up: ${c.first} ${c.last} may contact you (no-show before)`, alertHtml(
    `<p style="margin:0 0 10px;color:#9b2c2c"><strong>Heads up.</strong> ${esc(c.first)} ${esc(c.last)} (${esc(c.email)}, ${esc(c.phone)}) tried to book a ${esc(type.name)}${wanted ? ` for ${esc(wanted)}` : ""}.</p>
<p style="margin:0 0 10px">They were a <strong>no-show</strong> for their strategy session on ${esc(missed)}, so they couldn't book online. They were asked to call or email you, so they may be in touch.</p>`, ""), fromHeader(biz)).catch((e) => console.error("noshow mail", e));
  const mc: any = missedBooking.client ?? {};
  const full = String(mc.email ?? "").toLowerCase() === c.email && auPhone(mc.phone ?? "") === auPhone(c.phone);
  return { ok: false, blocked: true, message: `You've booked with me before\n\nIt looks like you booked a strategy session${full ? ` on ${missed}` : ""} and weren't able to make it, so I can't book another one online.\n\nI'd still love to hear from you. Please ${contact}, and we'll find a time together.` };
}
// Step 1 of the booking page (name, email, phone): stops a past no-show before they choose a time.
async function handlePrecheck(body: any) {
  const ctx = await loadType(body.business, body.type);
  if (!ctx || !isStrategy(ctx.type.slug)) return json({ ok: true });
  const first = String(body.first_name ?? "").trim(), last = String(body.last_name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase(), phone = String(body.phone ?? "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !phone) return json({ ok: true });
  const prior = await priorStrategy(email, phone);
  if (prior.noShow) return json(await noShowBlock(ctx.biz, ctx.type, { first, last, email, phone }, prior.noShow, null));
  return json({ ok: true });
}

// ---------- handlers ----------
async function handleBook(body: any) {
  const ctx = await loadType(body.business, body.type);
  if (!ctx) return json({ error: "Unknown appointment type" }, 404);
  const { biz, type } = ctx;
  if (type.payment_mode === "package_only") return handleCreditBook(body, ctx);
  if (type.payment_mode !== "free") return json({ error: "Paid bookings are not enabled yet" }, 400);
  const first = String(body.first_name ?? "").trim(), last = String(body.last_name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase(), phone = String(body.phone ?? "").trim();
  if (!first || !last || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !phone)
    return json({ error: "Please fill in your first name, last name, email and phone." }, 400);
  const start = new Date(String(body.start));
  if (isNaN(start.getTime())) return json({ error: "Invalid time" }, 400);

  // required intake answers
  const { data: tf } = await sb.from("appointment_type_forms").select("form_id").eq("appointment_type_id", type.id);
  const formIds = (tf ?? []).map((r) => r.form_id);
  const { data: fields } = formIds.length ? await sb.from("intake_form_fields").select("*").in("form_id", formIds) : { data: [] as any[] };
  const answers: Record<string, string> = body.answers ?? {};
  for (const f of fields ?? []) if (f.required && !String(answers[f.id] ?? "").trim())
    return json({ error: f.field_type === "checkbox" ? "Please tick the box to agree to the Terms and Conditions before booking." : `Please answer: ${f.label}` }, 400);
  for (const f of fields ?? []) if (f.must_answer && String(answers[f.id] ?? "").trim().toLowerCase() !== String(f.must_answer).toLowerCase())
    return json({ error: f.must_message ?? `Please answer "${f.must_answer}" to: ${f.label}`, field_id: f.id }, 400);
  // Birthday is optional and never blocks a booking: tidy it to DD/MM when we can, otherwise keep what they typed.
  const badBday = new Set<string>();
  for (const f of fields ?? []) {
    const v = String(answers[f.id] ?? "").trim();
    if (f.field_type === "birthday" && v) {
      const n = normBday(v);
      if (n) answers[f.id] = n; else badBday.add(f.id);
    }
  }
  // Screening: a "Yes" to a blocking question (e.g. psychosis, hearing) stops the booking and warns the business.
  // The same email or phone is then blocked on later attempts, even with different answers.
  const blocked = await screen(biz, type, fields ?? [], answers, { first, last, email, phone });
  if (blocked) return json({ ok: false, blocked: true, message: blocked });

  const couponCode = String(body.coupon ?? "").trim();
  let coupon: any = null;
  if (couponCode) {
    const { data: c } = await sb.from("coupons").select("*").ilike("code", couponCode.replace(/[%_\\]/g, "")).eq("is_active", true).maybeSingle();
    const nowIso = new Date().toISOString();
    if (!c || (c.valid_from && c.valid_from > nowIso) || (c.valid_until && c.valid_until < nowIso) || (c.max_uses != null && (c.times_used ?? 0) >= c.max_uses))
      return json({ error: "Sorry, that coupon code isn't valid. Please check it, or leave it empty." }, 400);
    coupon = c;
  }

  const tz = ctx.calendars[0]?.timezone ?? "Australia/Sydney";
  const day = localDate(start, tz);
  const { slots } = await computeSlots(ctx, day, 1, undefined, await isQuick(body.quick));
  const slot = slots.find((s) => s.start === start.toISOString());
  if (!slot) return json({ error: "Sorry, that time has just been taken. Please choose another." }, 409);

  // Strategy sessions: one at a time per person, and no online booking after a no-show.
  let replacing: any = null;
  if (isStrategy(type.slug)) {
    const prior = await priorStrategy(email, phone);
    const contact = `call me on ${biz.phone ?? "0466 480 926"} or email ${biz.email ?? "hello@selinebeci.com"}`;
    if (prior.noShow) return json(await noShowBlock(biz, type, { first, last, email, phone }, prior.noShow, adminWhen(start.toISOString(), body.timezone)));
    const up = prior.upcoming;
    if (up) {
      const sameEmail = String(up.client.email ?? "").toLowerCase() === email;
      const samePhone = auPhone(up.client.phone ?? "") === auPhone(phone);
      if (!sameEmail || !samePhone) return json({ ok: false, blocked: true,
        message: `You already have a strategy session booked\n\nPlease check your confirmation email for the time and the link to reschedule. If you need help, ${contact}.` });
      const canMove = Date.parse(up.starts_at) - Date.now() > mins(up.appointment_types?.cancel_notice_minutes ?? 1440);
      if (body.existing !== "move" || !canMove)
        return json({ ok: false, existing: { start: up.starts_at, type: up.appointment_types?.name ?? "Strategy session", can_move: canMove, contact } });
      replacing = up;
    }
  }

  // client upsert by email
  let { data: client } = await sb.from("clients").select("*").ilike("email", email).maybeSingle();
  if (!client) {
    const ins = await sb.from("clients").insert({ first_name: first, last_name: last, email, phone, timezone: body.timezone ?? null, source: "web", source_business_id: biz.id }).select("*").single();
    if (ins.error) return json({ error: "Could not save your details" }, 500);
    client = ins.data;
  } else {
    await sb.from("clients").update({ first_name: first, last_name: last, phone, timezone: body.timezone ?? client.timezone, ...(client.source_business_id ? {} : { source_business_id: biz.id }) }).eq("id", client.id);
  }

  const intake: Record<string, string> = {}, cf: Record<string, string> = {};
  for (const f of fields ?? []) {
    const v = String(answers[f.id] ?? "").trim();
    if (!v) continue;
    intake[f.label] = v;
    if (f.client_field && !badBday.has(f.id)) cf[f.client_field] = v;
  }
  if (Object.keys(intake).length) await sb.from("clients").update({ ...cf, intake: { ...(client.intake ?? {}), ...intake } }).eq("id", client.id);

  const s = start.getTime(), e = s + mins(type.duration_minutes);
  const { data: booking, error } = await sb.from("bookings").insert({
    business_id: biz.id, calendar_id: slot.calendar_id, appointment_type_id: type.id, client_id: client.id,
    location_id: type.location_id, starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString(),
    blocked_start: new Date(s - mins(type.padding_before_minutes ?? 0)).toISOString(),
    blocked_end: new Date(e + mins(type.padding_after_minutes ?? 0)).toISOString(),
    status: "confirmed", price_cents: 0, client_notes: body.notes ?? null, client_timezone: body.timezone ?? null,
    video_link: type.google_meet ? null : ((biz.brand?.video_link as string) ?? VIDEO_LINK ?? null), source: "web", coupon_id: coupon?.id ?? null,
    rescheduled_from: replacing?.id ?? null,
  }).select("*").single();
  if (error) return json({ error: "Sorry, that time has just been taken. Please choose another." }, 409);
  if (replacing) {
    // The client chose to move their existing strategy session to this new time: the old one is cancelled quietly
    // (their new confirmation email replaces it).
    await sb.from("bookings").update({ status: "canceled", canceled_at: new Date().toISOString(), cancel_reason: "Moved by the client to a new time when booking again online" })
      .eq("id", replacing.id).eq("status", "confirmed");
    await googleCancel(replacing.google_event_id);
  }

  if (coupon) await sb.from("coupons").update({ times_used: (coupon.times_used ?? 0) + 1 }).eq("id", coupon.id);
  if (fields?.length) {
    await sb.from("booking_answers").insert(fields.filter((f) => answers[f.id] !== undefined)
      .map((f) => ({ booking_id: booking.id, field_id: f.id, label: f.label, value: String(answers[f.id]) })));
  }

  const meet = await googleCreate(booking, type, biz, { first, last, email, phone });
  if (meet) booking.video_link = meet;
  const when = fmtWhen(booking.starts_at, body.timezone || tz);
  const html = confirmationHtml(biz, type, first, booking.starts_at, body.timezone || tz, booking.video_link, booking.manage_token, "confirmed");
  await notify(booking.id, client.id, "confirmation", email, `Confirmed: ${type.name}, ${when}`, html, biz, !adminTo(biz), icsInvite("REQUEST", booking, type, biz, { name: `${first} ${last}`, email }));
  await confirmSms(booking, client.id, type, biz, first, phone, body.timezone || tz);
  const sydWhen = adminWhen(booking.starts_at, body.timezone);
  if (isStrategy(type.slug)) await adminSms(booking.id, client.id, biz, replacing
    ? `Strategy session moved: ${first} ${last} is now ${smsWhen(booking.starts_at)} (was ${smsWhen(replacing.starts_at)}).`
    : `New strategy session booked! ${first} ${last}, ${smsWhen(booking.starts_at)}. Yay! \u{1F389}`);
  if (adminTo(biz)) await notify(booking.id, client.id, "admin_alert", adminTo(biz)!, `${replacing ? "Rescheduled" : "New booking"}: ${first} ${last}, ${sydWhen}`,
    alertHtml(`<p style="margin:0 0 6px">${esc(first)} ${esc(last)} (${esc(email)}, ${esc(phone)}) ${replacing ? `already had a ${esc(replacing.appointment_types?.name ?? "strategy session")} on ${esc(fmtWhen(replacing.starts_at, "Australia/Sydney"))} and chose to move it to` : "booked"} <strong>${esc(type.name)}</strong> for ${esc(sydWhen)}.</p>${booking.video_link ? `<p style="margin:0 0 6px">Meet: ${esc(booking.video_link)}</p>` : ""}${(fields ?? []).filter((f) => answers[f.id]).map((f) => `<p style="margin:0 0 6px"><strong>${esc(f.label)}</strong><br>${esc(String(answers[f.id]))}</p>`).join("")}${coupon ? `<p style="margin:0 0 6px"><strong>Coupon code</strong><br>${esc(coupon.code)}</p>` : ""}${body.notes ? `<p style="margin:0">Notes: ${esc(body.notes)}</p>` : ""}`, html), biz);

  return json({ ok: true, booking: { start: booking.starts_at, end: booking.ends_at, type: type.name, token: booking.manage_token, video_link: booking.video_link } });
}

async function screen(biz: any, type: any, fields: any[], answers: Record<string, string>, c: { first: string; last: string; email: string; phone: string }) {
  const ph = auPhone(c.phone);
  const { data: prior } = await sb.from("booking_screening_blocks").select("*").eq("business_id", biz.id)
    .or(`email.ilike.${c.email.replace(/[,()%*\\]/g, "")},phone.eq.${ph.replace(/[^+\d]/g, "")}`).order("created_at").limit(1).maybeSingle();
  const answered = fields.filter((f) => f.label && answers[f.id] !== undefined)
    .map((f) => `<p style="margin:0 0 6px"><strong>${esc(f.label)}</strong><br>${esc(String(answers[f.id]))}</p>`).join("");
  const who = `${esc(c.first)} ${esc(c.last)} (${esc(c.email)}, ${esc(c.phone)})`;
  const to = adminTo(biz) ?? biz.email;
  const hit = fields.find((f) => f.block_answer && String(answers[f.id] ?? "").trim().toLowerCase() === String(f.block_answer).toLowerCase());
  if (prior) {
    // Show the message for what they answered now; if they now answer No, use the current wording for the original reason.
    const current = hit ?? fields.find((f) => f.block_reason && String(prior.reason).startsWith(f.block_reason));
    const attempts = (prior.attempts ?? 1) + 1;
    await sb.from("booking_screening_blocks").update({ attempts, last_attempt_at: new Date().toISOString() }).eq("id", prior.id);
    if (to) await sendEmail(to, `Second warning: ${c.first} ${c.last} tried to book again`, alertHtml(
      `<p style="margin:0 0 10px;color:#9b2c2c"><strong>Second warning.</strong> ${who} tried to book a ${esc(type.name)} again (attempt ${attempts}). The booking was blocked.</p>
<p style="margin:0 0 10px">On ${esc(fmtWhen(prior.created_at, "Australia/Sydney"))} they answered <strong>Yes</strong> about <strong>${esc(prior.reason)}</strong>${prior.email.toLowerCase() !== c.email ? ` using ${esc(prior.email)}` : ""}. Their answers this time:</p>${answered}`, ""), fromHeader(biz)).catch((e) => console.error("screen mail", e));
    return current?.block_message ?? prior.message ?? "Sorry, I'm not able to book this session for you. Please get in touch directly.";
  }
  if (!hit) return null;
  // Some questions (e.g. hearing) only stop this attempt: no flag is kept, so the client can change the answer and book.
  if (hit.block_remember !== false) await sb.from("booking_screening_blocks").insert({ business_id: biz.id, email: c.email, phone: ph || null, first_name: c.first, last_name: c.last, reason: hit.block_reason ?? hit.label, message: hit.block_message });
  if (to) await sendEmail(to, `Warning: booking blocked for ${c.first} ${c.last} (${hit.block_reason ?? "screening"})`, alertHtml(
    `<p style="margin:0 0 10px;color:#9b2c2c"><strong>Warning.</strong> ${who} tried to book a ${esc(type.name)} and answered <strong>Yes</strong> about <strong>${esc(hit.block_reason ?? hit.label)}</strong>. The booking was not made, and they were shown this message:</p>
<p style="margin:0 0 10px;font-style:italic">${esc(hit.block_message ?? "")}</p><p style="margin:0 0 10px">${hit.block_remember !== false ? "If they try again with the same email or phone, it will be blocked and you'll get a second warning." : "They can still book if they change this answer."} Their answers:</p>${answered}`, ""), fromHeader(biz)).catch((e) => console.error("screen mail", e));
  return hit.block_message ?? "Sorry, I'm not able to book this session for you. Please get in touch directly.";
}

// ---------- package sessions (paid packages; the client books with the private link from their payment email) ----------
async function loadCredit(code: string) {
  if (!/^[0-9a-f-]{36}$/i.test(code)) return null;
  const { data } = await sb.from("client_credits").select("id, code, business_id, business:businesses(slug), sessions_total, sessions_used, expires_at, clients(id, first_name, last_name, email, phone, timezone)")
    .eq("code", code).maybeSingle();
  return data as any;
}
async function handleCredit(code: string) {
  const cr = await loadCredit(code);
  if (!cr) return json({ error: "This booking link isn't valid. Please use the link in your payment email, or call 0466 480 926." }, 404);
  const { data: up } = await sb.from("bookings").select("starts_at, manage_token, appointment_types(name)")
    .eq("client_credit_id", cr.id).eq("status", "confirmed").gt("starts_at", new Date().toISOString()).order("starts_at");
  const expired = !!cr.expires_at && Date.parse(cr.expires_at) < Date.now();
  return json({
    first_name: cr.clients?.first_name ?? "", timezone: cr.clients?.timezone ?? null,
    business: cr.business?.slug ?? "selin-ebeci",
    sessions_total: cr.sessions_total, sessions_used: cr.sessions_used,
    remaining: expired ? 0 : Math.max(0, (cr.sessions_total ?? 0) - (cr.sessions_used ?? 0)),
    upcoming: (up ?? []).map((b: any) => ({ start: b.starts_at, type: b.appointment_types?.name, token: b.manage_token })),
  });
}
async function handleCreditBook(body: any, ctx: NonNullable<Awaited<ReturnType<typeof loadType>>>) {
  const { biz, type } = ctx;
  const code = String(body.credit ?? "").trim();
  const cr = await loadCredit(code);
  if (!cr) return json({ error: "This booking link isn't valid. Please use the link in your payment email, or call 0466 480 926." }, 400);
  if (cr.business_id && cr.business_id !== biz.id) return json({ error: "Please use the booking link in your package email." }, 400);
  if (cr.sessions_used >= cr.sessions_total) return json({ error: "You've already booked all the sessions in your package. To book more, please contact Selin." }, 400);
  const c = cr.clients;
  const start = new Date(String(body.start));
  if (isNaN(start.getTime())) return json({ error: "Invalid time" }, 400);
  const tz = ctx.calendars[0]?.timezone ?? "Australia/Sydney";
  const { slots } = await computeSlots(ctx, localDate(start, tz), 1);
  const slot = slots.find((s) => s.start === start.toISOString());
  if (!slot) return json({ error: "Sorry, that time has just been taken. Please choose another." }, 409);

  // Take one session from the package (atomic: never goes past the total).
  const { data: used } = await sb.rpc("use_credit", { p_code: code });
  if (!used || (Array.isArray(used) && !used.length)) return json({ error: "You've already booked all the sessions in your package. To book more, please contact Selin." }, 400);
  const clientTz = validTz(body.timezone) ? body.timezone : (c.timezone ?? null);
  const s = start.getTime(), e = s + mins(type.duration_minutes);
  const { data: booking, error } = await sb.from("bookings").insert({
    business_id: biz.id, calendar_id: slot.calendar_id, appointment_type_id: type.id, client_id: c.id,
    location_id: type.location_id, starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString(),
    blocked_start: new Date(s - mins(type.padding_before_minutes ?? 0)).toISOString(),
    blocked_end: new Date(e + mins(type.padding_after_minutes ?? 0)).toISOString(),
    status: "confirmed", price_cents: 0, client_credit_id: cr.id, client_notes: body.notes ?? null, client_timezone: clientTz,
    video_link: null, source: "web",
  }).select("*").single();
  if (error) {
    await sb.rpc("release_credit", { p_id: cr.id });
    return json({ error: "Sorry, that time has just been taken. Please choose another." }, 409);
  }
  if (validTz(body.timezone) && body.timezone !== c.timezone) await sb.from("clients").update({ timezone: body.timezone }).eq("id", c.id);

  const name = `${c.first_name} ${c.last_name ?? ""}`.trim();
  const meet = await googleCreate(booking, type, biz, { first: c.first_name, last: c.last_name ?? "", email: c.email, phone: c.phone });
  if (meet) booking.video_link = meet;
  const when = fmtWhen(booking.starts_at, clientTz || tz);
  const html = confirmationHtml(biz, type, c.first_name, booking.starts_at, clientTz || tz, booking.video_link, booking.manage_token, "confirmed");
  await notify(booking.id, c.id, "confirmation", c.email, `Confirmed: ${type.name}, ${when}`, html, biz, !adminTo(biz), icsInvite("REQUEST", booking, type, biz, { name, email: c.email }));
  await confirmSms(booking, c.id, type, biz, c.first_name, c.phone ?? "", clientTz || tz);
  const left = cr.sessions_total - cr.sessions_used - 1;
  if (adminTo(biz)) await notify(booking.id, c.id, "admin_alert", adminTo(biz)!, `New session: ${name}, ${adminWhen(booking.starts_at, clientTz)}`,
    alertHtml(`<p style="margin:0 0 6px">${esc(name)} (${esc(c.email)}${c.phone ? ", " + esc(c.phone) : ""}) booked <strong>${esc(type.name)}</strong> for ${esc(adminWhen(booking.starts_at, clientTz))}.</p><p style="margin:0 0 6px">Package: session ${cr.sessions_used + 1} of ${cr.sessions_total} (${left} left to book).</p>${booking.video_link ? `<p style="margin:0 0 6px">Meet: ${esc(booking.video_link)}</p>` : ""}`, html), biz);
  return json({ ok: true, remaining: left, booking: { start: booking.starts_at, end: booking.ends_at, type: type.name, token: booking.manage_token, video_link: booking.video_link } });
}

// ---------- admin booking (app.selinebeci.com, Calendar, "Book a session") ----------
// Selin books any client, any type, at any time: no opening hours, notice, limits, screening or clashes are checked.
// A package session is taken from the chosen package. The client gets the usual confirmation email and text with the Meet link,
// the booking goes into Google Calendar, and Selin gets the usual alert.
async function handleAdminBook(body: any) {
  const typeId = String(body.type_id ?? "");
  const { data: t0 } = await sb.from("appointment_types").select("slug, business_id, businesses(slug)").eq("id", typeId).maybeSingle();
  if (!t0) return json({ error: "Please choose a session type." }, 400);
  const ctx = await loadAnyType((t0 as any).businesses?.slug, t0.slug);
  if (!ctx) return json({ error: "That session type can't be found." }, 400);
  const { biz, type } = ctx;
  const start = adminStart(String(body.local_start ?? ""));
  if (!start) return json({ error: "Please choose a valid date and time." }, 400);

  // The client: an existing one, or a new one.
  let client: any = null;
  if (body.client_id) {
    ({ data: client } = await sb.from("clients").select("*").eq("id", String(body.client_id)).maybeSingle());
    if (!client) return json({ error: "That client can't be found." }, 400);
  } else {
    const first = String(body.first_name ?? "").trim().slice(0, 80), last = String(body.last_name ?? "").trim().slice(0, 80);
    const email = String(body.email ?? "").trim().toLowerCase().slice(0, 200), phone = String(body.phone ?? "").trim().slice(0, 40);
    if (!first) return json({ error: "Please enter the client's first name." }, 400);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "That email address doesn't look right." }, 400);
    if (email) ({ data: client } = await sb.from("clients").select("*").ilike("email", email).maybeSingle());
    if (!client) {
      const ins = await sb.from("clients").insert({ first_name: first, last_name: last, email: email || null, phone: phone || null, timezone: "Australia/Sydney", source: "admin", source_business_id: biz.id }).select("*").single();
      if (ins.error) return json({ error: "Couldn't save the client: " + ins.error.message }, 500);
      client = ins.data;
    } else {
      await sb.from("clients").update({ first_name: first, ...(last ? { last_name: last } : {}), ...(phone ? { phone } : {}) }).eq("id", client.id);
      client = { ...client, first_name: first, last_name: last || client.last_name, phone: phone || client.phone };
    }
  }

  // A package session, if chosen.
  let credit: any = null;
  if (body.credit_id) {
    ({ data: credit } = await sb.from("client_credits").select("id, code, client_id, sessions_total, sessions_used").eq("id", String(body.credit_id)).maybeSingle());
    if (!credit || credit.client_id !== client.id) return json({ error: "That package isn't this client's." }, 400);
    const { data: used } = await sb.rpc("use_credit", { p_code: credit.code });
    if (!used || (Array.isArray(used) && !used.length)) return json({ error: "All the sessions in that package are already booked." }, 400);
  }

  const s = start.getTime(), e = s + mins(type.duration_minutes);
  const { data: booking, error } = await sb.from("bookings").insert({
    business_id: biz.id, calendar_id: ctx.calendars[0]?.id ?? null, appointment_type_id: type.id, client_id: client.id,
    location_id: type.location_id, starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString(),
    blocked_start: new Date(s).toISOString(), blocked_end: new Date(e).toISOString(), allow_overlap: true,
    status: "confirmed", price_cents: 0, client_credit_id: credit?.id ?? null, client_timezone: client.timezone ?? "Australia/Sydney",
    internal_notes: String(body.notes ?? "").trim().slice(0, 2000) || null,
    video_link: type.google_meet ? null : ((biz.brand?.video_link as string) ?? VIDEO_LINK ?? null), source: "admin",
  }).select("*").single();
  if (error) {
    if (credit) await sb.rpc("release_credit", { p_id: credit.id });
    return json({ error: "Couldn't save the booking: " + error.message }, 500);
  }

  const first = client.first_name ?? "", last = client.last_name ?? "", name = `${first} ${last}`.trim();
  const tz = booking.client_timezone || "Australia/Sydney";
  const meet = await googleCreate(booking, type, biz, { first, last, email: client.email ?? "", phone: client.phone ?? "" });
  if (meet) booking.video_link = meet;
  const when = fmtWhen(booking.starts_at, tz);
  const html = confirmationHtml(biz, type, first, booking.starts_at, tz, booking.video_link, booking.manage_token, "confirmed");
  const sent = { email: false, sms: false };
  if (body.notify !== false) {
    if (client.email) { await notify(booking.id, client.id, "confirmation", client.email, `Confirmed: ${type.name}, ${when}`, html, biz, !adminTo(biz), icsInvite("REQUEST", booking, type, biz, { name, email: client.email })); sent.email = true; }
    if (client.phone) { await confirmSms(booking, client.id, type, biz, first, client.phone, tz); sent.sms = true; }
  }
  const pkg = credit ? `<p style="margin:0 0 6px">Package: session ${credit.sessions_used + 1} of ${credit.sessions_total} (${credit.sessions_total - credit.sessions_used - 1} left).</p>` : "";
  const sydWhen = adminWhen(booking.starts_at, tz);
  if (adminTo(biz)) await notify(booking.id, client.id, "admin_alert", adminTo(biz)!, `Booked by you: ${name}, ${sydWhen}`,
    alertHtml(`<p style="margin:0 0 6px">You booked ${esc(name)}${client.email ? ` (${esc(client.email)}${client.phone ? ", " + esc(client.phone) : ""})` : ""} for <strong>${esc(type.name)}</strong> on ${esc(sydWhen)}.</p>${pkg}${booking.video_link ? `<p style="margin:0 0 6px">Meet: ${esc(booking.video_link)}</p>` : ""}`, html), biz);
  return json({ ok: true, sent, booking: { id: booking.id, start: booking.starts_at, end: booking.ends_at, type: type.name, video_link: booking.video_link } });
}
// Like loadType, but private and inactive types are fine for Selin.
async function loadAnyType(business: string, slug: string) {
  const ctx = await loadType(business, slug);
  if (ctx) return ctx;
  const { data: biz } = await sb.from("businesses").select("*").eq("slug", business).maybeSingle();
  const { data: type } = biz ? await sb.from("appointment_types").select("*").eq("business_id", biz.id).eq("slug", slug).maybeSingle() : { data: null };
  if (!biz || !type) return null;
  const { data: tc } = await sb.from("appointment_type_calendars").select("calendar_id").eq("appointment_type_id", type.id);
  const ids = (tc ?? []).map((r) => r.calendar_id);
  const { data: cals } = await sb.from("calendars").select("*").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
  return { biz, type, calendars: cals ?? [] } as any;
}

async function handleGetBooking(token: string) {
  const { data: b } = await sb.from("bookings").select("id, starts_at, ends_at, status, video_link, client_timezone, client:clients(first_name, email), appointment_types(name, slug, cancel_notice_minutes), businesses(name, slug, website, phone, email)")
    .eq("manage_token", token).maybeSingle();
  if (!b) return json({ error: "Booking not found" }, 404);
  const at: any = b.appointment_types;
  const canCancel = b.status === "confirmed" && Date.parse(b.starts_at) - Date.now() > mins(at?.cancel_notice_minutes ?? 1440);
  const response = json({ booking: { ...b, can_cancel: canCancel } });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

// Admin actions use the caller's Supabase session, never a client booking link.
async function canManageBookings(req: Request) {
  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) return false;
  const { data: { user }, error } = await sb.auth.getUser(auth.slice(7));
  if (error || !user) return false;
  const { data } = await sb.from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
  return !!data;
}

const ADMIN_MANAGE_STATUSES = ["confirmed", "completed", "no_show", "pending_payment"];

function adminStart(value: string) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const tz = "Australia/Sydney";
  const start = zoned(match[1], match[2], tz);
  if (!Number.isFinite(start.getTime())) return null;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const matches = (date: Date) => localDate(date, tz) === match[1] && time.format(date) === match[2];
  if (!matches(start) || [60, -60].some((offset) => matches(new Date(start.getTime() + mins(offset))))) return null;
  return start;
}

async function handleCancel(identifier: string, reason?: string, admin = false) {
  const { data: b } = await sb.from("bookings").select("*, appointment_types(name, cancel_notice_minutes), businesses(name, email, website, phone, brand), clients(first_name, email)")
    .eq(admin ? "id" : "manage_token", identifier).maybeSingle();
  if (!b) return json({ error: "Booking not found" }, 404);
  if (b.status === "canceled") return json({ ok: true, already: true });
  const at: any = b.appointment_types;
  if (admin ? !ADMIN_MANAGE_STATUSES.includes(b.status)
    : b.status !== "confirmed" || Date.parse(b.starts_at) - Date.now() <= mins(at?.cancel_notice_minutes ?? 1440))
    return json({ error: admin ? "This booking cannot be cancelled in its current state." : "This booking can no longer be cancelled online. Please contact Selin directly." }, 400);
  const { data: updated, error } = await sb.from("bookings").update({
    status: "canceled", canceled_at: new Date().toISOString(), cancel_reason: reason ?? (admin ? "Cancelled by Selin in the admin calendar" : "Cancelled by client online"),
  }).eq("id", b.id).eq("status", b.status).eq("starts_at", b.starts_at).select("id").maybeSingle();
  if (error || !updated) return json({ error: "The appointment changed. Refresh it before trying again." }, 409);
  await googleCancel(b.google_event_id);
  const c: any = b.clients, biz: any = b.businesses;
  let again = `<a href="${esc(biz.website)}/strategy#book" style="color:{{accent}}">${esc(biz.website.replace("https://", ""))}/strategy</a>`;
  let back = "";
  if (b.client_credit_id) {
    await sb.rpc("release_credit", { p_id: b.client_credit_id });
    const { data: cr } = await sb.from("client_credits").select("code").eq("id", b.client_credit_id).maybeSingle();
    if (cr?.code) again = `<a href="${esc(biz.website)}/book-sessions?c=${esc(cr.code)}" style="color:{{accent}}">book your sessions</a>`;
    back = `<p style="margin:0 0 10px">This session has gone back into your package, so you can book it again.</p>`;
  }
  const cancelHtml = emailShell(biz, `<p style="margin:0 0 10px">Hello beautiful soul,</p><p style="margin:0 0 10px">Your ${esc(at.name)} on <strong>${esc(fmtWhen(b.starts_at, b.client_timezone || "Australia/Sydney"))}</strong> has been cancelled.</p>${back}<p style="margin:0 0 10px">If you'd like to book another time, you can do so here: ${again}</p>`);
  if (c.email) await notify(b.id, b.client_id, "cancellation", c.email, `Cancelled: ${at.name}`, cancelHtml, biz, !adminTo(biz), icsInvite("CANCEL", b, at, biz, { name: c.first_name, email: c.email }));
  if (adminTo(biz)) await notify(b.id, b.client_id, "admin_alert", adminTo(biz)!, `Booking cancelled: ${c.first_name}`, alertHtml(`<p style="margin:0">${admin ? "Selin cancelled the appointment for " : ""}${esc(c.first_name)} (${esc(c.email)})${admin ? ": " : " cancelled "}${esc(at.name)} on ${esc(adminWhen(b.starts_at, b.client_timezone))}.</p>`, cancelHtml), biz);
  return json({ ok: true });
}

async function handleReschedule(identifier: string, newStart: string, newTz?: string, admin = false) {
  const joined = admin
    ? "*, appointment_types(*), businesses(*), clients(first_name, last_name, email)"
    : "*, appointment_types(slug, name, cancel_notice_minutes), businesses(slug), clients(first_name, last_name, email)";
  const { data } = await sb.from("bookings").select(joined).eq(admin ? "id" : "manage_token", identifier).maybeSingle();
  const b: any = data;
  if (!b) return json({ error: "Booking not found" }, 404);
  const at: any = b.appointment_types;
  if (admin ? !ADMIN_MANAGE_STATUSES.includes(b.status)
    : b.status !== "confirmed" || Date.parse(b.starts_at) - Date.now() <= mins(at?.cancel_notice_minutes ?? 1440))
    return json({ error: admin ? "This booking cannot be rescheduled in its current state." : "This booking can no longer be changed online. Please contact Selin directly." }, 400);
  if (admin && b.class_session_id) return json({ error: "This booking is part of a class. Move the class to change its time." }, 400);
  const start = admin ? adminStart(newStart) : new Date(newStart);
  if (!start || !Number.isFinite(start.getTime()))
    return json({ error: admin ? "Choose a valid, unambiguous Sydney date and time." : "Invalid time" }, 400);
  if (admin && start.getTime() === Date.parse(b.starts_at)) return json({ error: "Choose a different date or time." }, 400);

  const ctx = admin ? null : await loadType(b.businesses.slug, at.slug);
  if (!admin && !ctx) return json({ error: "This session type is no longer available" }, 400);
  const t = ctx?.type ?? at, biz = ctx?.biz ?? b.businesses;
  const tz = ctx?.calendars[0]?.timezone ?? "Australia/Sydney";
  let calendarId = b.calendar_id;
  if (ctx) {
    const { slots } = await computeSlots(ctx, localDate(start, tz), 1, b.id);
    const slot = slots.find((s) => s.start === start.toISOString());
    if (!slot) return json({ error: "Sorry, that time has just been taken. Please choose another." }, 409);
    calendarId = slot.calendar_id;
  }
  const oldStart = b.starts_at;
  const duration = admin ? Date.parse(b.ends_at) - Date.parse(oldStart) : mins(t.duration_minutes);
  const before = admin ? Date.parse(oldStart) - Date.parse(b.blocked_start) : mins(t.padding_before_minutes ?? 0);
  const after = admin ? Date.parse(b.blocked_end) - Date.parse(b.ends_at) : mins(t.padding_after_minutes ?? 0);
  const s = start.getTime(), e = s + duration;
  const { data: updated, error } = await sb.from("bookings").update({
    starts_at: start.toISOString(), ends_at: new Date(e).toISOString(), calendar_id: calendarId,
    blocked_start: new Date(s - before).toISOString(), blocked_end: new Date(e + after).toISOString(),
    internal_notes: [b.internal_notes, `Rescheduled by ${admin ? "Selin" : "client"} from ${oldStart}`].filter(Boolean).join("\n"),
    ...(admin ? { allow_overlap: false } : {}),
    ...(newTz ? { client_timezone: newTz } : {}),
  }).eq("id", b.id).eq("status", b.status).eq("starts_at", oldStart).select("id").maybeSingle();
  if (error) {
    if (error.code === "23P01" || /TIME_BOOKED|TIME_BLOCKED|TIME_CLASS/.test(error.message))
      return json({ error: "That time overlaps an appointment, class or block. Choose another time." }, 409);
    return json({ error: "The appointment could not be rescheduled." }, 400);
  }
  if (!updated) return json({ error: "The appointment changed. Refresh it before trying again." }, 409);
  await googleMove(b.google_event_id, new Date(s).toISOString(), new Date(e).toISOString());
  const c: any = b.clients;
  if (newTz) { b.client_timezone = newTz; await sb.from("clients").update({ timezone: newTz }).eq("id", b.client_id); }
  const when = fmtWhen(new Date(s).toISOString(), b.client_timezone || tz);
  const reHtml = confirmationHtml(biz, t, c.first_name, new Date(s).toISOString(), b.client_timezone || tz, b.video_link, b.manage_token, "rescheduled");
  if (c.email) await notify(b.id, b.client_id, "reschedule", c.email, `Rescheduled: ${t.name}, ${when}`, reHtml, biz, !adminTo(biz), icsInvite("REQUEST", { ...b, starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString() }, t, biz, { name: `${c.first_name} ${c.last_name ?? ""}`.trim(), email: c.email }));
  if (adminTo(biz)) await notify(b.id, b.client_id, "admin_alert", adminTo(biz)!, `Rescheduled: ${c.first_name} ${c.last_name ?? ""}, ${adminWhen(new Date(s).toISOString(), b.client_timezone)}`,
    alertHtml(`<p style="margin:0">${admin ? "Selin moved the appointment for " : ""}${esc(c.first_name)} ${esc(c.last_name ?? "")} (${esc(c.email)})${admin ? ": " : " moved their "}${esc(t.name)} from ${esc(fmtWhen(oldStart, "Australia/Sydney"))} to <strong>${esc(adminWhen(new Date(s).toISOString(), b.client_timezone))}</strong>.</p>`, reHtml), biz);
  return json({ ok: true, booking: { start: new Date(s).toISOString(), end: new Date(e).toISOString() } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname.endsWith("/google/connect")) return googleConnect();
    if (req.method === "GET" && url.pathname.endsWith("/google/callback")) return googleCallback(url);
    if (req.method === "GET") {
      const action = url.searchParams.get("action");
      if (action === "type" || action === "slots") {
        const ctx = await loadType(url.searchParams.get("business") ?? "", url.searchParams.get("type") ?? "");
        if (!ctx) return json({ error: "Unknown appointment type" }, 404);
        if (action === "type") {
          const { data: tf } = await sb.from("appointment_type_forms").select("form_id").eq("appointment_type_id", ctx.type.id);
          const formIds = (tf ?? []).map((r) => r.form_id);
          const { data: fields } = formIds.length ? await sb.from("intake_form_fields").select("id,label,field_type,options,required,sort_order,must_answer,must_message").in("form_id", formIds).order("sort_order") : { data: [] };
          const { data: forms } = formIds.length ? await sb.from("intake_forms").select("name,description").in("id", formIds) : { data: [] };
          const t = ctx.type;
          return json({ business: { name: ctx.biz.name, brand: ctx.biz.brand, phone: ctx.biz.phone },
            type: { name: t.name, description: t.description, duration_minutes: t.duration_minutes, price_cents: t.price_cents, max_advance_days: t.max_advance_days },
            timezone: ctx.calendars[0]?.timezone ?? "Australia/Sydney", fields, form: forms?.[0] ?? null, coupons: true });
        }
        const from = url.searchParams.get("from") ?? localDate(new Date(), "Australia/Sydney");
        const days = Number(url.searchParams.get("days") ?? 14);
        return json(await computeSlots(ctx, from, days, undefined, await isQuick(url.searchParams.get("quick"))));
      }
      if (action === "reminders") return handleReminders();
      if (action === "booking") return handleGetBooking(url.searchParams.get("token") ?? "");
      if (action === "credit") return handleCredit(url.searchParams.get("c") ?? "");
      return json({ error: "Unknown action" }, 400);
    }
    if (req.method === "POST") {
      const body = await req.json();
      if (body.action === "admin_cancel" || body.action === "admin_reschedule") {
        if (!(await canManageBookings(req))) return json({ error: "Admin access required." }, 403);
        const id = String(body.booking_id ?? "");
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return json({ error: "Invalid booking ID." }, 400);
        return body.action === "admin_cancel"
          ? handleCancel(id, undefined, true)
          : handleReschedule(id, String(body.local_start ?? ""), undefined, true);
      }
      if (body.action === "admin_book") {
        if (!(await canManageBookings(req))) return json({ error: "Admin access required." }, 403);
        return handleAdminBook(body);
      }
      if (body.action === "precheck") return handlePrecheck(body);
      if (body.action === "book") return handleBook(body);
      if (body.action === "cancel") return handleCancel(String(body.token ?? ""), body.reason);
      if (body.action === "reschedule") return handleReschedule(String(body.token ?? ""), String(body.start ?? ""), validTz(body.timezone) ? body.timezone : undefined);
      return json({ error: "Unknown action" }, 400);
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Please try again or call 0466 480 926." }, 500);
  }
});
