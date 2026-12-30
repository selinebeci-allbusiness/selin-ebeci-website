// Offers after a free strategy session.
//   POST {action:"attendance", booking_id, attended:true|false}  (admin, Authorization: Bearer <user JWT>)
//        -> sets the booking to completed / no_show. When attended on a free session, emails the offers and sends a follow-up SMS once.
//   POST {action:"resend_offers", booking_id}                      (admin) -> sends the offers email again
//   GET  ?action=offer&t=<token>                                    -> client's first name, options, current choice
//   POST {action:"choose", t, choice}                               -> saves the client's choice
//   POST {action:"checkout", t, choice}                             -> Stripe Checkout link for the chosen option
//   POST {action:"confirm", t, session_id}                          -> after Stripe: record the payment and add the sessions
//   GET  ?action=reconcile                                          -> (cron) records any paid checkouts that never came back to the page
// Busy prices: when 3+ Deep Dive or Mastery packages were paid in the last 7 days, a newly emailed offer gets price_tier "busy" (pay.ts BUSY_PLANS:
// Initial $500, everything else doubled). The client is shown and charged their offer's tier, even if the level changes later.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { PLANS, BUSY_LABELS, planFor, stripe, stripeReady, createCheckout, capSubscription } from "./pay.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
const OFFER_BUSINESS = "selin-ebeci";
const SITE = "https://www.selinebeci.com";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- admin check: the caller's own Supabase session must belong to an admin ----------
async function isAdmin(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const { data: u } = await sb.auth.getUser(auth.slice(7));
  if (!u?.user) return false;
  const { data } = await sb.from("admin_users").select("user_id").eq("user_id", u.user.id).maybeSingle();
  return !!data;
}

// ---------- email (same look as the booking emails) ----------
function fromHeader(biz: any) {
  const addr = biz?.brand?.email_from as string | undefined;
  if (addr) return `${biz.name} <${addr}>`;
  return Deno.env.get("EMAIL_FROM") ?? `${biz?.name ?? "Selin Ebeci Hypnotherapy"} <bookings@selinebeci.com>`;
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
<div style="padding:28px;color:${text};font-size:16px;line-height:1.65">${inner.replaceAll("{{accent}}", accent)}${signature(biz)}</div>
</div></div>`;
}
// Option titles in the website's brand font (sweet-sans-pro), as images, because email apps can't load web fonts.
// Used only while the title still matches the image; otherwise the title falls back to bold capitals in Arial.
const TITLE_IMAGES: Record<number, { title: string; width: number }> = {
  1: { title: "Initial Hypnotherapy Session", width: 466 },
  2: { title: "Hypnotherapy Subscription", width: 451 },
  3: { title: "Holding Space Package", width: 393 },
  4: { title: "Deep Dive Package", width: 335 },
  5: { title: "Mastery Package", width: 320 },
};
function titleHtml(n: number, title: string) {
  const text = `Option ${n}: ${title}`.toUpperCase();
  const img = TITLE_IMAGES[n];
  if (img && img.title === title) {
    return `<p style="margin:0 0 6px;line-height:0"><img src="https://www.selinebeci.com/assets/email/option-${n}.png" width="${img.width}" height="24" alt="${esc(text)}" style="display:block;max-width:100%;height:auto;border:0;color:#72595C;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;letter-spacing:.12em"></p>`;
  }
  return `<p style="margin:0 0 4px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;letter-spacing:.12em;color:#72595C">${esc(text)}</p>`;
}
function offersEmail(biz: any, first: string, token: string, options: any[]) {
  const base = `${biz.website ?? "https://www.selinebeci.com"}/next-steps?t=${token}&o=`;
  const groups = new Map<number, any[]>();
  for (const o of options) groups.set(o.option_number, [...(groups.get(o.option_number) ?? []), o]);
  let body = `<p style="margin:0 0 10px">Hi ${esc(first)},</p><p style="margin:0 0 22px">Here are your options going forwards.</p>`;
  for (const [n, list] of groups) {
    const o = list[0];
    body += `<div style="margin:0 0 24px">
${titleHtml(n, o.option_title)}
${o.option_subtitle ? `<p style="margin:0 0 8px">${esc(o.option_subtitle)}</p>` : ""}
${list.map((x) => `<p style="margin:0 0 4px">&bull; <a href="${esc(base + x.slug)}" style="color:{{accent}};font-weight:bold">${esc(x.label)}</a></p>`).join("")}
${o.price_label ? `<p style="margin:8px 0 0">${esc(o.price_label)}</p>` : ""}
</div>`;
  }
  return emailShell(biz, body);
}
async function sendEmail(to: string, subject: string, html: string, biz: any) {
  if (!RESEND_KEY) return { skipped: true };
  const bcc = (biz?.brand?.bcc_email as string) || (biz?.brand?.admin_email as string) || biz?.email;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: fromHeader(biz), to, subject, html, reply_to: biz?.brand?.email_from ?? biz?.email,
      ...(bcc && bcc.toLowerCase() !== to.toLowerCase() ? { bcc } : {}) }),
  });
  if (!r.ok) throw new Error(`email ${r.status}: ${await r.text()}`);
  return { sent: true };
}

// A stable notification ID claims this booking's SMS before contacting ClickSend.
async function attendanceSmsId(bookingId: string) {
  const key = new TextEncoder().encode("offers:attendance-sms:" + bookingId);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
  const hex = Array.from(bytes.slice(0, 16), (n) => n.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function smsNumber(raw: string | null) {
  const number = String(raw ?? "").replace(/[^+\d]/g, "");
  const normalized = number.startsWith("+") ? number
    : number.startsWith("00") ? "+" + number.slice(2)
    : number.startsWith("61") ? "+" + number
    : number.startsWith("0") ? "+61" + number.slice(1)
    : number ? "+61" + number : "";
  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : "";
}

async function sendAttendanceSms(bookingId: string, clientId: string, phone: string | null, biz: any) {
  const id = await attendanceSmsId(bookingId);
  const { error: claimError } = await sb.from("notifications").insert({
    id, booking_id: bookingId, client_id: clientId, channel: "sms", kind: "follow_up", status: "queued",
  });
  if (claimError) {
    if (claimError.code === "23505") return "already_recorded";
    console.error("Could not register the attendance SMS", claimError.code);
    return "failed";
  }
  const to = smsNumber(phone);
  const username = Deno.env.get("CLICKSEND_USERNAME");
  const apiKey = Deno.env.get("CLICKSEND_API_KEY");
  const from = biz?.brand?.sms_from || Deno.env.get("SMS_FROM");
  const message = "Hi, it's Selin. It was lovely meeting you today. I've just emailed you the follow-up details from our session. If you don't see the email in your inbox, it might have gone to your Spam or Promotions folder. If you have any questions, just reply here.";
  let status = "skipped";
  let error: string | null = !to ? "No valid mobile number on file." : "ClickSend credentials are not configured.";
  if (to && username && apiKey) {
    try {
      const response = await fetch("https://rest.clicksend.com/v3/sms/send", {
        method: "POST",
        headers: { Authorization: "Basic " + btoa(`${username}:${apiKey}`), "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ source: "attendance", to, body: message, ...(from ? { from } : {}) }] }),
      });
      const result = await response.json().catch(() => null);
      const messageStatus = result?.data?.messages?.[0]?.status;
      if (!response.ok || messageStatus !== "SUCCESS") throw new Error(`ClickSend rejected the message (HTTP ${response.status}, ${messageStatus ?? "no message status"}).`);
      status = "sent";
      error = null;
    } catch (cause) {
      status = "failed";
      error = cause instanceof Error ? cause.message : "ClickSend request failed.";
    }
  }
  const { error: logError } = await sb.from("notifications")
    .update({ status, error, ...(status === "sent" ? { sent_at: new Date().toISOString() } : {}) }).eq("id", id);
  if (logError) console.error("Could not record the attendance SMS result", logError.code);
  return status;
}

// Busy prices apply while 3 or more Deep Dive or Mastery packages were paid in the last 7 days (both businesses share this table).
// The Initial session, the subscription and Holding Space don't count.
const BUSY_SALES = 3;
const BUSY_COUNTS = ["deep-full", "deep-plan", "mastery-full", "mastery-plan"];
async function priceTierNow() {
  const { count } = await sb.from("client_offers").select("id", { count: "exact", head: true })
    .gte("paid_at", new Date(Date.now() - 7 * 86400000).toISOString()).in("choice", BUSY_COUNTS);
  return (count ?? 0) >= BUSY_SALES ? "busy" : "standard";
}
// Options with the price line for this client's tier.
async function optionsFor(tier?: string | null) {
  const list = await activeOptions();
  return tier === "busy" ? list.map((x: any) => ({ ...x, price_label: BUSY_LABELS[x.slug] ?? x.price_label })) : list;
}

async function activeOptions() {
  const { data } = await sb.from("offer_options").select("slug,option_number,option_title,option_subtitle,label,price_label,description,sort_order").eq("is_active", true).order("sort_order");
  return data ?? [];
}

async function sendOffers(bookingId: string, sendFollowUpSms = false) {
  const { data: b } = await sb.from("bookings").select("id,client_id,clients(first_name,email,phone)").eq("id", bookingId).single();
  const c: any = b?.clients;
  if (!b || !c?.email) return { error: "This client has no email address." };
  const { data: biz } = await sb.from("businesses").select("*").eq("slug", OFFER_BUSINESS).single();
  let { data: offer } = await sb.from("client_offers").select("*").eq("booking_id", b.id).maybeSingle();
  if (!offer) ({ data: offer } = await sb.from("client_offers").insert({ booking_id: b.id, client_id: b.client_id, price_tier: await priceTierNow() }).select("*").single());
  // The price level is set when the offers are first emailed; a resend shows the same prices.
  else if (!offer.sent_at && !offer.paid_at) ({ data: offer } = await sb.from("client_offers").update({ price_tier: await priceTierNow() }).eq("id", offer.id).select("*").single());
  const first = (c.first_name ?? "").trim() || "there";
  const subject = `${first}, 🌱 thank you for scheduling your session – next steps ✨`;
  const { data: n } = await sb.from("notifications").insert({ booking_id: b.id, client_id: b.client_id, channel: "email", kind: "follow_up" }).select("id").single();
  try {
    const r = await sendEmail(c.email, subject, offersEmail(biz, first, offer!.token, await optionsFor(offer!.price_tier)), biz);
    if (r.skipped) {
      await sb.from("notifications").update({ status: "skipped", error: "No email provider configured" }).eq("id", n!.id);
      return { error: "Email isn't set up, so the offers were not sent.", offer };
    }
    await sb.from("notifications").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", n!.id);
    ({ data: offer } = await sb.from("client_offers").update({ sent_at: new Date().toISOString() }).eq("id", offer!.id).select("*").single());
    const sms = sendFollowUpSms ? await sendAttendanceSms(b.id, b.client_id, c.phone, biz) : undefined;
    return { sent: true, offer, sms };
  } catch (e) {
    await sb.from("notifications").update({ status: "failed", error: String(e) }).eq("id", n!.id);
    return { error: "The offers email failed to send: " + String(e), offer };
  }
}

async function handleAttendance(bookingId: string, attended: boolean) {
  const { data: b } = await sb.from("bookings").select("id,status,price_cents,appointment_types(payment_mode,price_cents)").eq("id", bookingId).maybeSingle();
  if (!b) return json({ error: "Booking not found" }, 404);
  if (b.status === "canceled") return json({ error: "This booking was cancelled." }, 400);
  await sb.from("bookings").update({ status: attended ? "completed" : "no_show" }).eq("id", b.id);
  const t: any = b.appointment_types;
  const free = t?.payment_mode === "free" || (t?.price_cents ?? 0) === 0;
  let offers: unknown = null;
  if (attended && free) {
    const { data: existing } = await sb.from("client_offers").select("sent_at").eq("booking_id", b.id).maybeSingle();
    offers = existing?.sent_at ? { already_sent: true } : await sendOffers(b.id, true);
  }
  const { data: offer } = await sb.from("client_offers").select("token,choice,chosen_at,sent_at").eq("booking_id", b.id).maybeSingle();
  return json({ ok: true, status: attended ? "completed" : "no_show", offers, offer });
}

function packageIsFullyBooked(credit: { sessions_total: number | null; sessions_used: number } | null) {
  return !!credit?.sessions_total && credit.sessions_total > 0 && credit.sessions_used >= credit.sessions_total;
}

async function handleRenewalOffer(code: string) {
  if (!UUID.test(code)) return json({ error: "This package link isn't valid." }, 404);
  const { data: credit, error: lookupError } = await sb.from("client_credits")
    .select("id,client_id,sessions_total,sessions_used").eq("code", code).maybeSingle();
  if (lookupError) return json({ error: "Couldn't load your package. Please try again." }, 500);
  if (!credit) return json({ error: "This package link isn't valid." }, 404);
  if (!packageIsFullyBooked(credit)) return json({ error: "You still have sessions to book in this package." }, 409);

  const { error: writeError } = await sb.from("client_offers")
    .upsert({ renewal_credit_id: credit.id, client_id: credit.client_id, price_tier: await priceTierNow() }, { onConflict: "renewal_credit_id", ignoreDuplicates: true });
  if (writeError) return json({ error: "Couldn't load purchase options. Please try again." }, 500);
  const { data: offer, error: offerError } = await sb.from("client_offers")
    .select("id, token, paid_at, price_tier").eq("renewal_credit_id", credit.id).single();
  if (offerError || !offer) return json({ error: "Couldn't load purchase options. Please try again." }, 500);

  const response = offer.paid_at
    ? json({ paid: true, book_url: await bookUrl(offer.id), next_url: `/next-steps/?t=${offer.token}` })
    : json({
      next_url: `/next-steps/?t=${offer.token}`,
      options: (await activeOptions()).filter((option) => PLANS[option.slug]).map((option) => ({
        slug: option.slug, label: option.label, price: planFor(option.slug, offer.price_tier).summary,
      })),
    });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

async function handleGetOffer(token: string) {
  if (!UUID.test(token)) return json({ error: "This link isn't valid." }, 404);
  const { data: o } = await sb.from("client_offers").select("id,choice,paid_at,price_tier,clients(first_name)").eq("token", token).maybeSingle();
  if (!o) return json({ error: "This link isn't valid." }, 404);
  const book_url = o.paid_at ? await bookUrl(o.id) : null;
  const options = (await optionsFor(o.price_tier)).map((x: any) => ({ ...x, payment: planFor(x.slug, o.price_tier)?.summary ?? x.price_label }));
  return json({ first_name: (o.clients as any)?.first_name ?? "", choice: o.choice, paid: !!o.paid_at, book_url, can_pay: stripeReady(), options });
}

async function handleChoose(token: string, choice: string) {
  if (!UUID.test(token)) return json({ error: "This link isn't valid." }, 404);
  const { data: opt } = await sb.from("offer_options").select("slug").eq("slug", choice).eq("is_active", true).maybeSingle();
  if (!opt) return json({ error: "Unknown option" }, 400);
  const { data, error } = await sb.from("client_offers").update({ choice, chosen_at: new Date().toISOString() }).eq("token", token).is("paid_at", null).select("choice").maybeSingle();
  if (error || !data) return json({ error: "This link isn't valid." }, 404);
  return json({ ok: true, choice: data.choice });
}

async function handleCheckout(token: string, choice: string) {
  if (!UUID.test(token)) return json({ error: "This link isn't valid." }, 404);
  if (!PLANS[choice]) return json({ error: "Please choose an option first." }, 400);
  if (!stripeReady()) return json({ error: "Online payment isn't switched on yet. Please contact hello@selinebeci.com to book." }, 503);
  const { data: o } = await sb.from("client_offers")
    .select("id,paid_at,price_tier,renewal_credit_id,renewal:client_credits(sessions_total,sessions_used),clients(email,stripe_customer_id)")
    .eq("token", token).maybeSingle();
  if (!o) return json({ error: "This link isn't valid." }, 404);
  if (o.paid_at) return json({ error: "You've already booked and paid. Selin will be in touch." }, 409);
  if (o.renewal_credit_id && !packageIsFullyBooked(o.renewal as any))
    return json({ error: "You have sessions available again. Open your Book Sessions link to schedule them." }, 409);
  if (o.renewal_credit_id && !(await activeOptions()).some((option) => option.slug === choice))
    return json({ error: "That purchase option is no longer available. Please choose a different option." }, 400);
  await sb.from("client_offers").update({ choice, chosen_at: new Date().toISOString() }).eq("id", o.id);
  const c: any = o.clients;
  const { data: biz } = await sb.from("businesses").select("website").eq("slug", OFFER_BUSINESS).single();
  const s = await createCheckout({ offerId: o.id, token, choice, tier: o.price_tier, email: c?.email ?? undefined, customer: c?.stripe_customer_id ?? undefined, site: biz?.website ?? "https://www.selinebeci.com" });
  return json({ url: s.url });
}

// Records a completed Stripe checkout once: payment, sessions on the client's account, offer marked paid,
// payment plan capped at its number of payments, and an alert email to Selin.
async function finalize(session: any) {
  const offerId = session?.metadata?.offer_id, choice = session?.metadata?.choice;
  const busy = session?.metadata?.tier === "busy";
  const plan = planFor(choice, busy ? "busy" : "standard");
  if (!offerId || !plan || session.status !== "complete" || !["paid", "no_payment_required"].includes(session.payment_status)) return { done: false };
  const { data: offer } = await sb.from("client_offers").select("id,client_id,paid_at,clients(first_name,last_name,email,stripe_customer_id)").eq("id", offerId).maybeSingle();
  if (!offer) return { done: false };
  const { data: pay, error } = await sb.from("payments").insert({
    client_id: offer.client_id, amount_cents: session.amount_total ?? plan.amount, currency: "AUD", status: "succeeded", method: "stripe",
    stripe_checkout_session_id: session.id, stripe_payment_intent_id: typeof session.payment_intent === "string" ? session.payment_intent : null,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { done: true, already: true }; // this checkout was recorded before
    throw new Error("Couldn't record payment: " + error.message);
  }
  const code = crypto.randomUUID();
  const { data: credit } = await sb.from("client_credits").insert({ client_id: offer.client_id, sessions_total: plan.sessions, code }).select("id").single();
  if (credit) await sb.from("payments").update({ client_credit_id: credit.id }).eq("id", pay.id);
  const sub = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  await sb.from("client_offers").update({ choice, chosen_at: new Date().toISOString(), paid_at: new Date().toISOString(), payment_id: pay.id, stripe_subscription_id: sub ?? null }).eq("id", offer.id);
  const c: any = offer.clients;
  if (session.customer && !c?.stripe_customer_id) await sb.from("clients").update({ stripe_customer_id: session.customer }).eq("id", offer.client_id);
  let capNote = "";
  if (sub && plan.every) {
    try { await capSubscription(sub, plan.every.weeks, plan.every.payments); capNote = ` Stops automatically after ${plan.every.payments} payments.`; }
    catch (e) { capNote = ` IMPORTANT: couldn't set the end date (${String(e)}). Please set it in Stripe so it stops after ${plan.every.payments} payments.`; }
  }
  const { data: biz } = await sb.from("businesses").select("*").eq("slug", OFFER_BUSINESS).single();
  // The client's "payment received" email, with their private link to book their sessions.
  if (credit && c?.email) {
    try { await sendEmail(c.email, `${c.first_name ? c.first_name + ", " : ""}your sessions are ready to book ✨`, paidEmail(biz, c.first_name ?? "", plan, `${SITE}/book-sessions?c=${code}`), biz); }
    catch (e) { console.error("paid email", e); }
  }
  try {
    const to = (biz?.brand?.admin_email as string) || biz?.email;
    if (to) await sendEmail(to, `Paid: ${c?.first_name ?? ""} ${c?.last_name ?? ""}, ${plan.name}`.trim(),
      `<p style="font-family:Arial,sans-serif;font-size:15px">${esc(`${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim())} (${esc(c?.email ?? "")}) booked and paid for <strong>${esc(plan.name)}</strong>: ${esc(plan.summary)}${busy ? " (higher busy-week price)" : ""}.${esc(capNote)}<br>${plan.sessions} session${plan.sessions > 1 ? "s" : ""} added to their account.</p>`, biz);
  } catch (_) { /* the payment is recorded either way */ }
  return { done: true };
}

function paidEmail(biz: any, first: string, plan: any, url: string) {
  const btn = (biz?.brand?.button as string) ?? "#504D42";
  const n = plan.sessions;
  return emailShell(biz, `<p style="margin:0 0 10px">Hello beautiful soul,</p>
<p style="margin:0 0 10px">Thank you${first ? ", " + esc(first) : ""}! Your payment for <strong>${esc(plan.name)}</strong> has gone through (${esc(plan.summary)}). I'm so excited to begin this journey with you.</p>
<p style="margin:0 0 10px">Your package includes <strong>${n} session${n > 1 ? "s" : ""}</strong>. You can book ${n > 1 ? "them" : "it"} yourself, online on Google Meet or in person in Byron Bay, at a time that suits you.</p>
<p style="margin:22px 0"><a href="${esc(url)}" style="display:inline-block;padding:14px 26px;text-decoration:none;font-weight:bold;font-size:13px;letter-spacing:.1em;text-transform:uppercase;border-radius:16px 0;background:${btn};color:#ffffff">Book your sessions</a></p>
<p style="margin:0 0 10px;font-size:14px">Please keep this email. The button always takes you to your booking page, which shows how many sessions you have left. After each booking you'll get a confirmation email with a calendar invite.</p>`);
}
async function bookUrl(offerId: string) {
  const { data } = await sb.from("client_offers").select("payments(client_credits(code))").eq("id", offerId).maybeSingle();
  const code = (data as any)?.payments?.client_credits?.code;
  return code ? `${SITE}/book-sessions?c=${code}` : null;
}

async function handleConfirm(token: string, sessionId: string) {
  if (!UUID.test(token) || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return json({ error: "This link isn't valid." }, 404);
  if (!stripeReady()) return json({ error: "Payment isn't set up." }, 503);
  const { data: o } = await sb.from("client_offers").select("id").eq("token", token).maybeSingle();
  if (!o) return json({ error: "This link isn't valid." }, 404);
  const session = await stripe("GET", `checkout/sessions/${sessionId}`);
  if (session.client_reference_id !== o.id) return json({ error: "This payment doesn't match this page." }, 400);
  const r = await finalize(session);
  return json({ paid: r.done, book_url: r.done ? await bookUrl(o.id) : null });
}

async function handleReconcile() {
  if (!stripeReady()) return json({ skipped: true });
  const since = Math.floor(Date.now() / 1000) - 3 * 86400;
  const list = await stripe("GET", "checkout/sessions", { status: "complete", limit: 100, created: { gte: since } });
  let recorded = 0;
  for (const s of list.data ?? []) if (s.metadata?.offer_id) { const r = await finalize(s); if (r.done && !(r as any).already) recorded++; }
  return json({ checked: (list.data ?? []).length, recorded });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = new URL(req.url);
    if (req.method === "GET") {
      if (url.searchParams.get("action") === "offer") return handleGetOffer(url.searchParams.get("t") ?? "");
      if (url.searchParams.get("action") === "reconcile") return handleReconcile();
      return json({ error: "Unknown action" }, 400);
    }
    if (req.method === "POST") {
      const body = await req.json();
      if (body.action === "renewal_offer") return handleRenewalOffer(String(body.c ?? ""));
      if (body.action === "choose") return handleChoose(String(body.t ?? ""), String(body.choice ?? ""));
      if (body.action === "checkout") return handleCheckout(String(body.t ?? ""), String(body.choice ?? ""));
      if (body.action === "confirm") return handleConfirm(String(body.t ?? ""), String(body.session_id ?? ""));
      if (body.action === "attendance" || body.action === "resend_offers") {
        if (!(await isAdmin(req))) return json({ error: "Please sign in again." }, 401);
        const id = String(body.booking_id ?? "");
        if (!UUID.test(id)) return json({ error: "Booking not found" }, 404);
        if (body.action === "attendance") return handleAttendance(id, !!body.attended);
        return json(await sendOffers(id));
      }
      return json({ error: "Unknown action" }, 400);
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
