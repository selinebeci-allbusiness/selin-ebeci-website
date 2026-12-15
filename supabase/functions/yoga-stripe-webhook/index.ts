// Stripe webhook for Yoga with Selin (Coorabell Hall) bookings, in the Bloom Yoga Ballina Stripe account.
// Every event is re-read from Stripe with the secret key, so only genuine Stripe events are acted on.
// Events for Bloom's own payments arrive here too and are skipped (they have no metadata.site = "coorabell").
import { fulfill, stripe, syncSubscription } from "./stripe.ts";

const EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "invoice.paid",
  "customer.subscription.updated", "customer.subscription.deleted"];

// GET ?setup=1 registers this function as a webhook in the Stripe account (once).
async function setup(url: string) {
  const list = await stripe("GET", "webhook_endpoints", { limit: 100 });
  const mine = list.data.find((w: any) => w.url === url);
  if (mine) return { status: "already_registered", livemode: mine.livemode, events: mine.enabled_events };
  const ep = await stripe("POST", "webhook_endpoints", { url, enabled_events: { ...EVENTS }, description: "Yoga with Selin, Coorabell (selinebeci.com)" });
  return { status: "registered", livemode: ep.livemode, events: ep.enabled_events };
}

Deno.serve(async (req) => {
  if (req.method === "GET" && new URL(req.url).searchParams.get("setup") === "1") {
    try {
      const r = await setup(`https://${new URL(Deno.env.get("SUPABASE_URL")!).host}/functions/v1/yoga-stripe-webhook`);
      return new Response(JSON.stringify(r), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
    } catch (e) {
      return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
    }
  }
  if (req.method !== "POST") return new Response("ok");
  let id: string | undefined;
  try { id = (await req.json())?.id; } catch { /* ignore */ }
  if (!id || !/^evt_\w+$/.test(id)) return new Response("bad event", { status: 400 });
  try {
    const ev = await stripe("GET", "events/" + id);
    const o = ev.data.object;
    switch (ev.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await fulfill(o.id);
        break;
      case "invoice.paid": {
        const subId = o.subscription ?? o.parent?.subscription_details?.subscription;
        if (subId && o.billing_reason !== "subscription_create") await syncSubscription(subId, o);
        break;
      }
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await syncSubscription(o.id);
        break;
    }
    return new Response("ok");
  } catch (e) {
    console.error(id, e);
    return new Response("error", { status: 500 });
  }
});
