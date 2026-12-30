// Stripe Checkout for the offers page. Uses the Stripe REST API directly (no SDK).
// Needs the STRIPE_SECRET_KEY secret. Test mode works with an sk_test_ key.

// What each option charges. Payment plans and the weekly subscription stop after `payments` payments.
export const PLANS: Record<string, {
  name: string; amount: number; sessions: number; audios: number;
  every?: { weeks: number; payments: number }; summary: string;
}> = {
  "initial":      { name: "Initial Hypnotherapy Session", amount: 30000, sessions: 1, audios: 0, summary: "$300 AUD" },
  "subscription": { name: "Weekly Hypnotherapy Subscription", amount: 20000, sessions: 12, audios: 0, every: { weeks: 1, payments: 14 }, summary: "$200 AUD weekly, 14 payments, cancel anytime" },
  "holding-full": { name: "Holding Space Package (paid in full)", amount: 72000, sessions: 3, audios: 1, summary: "$720 AUD, paid in full" },
  "holding-plan": { name: "Holding Space Package (payment plan)", amount: 36000, sessions: 3, audios: 1, every: { weeks: 2, payments: 2 }, summary: "$360 AUD × 2, paid fortnightly" },
  "deep-full":    { name: "Deep Dive Package (paid in full)", amount: 132000, sessions: 6, audios: 2, summary: "$1,320 AUD, paid in full" },
  "deep-plan":    { name: "Deep Dive Package (payment plan)", amount: 44000, sessions: 6, audios: 2, every: { weeks: 2, payments: 3 }, summary: "$440 AUD × 3, paid fortnightly" },
  "mastery-full": { name: "Mastery Package (paid in full)", amount: 240000, sessions: 12, audios: 4, summary: "$2,400 AUD, paid in full" },
  "mastery-plan": { name: "Mastery Package (payment plan)", amount: 40000, sessions: 12, audios: 4, every: { weeks: 2, payments: 6 }, summary: "$400 AUD × 6, paid fortnightly" },
};

// Busy prices: when 3 or more Deep Dive or Mastery packages were paid in the last 7 days (both businesses together), new offers emails
// use these. Initial session $500; everything else doubled. A client is always charged the prices their email showed.
export const BUSY_PLANS: typeof PLANS = {
  "initial":      { ...PLANS["initial"], amount: 50000, summary: "$500 AUD" },
  "subscription": { ...PLANS["subscription"], amount: 40000, summary: "$400 AUD weekly, 14 payments, cancel anytime" },
  "holding-full": { ...PLANS["holding-full"], amount: 144000, summary: "$1,440 AUD, paid in full" },
  "holding-plan": { ...PLANS["holding-plan"], amount: 72000, summary: "$720 AUD × 2, paid fortnightly" },
  "deep-full":    { ...PLANS["deep-full"], amount: 264000, summary: "$2,640 AUD, paid in full" },
  "deep-plan":    { ...PLANS["deep-plan"], amount: 88000, summary: "$880 AUD × 3, paid fortnightly" },
  "mastery-full": { ...PLANS["mastery-full"], amount: 480000, summary: "$4,800 AUD, paid in full" },
  "mastery-plan": { ...PLANS["mastery-plan"], amount: 80000, summary: "$800 AUD × 6, paid fortnightly" },
};
// The price line under each option in the offers email, for busy prices (standard ones come from offer_options.price_label).
export const BUSY_LABELS: Record<string, string> = {
  "initial": "$500 AUD",
  "subscription": "14 payments of $400 AUD on a weekly subscription, cancel anytime",
  "holding-full": "$1,440 AUD", "holding-plan": "$1,440 AUD",
  "deep-full": "$2,640 AUD", "deep-plan": "$2,640 AUD",
  "mastery-full": "$4,800 AUD", "mastery-plan": "$4,800 AUD",
};
export const planFor = (slug: string, tier?: string | null) => (tier === "busy" ? BUSY_PLANS : PLANS)[slug];

const KEY = () => Deno.env.get("STRIPE_SECRET_KEY");
export const stripeReady = () => !!KEY();

// Flatten {a:{b:1}} into a[b]=1 form fields, as the Stripe API expects.
function form(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => typeof item === "object" ? form(item as any, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item)));
    else if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}
export async function stripe(method: "GET" | "POST", path: string, body?: Record<string, unknown>) {
  const url = `https://api.stripe.com/v1/${path}`;
  const r = await fetch(method === "GET" && body ? `${url}?${form(body)}` : url, {
    method,
    headers: { Authorization: `Bearer ${KEY()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: method === "POST" && body ? form(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`Stripe ${r.status}: ${data?.error?.message ?? "error"}`);
  return data;
}

export async function createCheckout(o: { offerId: string; token: string; choice: string; tier?: string; email?: string; customer?: string; site: string }) {
  const p = planFor(o.choice, o.tier);
  const meta = { offer_id: o.offerId, choice: o.choice, tier: o.tier === "busy" ? "busy" : "standard" };
  const price: Record<string, unknown> = { currency: "aud", unit_amount: p.amount, product_data: { name: p.name } };
  if (p.every) price.recurring = { interval: "week", interval_count: p.every.weeks };
  const back = `${o.site}/next-steps/?t=${o.token}`;
  return await stripe("POST", "checkout/sessions", {
    mode: p.every ? "subscription" : "payment",
    line_items: [{ price_data: price, quantity: 1 }],
    client_reference_id: o.offerId,
    metadata: meta,
    ...(o.customer ? { customer: o.customer } : { customer_email: o.email }),
    ...(p.every ? { subscription_data: { metadata: meta } } : { customer_creation: o.customer ? undefined : "always", payment_intent_data: { metadata: meta } }),
    success_url: `${back}&paid={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}&o=${o.choice}&canceled=1`,
  });
}

// For a payment plan or the subscription: end it after the agreed number of payments.
export async function capSubscription(subId: string, weeks: number, payments: number) {
  const sub = await stripe("GET", `subscriptions/${subId}`);
  if (sub.cancel_at) return sub;
  const start = Number(sub.start_date ?? sub.created);
  // Invoices fall on start, start+1 period, ...; cancel a day before the payment after the last one.
  const cancelAt = start + payments * weeks * 7 * 86400 - 86400;
  return await stripe("POST", `subscriptions/${subId}`, { cancel_at: cancelAt, proration_behavior: "none" });
}
