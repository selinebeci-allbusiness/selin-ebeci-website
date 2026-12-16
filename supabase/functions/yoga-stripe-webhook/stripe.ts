// Shared Stripe helpers for Yoga with Selin (Coorabell Hall). Payments go to the Bloom Yoga Ballina Stripe account
// (secret YOGA_STRIPE_SECRET_KEY). Every Coorabell checkout carries metadata.site = "coorabell", so the Bloom and
// Coorabell webhooks each only act on their own payments.
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!, KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
export const db = createClient(URL_, KEY, { auth: { persistSession: false }, db: { schema: "yoga" } });
export const pub = createClient(URL_, KEY, { auth: { persistSession: false } });
export const SITE = "coorabell";

function form(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripe(method: "GET" | "POST", path: string, body?: Record<string, unknown>) {
  const key = Deno.env.get("YOGA_STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_NOT_CONFIGURED");
  const q = body && method === "GET" ? "?" + form(body).toString() : "";
  const r = await fetch("https://api.stripe.com/v1/" + path + q, {
    method,
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded", "Stripe-Version": "2026-03-25.dahlia" },
    body: body && method === "POST" ? form(body).toString() : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Stripe: " + (j.error?.message || r.status));
  return j;
}

// The Stripe publishable key (public): the one Bloom's website uses, read from Bloom's public settings once and kept here.
export async function publishableKey() {
  const { data } = await db.from("app_settings").select("value").eq("key", "stripe_publishable_key").maybeSingle();
  if (data?.value) return data.value as string;
  const r = await fetch("https://iypzxiwqxqbgjtlvvjbx.supabase.co/rest/v1/app_settings?select=value&key=eq.stripe_publishable_key", {
    headers: { apikey: "sb_publishable_pGkYCEEpCay3d1BRUnAqAQ_aAf-G5es" },
  });
  const v = (await r.json())?.[0]?.value;
  if (!v) throw new Error("STRIPE_NOT_CONFIGURED");
  await db.from("app_settings").upsert({ key: "stripe_publishable_key", value: v });
  return v as string;
}

const periodEnd = (sub: any) => {
  const t = sub?.items?.data?.[0]?.current_period_end ?? sub?.current_period_end;
  return t ? new Date(t * 1000).toISOString() : null;
};
export const subStatus = (s: string) =>
  ({ active: "active", trialing: "active", past_due: "past_due", unpaid: "past_due", paused: "paused" } as Record<string, string>)[s] ?? "canceled";

// Turn a paid Checkout session into a pass or membership, a payment and the class booking. Safe to run twice.
export async function fulfill(sessionId: string) {
  const cs = await stripe("GET", "checkout/sessions/" + sessionId, { expand: { 0: "subscription" } });
  const md = cs.metadata || {};
  if (md.site !== SITE || !md.student_id || !md.product_id) return { status: "not_ours" };
  if (cs.status !== "complete" || !["paid", "no_payment_required"].includes(cs.payment_status)) return { status: "unpaid" };
  const sub = typeof cs.subscription === "object" ? cs.subscription : null;
  const { data, error } = await db.rpc("stripe_fulfill_checkout", {
    p: {
      student_id: md.student_id, product_id: md.product_id, class_session_id: md.class_session_id || null,
      start_date: md.start_date || null, // holiday pass bought on its own: the first day they chose
      source: md.source === "admin" ? "admin" : "web",
      checkout_session_id: cs.id,
      payment_intent_id: typeof cs.payment_intent === "string" ? cs.payment_intent : cs.payment_intent?.id ?? null,
      invoice_id: typeof cs.invoice === "string" ? cs.invoice : cs.invoice?.id ?? null,
      customer_id: typeof cs.customer === "string" ? cs.customer : cs.customer?.id ?? null,
      subscription_id: sub?.id ?? null, current_period_end: periodEnd(sub),
      amount_cents: cs.amount_total, currency: cs.currency, phone: cs.customer_details?.phone ?? null,
    },
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function syncSubscription(subId: string, invoice?: any) {
  const sub = await stripe("GET", "subscriptions/" + subId);
  if (sub.metadata?.site !== SITE) return { status: "not_ours" };
  const { data, error } = await db.rpc("stripe_sync_subscription", {
    p: {
      subscription_id: subId, status: subStatus(sub.status), current_period_end: periodEnd(sub),
      cancel_at: sub.cancel_at ? new Date(sub.cancel_at * 1000).toISOString() : (sub.cancel_at_period_end ? periodEnd(sub) : null),
      invoice_id: invoice?.id ?? null, amount_cents: invoice?.amount_paid ?? null, currency: invoice?.currency ?? null,
      payment_intent_id: typeof invoice?.payment_intent === "string" ? invoice.payment_intent : null,
    },
  });
  if (error) throw new Error(error.message);
  return data;
}

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
