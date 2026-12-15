import { createClient } from "jsr:@supabase/supabase-js@2";

const site = "https://www.selinebeci.com";
const yogaPage = site + "/yoga/";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const stripeSecret = Deno.env.get("STRIPE_SECRET_KEY");
const stripePublic = Deno.env.get("STRIPE_PUBLISHABLE_KEY") || Deno.env.get("STRIPE_PUBLIC_KEY");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const checkoutId = /^cs_(test_|live_)?[a-z0-9_]{10,}$/i;
const subscriptionId = /^sub_[a-z0-9]+$/i;

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": site, "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  } });
}

async function rpc(name: string, args?: Record<string, unknown>) {
  const { data, error } = await db.rpc("coorabell_" + name, args);
  if (error) throw new Error("Booking database: " + error.code);
  return data;
}

async function stripe(path: string, body?: URLSearchParams, idempotency?: string) {
  if (!stripeSecret) throw new Error("Stripe is not configured");
  const reply = await fetch("https://api.stripe.com/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + stripeSecret,
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
    },
    body,
  });
  if (!reply.ok) throw new Error("Stripe returned " + reply.status);
  return await reply.json();
}

function membershipEnd(sub: any) {
  const end = sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end;
  return Number.isFinite(end) ? new Date(end * 1000).toISOString() : null;
}

async function confirmCheckout(student: string, sid: string) {
  if (!checkoutId.test(sid)) return "invalid_checkout";
  const order = await stripe("checkout/sessions/" + sid);
  const meta = order.metadata ?? {};
  if (meta.coorabell_student !== student || !uuid.test(meta.coorabell_hold ?? "")) return "invalid_checkout";
  if (order.status !== "complete" || order.payment_status !== "paid") return order.status === "open" ? "awaiting_payment" : "not_paid";
  if (order.currency !== "aud" || !Number.isSafeInteger(order.amount_total) ||
    order.amount_total !== Number(meta.coorabell_amount)) return "invalid_checkout";
  const subId = typeof order.subscription === "string" ? order.subscription : null;
  const sub = subId && subscriptionId.test(subId) ? await stripe("subscriptions/" + subId) : null;
  if (subId && (!sub || !membershipEnd(sub))) return "awaiting_payment";
  return await rpc("paid", {
    p_student: student, p_hold: meta.coorabell_hold, p_stripe: sid, p_amount: order.amount_total,
    p_intent: order.payment_intent ?? null, p_sub: subId, p_period_end: membershipEnd(sub),
  });
}

async function refreshAccount(student: string, reconcile = false) {
  let account = await rpc("account", { p_student: student });
  const stripeJobs: Promise<unknown>[] = [];
  if (stripeSecret) {
    for (const member of account.memberships) {
      if (!subscriptionId.test(member.subscription ?? "")) continue;
      stripeJobs.push((async () => {
        const sub = await stripe("subscriptions/" + member.subscription);
        await rpc("sync_membership", {
          p_student: student, p_stripe: member.subscription, p_status: sub.status, p_end: membershipEnd(sub),
        });
      })());
    }
    if (reconcile) {
      for (const pending of account.checkout.slice(0, 5)) stripeJobs.push(confirmCheckout(student, pending));
    }
  }
  if (stripeJobs.length) {
    const results = await Promise.allSettled(stripeJobs);
    if (results.some(r => r.status === "rejected")) console.error("Some Coorabell payment records could not refresh");
    account = await rpc("account", { p_student: student });
  }
  return account;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== site) return response({ error: "origin" }, 403);
  if (request.method === "OPTIONS") return response(null);
  try {
    if (request.method === "GET") return response(await rpc("schedule"));
    if (request.method !== "POST") return response({ error: "method" }, 405);
    const auth = request.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return response({ error: "sign_in" }, 401);
    const { data: user } = await db.auth.getUser(auth.slice(7));
    if (!user.user?.id || !user.user.email || !user.user.email_confirmed_at) return response({ error: "sign_in" }, 401);
    const input = await request.json();
    const student = await rpc("student", {
      p_user: user.user.id, p_email: user.user.email,
      p_name: String(user.user.user_metadata?.full_name ?? ""),
    });
    switch (input.action) {
      case "account": {
        const account = await refreshAccount(student, true);
        delete account.checkout;
        for (const membership of account.memberships) delete membership.subscription;
        return response(account);
      }
      case "book":
      case "waitlist": {
        if (!uuid.test(input.session ?? "")) return response({ error: "invalid_class" }, 400);
        if (input.action === "book") await refreshAccount(student);
        return response({ status: await rpc(input.action, { p_student: student, p_session: input.session }) });
      }
      case "cancel": {
        if (!uuid.test(input.booking ?? "")) return response({ error: "invalid_booking" }, 400);
        return response({ status: await rpc("cancel", { p_student: student, p_booking: input.booking, p_accept_late: input.acceptLate === true }) });
      }
      case "manage_membership": {
        const account = await rpc("account", { p_student: student });
        const member = account.memberships.find((row: any) => subscriptionId.test(row.subscription ?? ""));
        if (!member) return response({ error: "no_membership" }, 404);
        const subscription = await stripe("subscriptions/" + member.subscription);
        if (typeof subscription.customer !== "string" || !/^cus_[a-z0-9]+$/i.test(subscription.customer)) {
          return response({ error: "no_membership" }, 404);
        }
        const portal = await stripe("billing_portal/sessions", new URLSearchParams({
          customer: subscription.customer, return_url: yogaPage + "#student-login",
        }));
        return response({ url: portal.url });
      }
      case "checkout": {
        if (!uuid.test(input.session ?? "") || !/^(drop-in|one-class-weekly|unlimited-weekly)$/.test(input.plan ?? "")) {
          return response({ error: "invalid_class_or_plan" }, 400);
        }
        if (!stripeSecret) return response({ error: "payments_unavailable" }, 503);
        await refreshAccount(student, true);
        const h = await rpc("reserve", { p_student: student, p_session: input.session, p_plan: input.plan });
        if (h.error) return response(h, 409);
        const embedded = Boolean(stripePublic && stripePublic.startsWith(stripeSecret.startsWith("sk_test_") ? "pk_test_" : "pk_live_"));
        const returnUrl = yogaPage + "?yoga_checkout={CHECKOUT_SESSION_ID}#classes";
        const fields = new URLSearchParams({
          mode: h.interval ? "subscription" : "payment",
          customer_email: user.user.email,
          expires_at: String(h.expires),
          "line_items[0][quantity]": "1",
          "line_items[0][price_data][currency]": "aud",
          "line_items[0][price_data][unit_amount]": String(h.amount),
          "line_items[0][price_data][product_data][name]": h.name + " · Coorabell",
          "metadata[coorabell_hold]": h.id,
          "metadata[coorabell_student]": student,
          "metadata[coorabell_amount]": String(h.amount),
          ...(embedded ? { ui_mode: "embedded", return_url: returnUrl } : {
            success_url: returnUrl, cancel_url: yogaPage + "?yoga_abandoned=1#classes",
          }),
        });
        if (h.interval) fields.set("line_items[0][price_data][recurring][interval]", h.interval);
        let order: any;
        try {
          order = await stripe("checkout/sessions", fields, "coorabell-" + h.id);
          await rpc("checkout_link", { p_student: student, p_hold: h.id, p_stripe: order.id });
        } catch (e) {
          if (order?.id) {
            try { await stripe("checkout/sessions/" + order.id + "/expire", new URLSearchParams()); }
            catch (_) { console.error("Could not expire an unlinked Coorabell checkout"); throw e; }
          }
          await rpc("checkout_release", { p_student: student, p_hold: h.id });
          throw e;
        }
        return response(embedded ? { clientSecret: order.client_secret, session: order.id, publishableKey: stripePublic } : { url: order.url });
      }
      case "confirm":
        return response({ status: await confirmCheckout(student, String(input.session ?? "")) });
      default:
        return response({ error: "unknown_action" }, 400);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Coorabell scheduling failed");
    return response({ error: "try_again" }, 500);
  }
});
