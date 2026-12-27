// Meta instant form leads for Selin Ebeci Hypnotherapy, without Zapier.
// Meta's webhook (Page field "leadgen") calls this function when someone submits an instant form. The function fetches
// the lead from Meta, saves it in public.meta_leads and adds it to MailerLite's "Free Guide - 3 Biggest Mistakes" group,
// which starts the free guide emails.
// GET  ?hub.mode=subscribe&hub.verify_token=...  Meta's one-time check of this address.
// POST                                          a lead notification, signed by Meta with the app secret.
// POST {"action":"subscribe_page"}              connects the Page to the app (run once after the token is saved).
// Secrets: META_PAGE_TOKEN (Page access token with leads_retrieval), META_APP_SECRET, MAILERLITE_API_KEY.
import { createClient } from "jsr:@supabase/supabase-js@2";

const VERIFY_TOKEN = "selin-leads-0281d02f7701"; // typed into the Meta app's Webhooks settings
const GRAPH = "https://graph.facebook.com/v21.0";
const ML = "https://connect.mailerlite.com/api";
const ML_GROUP = "Free Guide - 3 Biggest Mistakes";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function graph(path: string, token: string, init: RequestInit = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${GRAPH}/${path}${sep}access_token=${encodeURIComponent(token)}`, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || "Graph " + r.status);
  return j;
}

async function ml(key: string, path: string, init: RequestInit = {}) {
  const r = await fetch(ML + path, { ...init, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.message || "MailerLite " + r.status);
  return j;
}

async function mlGroupId(key: string) {
  const found = await ml(key, "/groups?limit=100&filter[name]=" + encodeURIComponent(ML_GROUP));
  const g = (found.data || []).find((x: any) => x.name === ML_GROUP);
  if (!g) throw new Error(`MailerLite group "${ML_GROUP}" not found`);
  return g.id;
}

// One lead: fetch it from Meta, save it, add it to MailerLite.
async function handleLead(leadId: string, formId?: string) {
  const token = Deno.env.get("META_PAGE_TOKEN");
  if (!token) throw new Error("META_PAGE_TOKEN not set");
  const { data: seen } = await db.from("meta_leads").select("id,mailerlite_status").eq("meta_lead_id", leadId).maybeSingle();
  if (seen?.mailerlite_status === "added") return; // Meta can send the same lead twice
  const lead = await graph(`${leadId}?fields=created_time,field_data,ad_id,ad_name,adset_name,campaign_name,form_id`, token);
  const f: Record<string, string> = {};
  for (const x of lead.field_data || []) f[String(x.name).toLowerCase()] = (x.values || [])[0] ?? "";
  const email = (f.email || f.work_email || "").trim().toLowerCase();
  const fullName = (f.full_name || [f.first_name, f.last_name].filter(Boolean).join(" ")).trim();
  const phone = (f.phone_number || f.phone || "").trim();
  let formName: string | null = null;
  try { formName = (await graph(`${lead.form_id || formId}?fields=name`, token)).name || null; } catch { /* not needed */ }
  const row = {
    meta_lead_id: leadId, full_name: fullName || null, email: email || null, phone: phone || null,
    form_id: lead.form_id || formId || null, form_name: formName, ad_id: lead.ad_id || null, ad_name: lead.ad_name || null,
    adset_name: lead.adset_name || null, campaign_name: lead.campaign_name || null,
    lead_created_at: lead.created_time || null, raw: lead,
  };
  await db.from("meta_leads").upsert(row, { onConflict: "meta_lead_id" });

  const key = Deno.env.get("MAILERLITE_API_KEY");
  if (!key || !email) {
    await db.from("meta_leads").update({ mailerlite_status: "skipped", mailerlite_error: !email ? "no email" : "MAILERLITE_API_KEY not set" }).eq("meta_lead_id", leadId);
    return;
  }
  try {
    const [first, ...rest] = fullName.split(/\s+/);
    const fields: Record<string, string> = {};
    if (first) fields.name = first;
    if (rest.length) fields.last_name = rest.join(" ");
    if (phone) fields.phone = phone;
    await ml(key, "/subscribers", { method: "POST", body: JSON.stringify({ email, fields, groups: [await mlGroupId(key)] }) });
    await db.from("meta_leads").update({ mailerlite_status: "added", mailerlite_error: null }).eq("meta_lead_id", leadId);
  } catch (e) {
    await db.from("meta_leads").update({ mailerlite_status: "failed", mailerlite_error: (e as Error).message }).eq("meta_lead_id", leadId);
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    if (url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === VERIFY_TOKEN) {
      return new Response(url.searchParams.get("hub.challenge") || "", { status: 200 });
    }
    return new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body = await req.text();
  let b: any = {};
  try { b = JSON.parse(body); } catch { /* empty */ }

  // Admin step: connect the Page to the app so Meta sends its leads here (needs the Page token).
  if (b.action === "subscribe_page") {
    const token = Deno.env.get("META_PAGE_TOKEN");
    if (!token) return json({ error: "META_PAGE_TOKEN not set" }, 400);
    try {
      const page = await graph("me?fields=id,name", token);
      const r = await graph(`${page.id}/subscribed_apps?subscribed_fields=leadgen`, token, { method: "POST" });
      return json({ page: page.name, subscribed: r.success === true });
    } catch (e) { return json({ error: (e as Error).message }, 400); }
  }

  // A lead notification from Meta: check Meta's signature before trusting it.
  const secret = Deno.env.get("META_APP_SECRET");
  const sig = req.headers.get("x-hub-signature-256") || "";
  if (!secret || sig !== "sha256=" + await hmacHex(secret, body)) return new Response("Bad signature", { status: 401 });

  const jobs: Promise<void>[] = [];
  for (const entry of b.entry || []) {
    for (const ch of entry.changes || []) {
      if (ch.field === "leadgen" && ch.value?.leadgen_id) {
        jobs.push(handleLead(String(ch.value.leadgen_id), ch.value.form_id ? String(ch.value.form_id) : undefined)
          .catch((e) => console.error("lead", ch.value.leadgen_id, (e as Error).message)));
      }
    }
  }
  await Promise.all(jobs);
  return json({ ok: true });
});
