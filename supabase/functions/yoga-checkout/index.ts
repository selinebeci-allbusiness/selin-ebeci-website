// Yoga with Selin (Coorabell Hall): starts a Stripe Checkout for a class booking and reports how it went.
// Same flow as Bloom Yoga Ballina's stripe-checkout, on the `yoga` schema, paid into the Bloom Stripe account.
// POST {action:"create", session_id, product, name, email, phone, return_url}       -> {client_secret, checkout_id, publishable_key}
// POST {action:"create", session_id, product, student_id} with an admin's login      -> app.selinebeci.com taking a card at the door:
//      the 7-day booking window doesn't apply and the class can be booked until it ends (capacity still does).
// POST {action:"create", product: "3-for-45"|"holiday-1-week"|"holiday-2-week", start_date?, ...} -> a pass on its own
// POST {action:"create", product: "one-class-weekly"|"unlimited-weekly", start_date, ...}  -> a weekly plan on its own
//      (/yoga/plans), starting on the day chosen: the first weekly payment is taken that day, not before.
// POST {action:"upgrade", session_id} with a student's login                       -> One Class a Week to Unlimited (see upgrade())
// POST {action:"cancel_plan"|"keep_plan", membership_id} with a student's login     -> My Account: stop or keep a weekly plan
// POST {action:"status", checkout_id}                                                -> {status, ...}
// Add app: true to a create (the Yoga with Selin app) -> Stripe's own payment page instead of the embedded one:
//      {url, checkout_id}. After paying, Stripe opens /yoga/app-return/, which sends them back into the app.
import { cors, db, fulfill, json, pub, publishableKey, SITE, stripe } from "./stripe.ts";

const RETURN_HOSTS = ["www.selinebeci.com", "selinebeci.com", "app.selinebeci.com"];
const HOME = "https://www.selinebeci.com/yoga/";
const APP_RETURN = "https://www.selinebeci.com/yoga/app-return/";
// Embedded payment form on the website, or Stripe's own page for the app.
function ui(b: any, ret: URL) {
  return b.app
    ? { success_url: APP_RETURN + "?paid={CHECKOUT_SESSION_ID}", cancel_url: APP_RETURN + "?cancelled=1" }
    : { ui_mode: "embedded_page", redirect_on_completion: "if_required", return_url: ret.toString() + "?paid={CHECKOUT_SESSION_ID}" };
}
async function answer(b: any, cs: any) {
  if (b.app) return json({ url: cs.url, checkout_id: cs.id });
  return json({ client_secret: cs.client_secret, checkout_id: cs.id, publishable_key: await publishableKey() });
}
const sydney = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })
    .format(new Date(iso));

async function userFor(req: Request) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (token.split(".").length !== 3) return null;
  const { data } = await db.auth.getUser(token);
  return data?.user ?? null;
}
async function isAdmin(userId: string | undefined) {
  if (!userId) return false;
  const { data } = await pub.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle();
  return !!data;
}

async function studentFor(user: any, name: string, email: string, phone: string) {
  if (user) {
    const { data: s } = await db.from("students").select("*").eq("user_id", user.id).maybeSingle();
    if (s) {
      // A mobile number typed in the booking window is saved when the account has none yet (e.g. made with Google).
      if (!s.phone && phone.trim()) {
        await db.from("students").update({ phone: phone.trim() }).eq("id", s.id);
        s.phone = phone.trim();
        if (s.stripe_customer_id) await stripe("POST", "customers/" + s.stripe_customer_id, { phone: s.phone }).catch(() => {});
      }
      return s;
    }
  }
  const em = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) throw new Error("BAD_EMAIL");
  const { data: found } = await db.from("students").select("*").ilike("email", em).order("created_at").limit(1);
  if (found?.length) return found[0];
  const nm = name.trim();
  if (!nm) throw new Error("BAD_NAME");
  const [first, ...rest] = nm.split(/\s+/);
  const { data: created, error } = await db.from("students")
    .insert({ first_name: first, last_name: rest.join(" ") || null, email: em, phone: phone.trim() || null, source: "web" })
    .select("*").single();
  if (error) throw new Error(error.message);
  return created;
}

// Passes bought on their own, without a class (booked with later):
//  - 3 Classes for $45 (from the email after a First Class Free): once per student, no time limit (the "one week" is wording only).
//  - Holiday Passes (holiday-1-week, holiday-2-week): unlimited classes for 7 or 14 days from a day the buyer picks
//    (today up to 6 months ahead, Ballina time).
const PASS_ONLY = ["3-for-45", "holiday-1-week", "holiday-2-week"];
const PLANS = ["one-class-weekly", "unlimited-weekly"];
async function createOffer(req: Request, b: any) {
  const slug = String(b.product || "");
  if (PLANS.includes(slug)) return await createPlan(req, b, slug);
  if (!PASS_ONLY.includes(slug)) return json({ error: "BAD_PRODUCT" }, 400);
  const { data: prod } = await db.from("products").select("*").eq("slug", slug).eq("is_active", true).maybeSingle();
  if (!prod || prod.price_cents <= 0) return json({ error: "BAD_PRODUCT" }, 400);
  let start = "";
  if (prod.valid_days) {
    const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(d);
    const today = day(new Date()), max = day(new Date(Date.now() + 183 * 864e5));
    start = /^\d{4}-\d{2}-\d{2}$/.test(b.start_date || "") ? b.start_date : today;
    if (start < today || start > max) return json({ error: "BAD_START_DATE" }, 400);
  }
  const user = await userFor(req);
  const student = await studentFor(user, b.name || "", b.email || "", b.phone || "");
  if (slug === "3-for-45") {
    const { data: open } = await db.rpc("three_for_45_offer_open", { p_student_id: student.id });
    if (!open) return json({ error: "OFFER_CLOSED" }, 400);
  }
  let customer = student.stripe_customer_id;
  if (!customer) {
    const c = await stripe("POST", "customers", {
      email: student.email, name: [student.first_name, student.last_name].filter(Boolean).join(" "),
      phone: student.phone || undefined, metadata: { yoga_student_id: student.id, site: SITE },
    });
    customer = c.id;
    await db.from("students").update({ stripe_customer_id: customer }).eq("id", student.id).is("stripe_customer_id", null);
  }
  let ret: URL;
  try { ret = new URL(b.return_url); } catch { ret = new URL(HOME); }
  if (!RETURN_HOSTS.includes(ret.hostname) && ret.hostname !== "localhost") ret = new URL(HOME);
  ret.hash = ""; ret.search = "";
  const metadata: Record<string, string> = { site: SITE, student_id: student.id, product_id: prod.id };
  if (start) metadata.start_date = start;
  const startText = start && new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" })
    .format(new Date(start + "T12:00:00Z"));
  const cs = await stripe("POST", "checkout/sessions", {
    mode: "payment", customer, client_reference_id: student.id,
    line_items: { 0: { quantity: 1, price_data: { currency: "aud", unit_amount: prod.price_cents,
      product_data: { name: prod.name, description: prod.valid_days
        ? `Unlimited classes at Coorabell Hall for ${prod.valid_days} days from ${startText}`
        : "3 classes with Selin at Coorabell Hall. Never expires." } } } },
    metadata, payment_intent_data: { metadata, description: `${prod.name} \u2013 Yoga with Selin, Coorabell Hall` },
    payment_method_types: { 0: "card" }, // card fields show straight away (Apple Pay / Google Pay still offered)
    ...ui(b, ret),
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60, locale: "en",
  });
  return await answer(b, cs);
}

// A weekly plan bought on its own (/yoga/plans): it starts on a day they choose (today up to 3 months ahead, and not
// before classes begin on 19 January 2027). Nothing is charged before then: the first weekly payment is taken on the
// first day (a Stripe trial up to that day, or a billing anchor when it is less than 48 hours away), then every week.
async function createPlan(req: Request, b: any, slug: string) {
  const { data: prod } = await db.from("products").select("*").eq("slug", slug).eq("is_active", true).maybeSingle();
  if (!prod || prod.price_cents <= 0 || !prod.billing_interval) return json({ error: "BAD_PRODUCT" }, 400);
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(d);
  const today = day(new Date()), first = today < "2027-01-19" ? "2027-01-19" : today, max = day(new Date(Date.now() + 92 * 864e5));
  const start = /^\d{4}-\d{2}-\d{2}$/.test(b.start_date || "") ? b.start_date : first;
  if (start < first || start > (max < first ? first : max)) return json({ error: "BAD_START_DATE" }, 400);
  const user = await userFor(req);
  const student = await studentFor(user, b.name || "", b.email || "", b.phone || "");
  // One weekly plan at a time (One Class a Week can switch to Unlimited from the booking window).
  const { data: plans } = await db.from("products").select("id").in("slug", PLANS);
  const { data: on } = await db.from("memberships").select("id").eq("student_id", student.id).in("product_id", (plans || []).map((x: any) => x.id))
    .in("status", ["active", "past_due", "paused"]).is("cancel_at", null).limit(1);
  if (on?.length) return json({ error: "ALREADY_SUBSCRIBED" }, 400);
  let customer = student.stripe_customer_id;
  if (!customer) {
    const c = await stripe("POST", "customers", {
      email: student.email, name: [student.first_name, student.last_name].filter(Boolean).join(" "),
      phone: student.phone || undefined, metadata: { yoga_student_id: student.id, site: SITE },
    });
    customer = c.id;
    await db.from("students").update({ stripe_customer_id: customer }).eq("id", student.id).is("stripe_customer_id", null);
  }
  let ret: URL;
  try { ret = new URL(b.return_url); } catch { ret = new URL(HOME); }
  if (!RETURN_HOSTS.includes(ret.hostname) && ret.hostname !== "localhost") ret = new URL(HOME);
  ret.hash = ""; ret.search = "";
  const metadata: Record<string, string> = { site: SITE, student_id: student.id, product_id: prod.id, start_date: start };
  const startText = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" })
    .format(new Date(start + "T12:00:00Z"));
  // The first day at 6am Ballina time (the first class of any day is later than that).
  const [y, m, d] = start.split("-").map(Number);
  let at = Date.UTC(y, m - 1, d, 6) - 11 * 3600e3;
  const off = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "Australia/Sydney", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t; };
  at = Date.UTC(y, m - 1, d, 6) - off(at);
  const subData: Record<string, unknown> = { metadata, description: `${prod.name} \u2013 Yoga with Selin, Coorabell Hall` };
  const later = start > today && at > Date.now() + 3600e3;
  if (later && at >= Date.now() + 48 * 3600e3 + 600e3) subData.trial_end = Math.floor(at / 1000);
  else if (later) { subData.billing_cycle_anchor = Math.floor(at / 1000); subData.proration_behavior = "none"; }
  const what = prod.credits == null ? "Unlimited classes at Coorabell Hall" : "One class each week at Coorabell Hall";
  const cs = await stripe("POST", "checkout/sessions", {
    mode: "subscription", customer, client_reference_id: student.id,
    line_items: { 0: { quantity: 1, price_data: { currency: (prod.currency || "AUD").toLowerCase(), unit_amount: prod.price_cents,
      recurring: { interval: prod.billing_interval },
      product_data: { name: `${prod.name} \u00b7 Yoga with Selin, Coorabell Hall`,
        description: later ? `${what}, starting ${startText}. Your first weekly payment is on ${startText}. Cancel any time.`
          : `${what}, starting today. Billed weekly, cancel any time.` } } } },
    metadata, subscription_data: subData,
    payment_method_types: { 0: "card" },
    ...ui(b, ret),
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60, locale: "en",
  });
  return await answer(b, cs);
}

async function create(req: Request, b: any) {
  if (!b.session_id) return await createOffer(req, b);
  const user = await userFor(req);
  const admin = await isAdmin(user?.id);
  const { data: cls } = await db.from("class_sessions")
    .select("id,kind,title,status,starts_at,ends_at,capacity,class_styles(name)").eq("id", b.session_id).maybeSingle();
  const closesAt = cls ? (admin ? new Date(cls.ends_at).getTime() : new Date(cls.starts_at).getTime() + 5 * 60000) : 0;
  if (!cls || cls.status !== "scheduled" || closesAt <= Date.now()) return json({ error: "CLASS_UNAVAILABLE" }, 400);
  // Classes open for booking one month ahead (same day next month, Byron calendar days).
  const sydDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(d);
  const [yy, mm, dd] = sydDay(new Date()).split("-").map(Number);
  const lastDay = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  // Launch: the first month of classes (19 January to 21 February 2027) can be booked straight away.
  const until = [new Date(Date.UTC(yy, mm, Math.min(dd, lastDay), 12)).toISOString().slice(0, 10), "2027-02-21"].sort()[1];
  if (!admin && sydDay(new Date(cls.starts_at)) > until) return json({ error: "TOO_FAR_AHEAD" }, 400);

  const { count } = await db.from("class_bookings").select("id", { count: "exact", head: true })
    .eq("session_id", cls.id).in("status", ["booked", "attended"]);
  if ((count ?? 0) >= cls.capacity) return json({ error: "CLASS_FULL" }, 400);

  let student: any = null;
  if (admin && b.student_id) {
    const { data: s } = await db.from("students").select("*").eq("id", b.student_id).maybeSingle();
    student = s;
    if (!student) return json({ error: "NO_STUDENT" }, 400);
  }
  student ??= await studentFor(admin ? null : user, b.name || "", b.email || "", b.phone || "");
  const { data: dup } = await db.from("class_bookings").select("id").eq("session_id", cls.id).eq("student_id", student.id)
    .in("status", ["booked", "attended"]).limit(1);
  if (dup?.length) return json({ error: "ALREADY_BOOKED" }, 400);

  const { data: prod } = await db.from("products").select("*").eq("slug", String(b.product || "")).eq("is_active", true).maybeSingle();
  if (!prod || !(prod.applies_to || []).includes(cls.kind) || prod.price_cents <= 0) return json({ error: "BAD_PRODUCT" }, 400);
  if (prod.billing_interval) {
    const { data: on } = await db.from("memberships").select("id").eq("student_id", student.id).eq("product_id", prod.id)
      .in("status", ["active", "past_due", "paused"]).is("cancel_at", null).limit(1);
    if (on?.length) return json({ error: "ALREADY_SUBSCRIBED" }, 400);
  }
  if (prod.one_per_student) {
    const { data: had } = await db.from("student_passes").select("id").eq("student_id", student.id).eq("product_id", prod.id).limit(1);
    if (had?.length) return json({ error: "ONE_PER_STUDENT" }, 400);
  }

  let ret: URL;
  try { ret = new URL(b.return_url); } catch { ret = new URL(HOME); }
  if (!RETURN_HOSTS.includes(ret.hostname) && ret.hostname !== "localhost") ret = new URL(HOME);
  ret.hash = ""; ret.search = "";

  let customer = student.stripe_customer_id;
  if (!customer) {
    const c = await stripe("POST", "customers", {
      email: student.email, name: [student.first_name, student.last_name].filter(Boolean).join(" "),
      phone: student.phone || undefined, metadata: { yoga_student_id: student.id, site: SITE },
    });
    customer = c.id;
    await db.from("students").update({ stripe_customer_id: customer }).eq("id", student.id).is("stripe_customer_id", null);
  }

  const className = cls.title || (cls as any).class_styles?.name || "Yoga with Selin";
  const when = sydney(cls.starts_at);
  const recurring = prod.billing_interval ? { interval: prod.billing_interval } : undefined;
  const metadata: Record<string, string> = { site: SITE, student_id: student.id, product_id: prod.id, class_session_id: cls.id };
  if (admin) metadata.source = "admin";
  const params: Record<string, unknown> = {
    mode: recurring ? "subscription" : "payment",
    customer,
    client_reference_id: student.id,
    line_items: { 0: { quantity: 1, price_data: {
      currency: (prod.currency || "AUD").toLowerCase(), unit_amount: prod.price_cents, recurring,
      product_data: { name: `${prod.name} · Yoga with Selin, Coorabell Hall`,
        description: (recurring ? "Billed weekly, cancel any time. " : "") + `Booking: ${className}, ${when}` },
    } } },
    metadata,
    payment_method_types: { 0: "card" }, // card fields show straight away (Apple Pay / Google Pay still offered)
    ...ui(b, ret),
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
    locale: "en",
  };
  if (recurring) params.subscription_data = { metadata, description: `${prod.name} – Yoga with Selin, Coorabell Hall` };
  else params.payment_intent_data = { metadata, description: `${prod.name} – ${className}, ${when}` };
  const cs = await stripe("POST", "checkout/sessions", params);
  return await answer(b, cs);
}

// One Class a Week used up for the week -> switch to Unlimited from the booking window: charge the price difference now
// to the card on their subscription, move the subscription to the Unlimited price from the next renewal (no proration),
// switch the plan in the database and book the class. POST {action:"upgrade", session_id} with the student's login.
async function upgrade(req: Request, b: any) {
  const user = await userFor(req);
  if (!user) return json({ error: "NOT_LOGGED_IN" }, 401);
  const { data: student } = await db.from("students").select("*").eq("user_id", user.id).maybeSingle();
  if (!student) return json({ error: "NOT_LOGGED_IN" }, 401);
  const { data: prods } = await db.from("products").select("*").in("slug", ["one-class-weekly", "unlimited-weekly"]);
  const from = prods?.find((p: any) => p.slug === "one-class-weekly"), to = prods?.find((p: any) => p.slug === "unlimited-weekly");
  if (!from || !to) return json({ error: "BAD_PRODUCT" }, 400);
  const { data: mem } = await db.from("memberships").select("*").eq("student_id", student.id).eq("product_id", from.id)
    .eq("status", "active").is("cancel_at", null).not("stripe_subscription_id", "is", null).order("started_at").limit(1).maybeSingle();
  if (!mem) return json({ error: "NO_WEEKLY_PLAN" }, 400);
  const { data: cls } = await db.from("class_sessions").select("id,kind,status,starts_at,capacity").eq("id", b.session_id).maybeSingle();
  if (!cls || cls.status !== "scheduled" || new Date(cls.starts_at).getTime() + 5 * 60000 <= Date.now()) return json({ error: "CLASS_UNAVAILABLE" }, 400);
  const { count } = await db.from("class_bookings").select("id", { count: "exact", head: true }).eq("session_id", cls.id).in("status", ["booked", "attended"]);
  if ((count ?? 0) >= cls.capacity) return json({ error: "CLASS_FULL" }, 400);
  const { data: dup } = await db.from("class_bookings").select("id").eq("session_id", cls.id).eq("student_id", student.id).in("status", ["booked", "attended"]).limit(1);
  if (dup?.length) return json({ error: "ALREADY_BOOKED" }, 400);

  const diff = to.price_cents - from.price_cents;
  const sub = await stripe("GET", "subscriptions/" + mem.stripe_subscription_id);
  const item = sub.items?.data?.[0];
  if (!item || !["active", "trialing"].includes(sub.status)) return json({ error: "NO_WEEKLY_PLAN" }, 400);
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  const pm = (typeof sub.default_payment_method === "string" ? sub.default_payment_method : sub.default_payment_method?.id) || undefined;
  const metadata = { site: SITE, student_id: student.id, product_id: to.id, membership_id: mem.id, kind: "plan_upgrade" };

  // 1. Charge the difference for this week.
  let invoiceId = "";
  if (diff > 0) {
    const inv = await stripe("POST", "invoices", { customer, collection_method: "charge_automatically", auto_advance: "false",
      pending_invoice_items_behavior: "exclude", default_payment_method: pm, metadata,
      description: `Switch from ${from.name} to ${to.name} – Yoga with Selin, Coorabell Hall` });
    invoiceId = inv.id;
    await stripe("POST", "invoiceitems", { customer, invoice: inv.id, amount: diff, currency: (to.currency || "AUD").toLowerCase(),
      description: `${to.name} for the rest of this week (difference from ${from.name})`, metadata });
    await stripe("POST", "invoices/" + inv.id + "/finalize", {});
    try {
      const paid = await stripe("POST", "invoices/" + inv.id + "/pay", pm ? { payment_method: pm } : {});
      if (paid.status !== "paid") throw new Error("unpaid");
    } catch (e) {
      try { await stripe("POST", "invoices/" + inv.id + "/void", {}); } catch { /* already gone */ }
      console.error("upgrade charge failed", (e as Error).message);
      return json({ error: "UPGRADE_PAYMENT_FAILED" }, 402);
    }
  }
  // 2. From the next renewal: the Unlimited price.
  const { data: setting } = await db.from("app_settings").select("value").eq("key", "stripe_product_unlimited-weekly").maybeSingle();
  let stripeProduct = setting?.value as string | undefined;
  if (!stripeProduct) {
    stripeProduct = (await stripe("POST", "products", { name: `${to.name} · Yoga with Selin, Coorabell Hall`, metadata: { site: SITE } })).id;
    await db.from("app_settings").upsert({ key: "stripe_product_unlimited-weekly", value: stripeProduct });
  }
  await stripe("POST", "subscriptions/" + sub.id, {
    items: { 0: { id: item.id, price_data: { currency: (to.currency || "AUD").toLowerCase(), product: stripeProduct, unit_amount: to.price_cents,
      recurring: { interval: to.billing_interval || "week" } } } },
    proration_behavior: "none", metadata: { ...(sub.metadata || {}), product_id: to.id },
    description: `${to.name} – Yoga with Selin, Coorabell Hall`,
  });
  // 3. The plan, the payment and the class in the database.
  const { data, error } = await db.rpc("upgrade_membership_and_book", { p_membership_id: mem.id, p_new_product_id: to.id,
    p_session_id: cls.id, p_amount_cents: diff, p_invoice_id: invoiceId || null });
  if (error) { console.error("upgrade db", error.message); return json({ error: "SERVER_ERROR" }, 500); }
  return json({ status: data.booked ? "booked" : "not_booked", reason: data.reason, charged_cents: diff, new_price_cents: to.price_cents, product: to.name });
}

// My Account: cancel a weekly plan (no more charges; it keeps working until the end of the week already paid for),
// or keep it after all. POST {action:"cancel_plan"|"keep_plan", membership_id} with the student's login.
async function planCancel(req: Request, b: any, cancel: boolean) {
  const user = await userFor(req);
  if (!user) return json({ error: "NOT_LOGGED_IN" }, 401);
  const { data: student } = await db.from("students").select("id").eq("user_id", user.id).maybeSingle();
  const { data: mem } = student ? await db.from("memberships").select("*").eq("id", b.membership_id).eq("student_id", student.id).maybeSingle() : { data: null };
  if (!mem || mem.status === "canceled") return json({ error: "NO_PLAN" }, 400);
  let endsAt: string | null = null;
  if (mem.stripe_subscription_id) {
    const sub = await stripe("POST", "subscriptions/" + mem.stripe_subscription_id, { cancel_at_period_end: cancel ? "true" : "false" });
    const pe = sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end;
    endsAt = cancel ? (sub.cancel_at ? new Date(sub.cancel_at * 1000).toISOString() : pe ? new Date(pe * 1000).toISOString() : mem.current_period_end) : null;
  } else endsAt = cancel ? (mem.current_period_end || new Date().toISOString()) : null;
  const { data, error } = await db.rpc("set_plan_cancel", { p_membership_id: mem.id, p_cancel_at: endsAt });
  if (error) { console.error("plan cancel", error.message); return json({ error: "SERVER_ERROR" }, 500); }
  return json({ status: cancel ? "cancelled" : "kept", ends_at: endsAt, canceled_classes: data?.canceled_classes ?? 0 });
}

// POST {action:"phone", checkout_id, phone}: the mobile typed in the box above the payment form (required there before paying).
async function setPhone(b: any) {
  const phone = String(b.phone || "").trim(), d = phone.replace(/\D/g, "");
  if (!/^cs_\w+$/.test(b.checkout_id || "") || d.length < 8 || d.length > 15) return json({ error: "BAD_INPUT" }, 400);
  const cs = await stripe("GET", "checkout/sessions/" + b.checkout_id);
  const id = cs.metadata?.student_id || cs.client_reference_id;
  if (cs.status !== "open" || !id) return json({ error: "BAD_ID" }, 400);
  await db.from("students").update({ phone }).eq("id", id);
  if (cs.customer) await stripe("POST", "customers/" + cs.customer, { phone }).catch(() => {});
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    if (b.action === "status") {
      if (!/^cs_\w+$/.test(b.checkout_id || "")) return json({ error: "BAD_ID" }, 400);
      const r: any = await fulfill(b.checkout_id);
      if (r?.status === "no_class" || (r?.already && r?.status === "not_booked")) {
        const cs = await stripe("GET", "checkout/sessions/" + b.checkout_id);
        if (!cs.metadata?.class_session_id) {
          const { data: py } = await db.from("payments").select("products(name,kind),student_passes!payments_student_pass_id_fkey(starts_at,expires_at),memberships(started_at)")
            .eq("stripe_checkout_session_id", b.checkout_id).maybeSingle();
          return json({ status: "paid", product: (py as any)?.products?.name, kind: (py as any)?.products?.kind,
            starts_at: (py as any)?.student_passes?.starts_at ?? (py as any)?.memberships?.started_at ?? null,
            expires_at: (py as any)?.student_passes?.expires_at ?? null });
        }
      }
      if (r?.status === "booked" || r?.status === "not_booked") {
        const cs = await stripe("GET", "checkout/sessions/" + b.checkout_id);
        const { data: cls } = await db.from("class_sessions").select("id,title,starts_at,class_styles(name)")
          .eq("id", cs.metadata?.class_session_id).maybeSingle();
        const { data: prod } = await db.from("products").select("name,kind").eq("id", cs.metadata?.product_id).maybeSingle();
        return json({ status: r.status, reason: r.reason, refunded: !!r.refunded, product: prod?.name, kind: prod?.kind,
          class: cls && { id: cls.id, name: cls.title || (cls as any).class_styles?.name, starts_at: cls.starts_at } });
      }
      return json({ status: r?.status || "unknown" });
    }
    if (b.action === "phone") return await setPhone(b);
    if (b.action === "create") return await create(req, b);
    if (b.action === "upgrade") return await upgrade(req, b);
    if (b.action === "cancel_plan" || b.action === "keep_plan") return await planCancel(req, b, b.action === "cancel_plan");
    return json({ error: "BAD_ACTION" }, 400);
  } catch (e) {
    const msg = (e as Error).message;
    console.error(msg);
    if (["BAD_EMAIL", "BAD_NAME"].includes(msg)) return json({ error: msg }, 400);
    if (msg === "STRIPE_NOT_CONFIGURED") return json({ error: msg }, 503);
    return json({ error: "SERVER_ERROR" }, 500);
  }
});
