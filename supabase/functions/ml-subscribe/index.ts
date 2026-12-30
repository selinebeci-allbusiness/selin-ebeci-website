// Leads from selinebeci.com and authenticselfhypnotherapy.com.au (MailerLite account 2850220, hello@selinebeci.com), kept in two places:
// - MailerLite: on the free strategy session booking, as soon as someone enters their name, email and phone (step 1),
//   they're added to the group "Strategy Session - Details Entered", before they choose a time. The group is created
//   the first time it's needed. (The free guide form adds people to MailerLite itself, so that list is only stored here.)
// - Selin's database: every lead is saved in public.meta_leads (source 'booking_page' or 'website_guide') with the ad it
//   came from (utm_content is the ad's name in Meta), for Ads, Leads in app.selinebeci.com.
// Needs the MAILERLITE_API_KEY secret for the MailerLite part.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ML = "https://connect.mailerlite.com/api";
const ORIGINS = ["https://www.selinebeci.com", "https://selinebeci.com", "https://www.authenticselfhypnotherapy.com.au", "https://authenticselfhypnotherapy.com.au"];
// list → [MailerLite group to add them to (null: the form already did), source in meta_leads, form name on the Leads page]
const LISTS: Record<string, [string | null, string, string]> = {
  strategy_details: ["Strategy Session - Details Entered", "booking_page", "Website booking form"],
  free_guide_site: [null, "website_guide", "Website free guide form"],
  // authenticselfhypnotherapy.com.au newsletter / journaling prompts guide (was Mailchimp until Dec 2026)
  authentic_guide: ["Authentic Self - Journaling Prompts Guide", "website_guide", "Authentic Self journaling guide form"],
};
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) || o.startsWith("http://localhost") ? o : ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Content-Type": "application/json",
  };
}

async function ml(key: string, path: string, init: RequestInit = {}) {
  const r = await fetch(ML + path, { ...init, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json", ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.message || "MailerLite " + r.status);
  return j;
}

const groupIds: Record<string, string> = {};
async function groupId(key: string, name: string) {
  if (groupIds[name]) return groupIds[name];
  const found = await ml(key, "/groups?limit=100&filter[name]=" + encodeURIComponent(name));
  let g = (found.data || []).find((x: any) => x.name === name);
  if (!g) g = (await ml(key, "/groups", { method: "POST", body: JSON.stringify({ name }) })).data;
  return (groupIds[name] = g.id);
}

const clip = (v: unknown, n = 120) => String(v ?? "").trim().slice(0, n);

// One row per person per source: a repeat sign-up updates their row (and keeps the first ad unless a new one is known).
async function saveLead(source: string, email: string, b: any, mlStatus: string, mlError: string | null, at?: string, formName?: string) {
  const name = [clip(b.first_name), clip(b.last_name)].filter(Boolean).join(" ") || null;
  const row: Record<string, unknown> = {
    source, email, full_name: name, phone: clip(b.phone, 40) || null, mailerlite_status: mlStatus, mailerlite_error: mlError, updated_at: new Date().toISOString(),
    form_name: formName || (source === "website_guide" ? "Website free guide form" : "Website booking form"),
  };
  if (clip(b.utm_content)) row.ad_name = clip(b.utm_content, 200);
  if (clip(b.utm_campaign)) row.campaign_name = clip(b.utm_campaign, 200);
  if (clip(b.utm_term)) row.adset_name = clip(b.utm_term, 200);
  if (clip(b.utm_source)) row.utm_source = clip(b.utm_source, 60);
  const { data: old } = await db.from("meta_leads").select("id").eq("source", source).ilike("email", email).limit(1);
  if (old && old.length) {
    if (!row.full_name) delete row.full_name;
    if (!row.phone) delete row.phone;
    const { error } = await db.from("meta_leads").update(row).eq("id", old[0].id);
    if (error) console.error("save lead", error.message);
  } else {
    row.lead_created_at = at || new Date().toISOString();
    if (at) row.created_at = at;
    const { error } = await db.from("meta_leads").insert(row);
    if (error) console.error("save lead", error.message);
  }
}

// One-off: copy people already in the MailerLite groups into the database. Protected by a token that exists only for this run.
const BACKFILL_TOKEN = "__BACKFILL_TOKEN__";
async function backfill(key: string) {
  const out: Record<string, number> = {};
  for (const [group, source] of [["Free Guide - 3 Biggest Mistakes", "website_guide"], ["Strategy Session - Details Entered", "booking_page"]]) {
    const id = await groupId(key, group);
    const subs = (await ml(key, `/groups/${id}/subscribers?limit=1000&filter[status]=active`)).data || [];
    for (const s of subs) {
      // People who came from a Meta instant form are already in the list as such.
      const { data: meta } = await db.from("meta_leads").select("id").eq("source", "meta_form").ilike("email", s.email).limit(1);
      if (source === "website_guide" && meta && meta.length) continue;
      const f = s.fields || {};
      await saveLead(source, String(s.email).toLowerCase(), { first_name: f.name, last_name: f.last_name, phone: f.phone }, "added", null, s.subscribed_at ? new Date(s.subscribed_at.replace(" ", "T") + "Z").toISOString() : undefined);
    }
    out[source] = subs.length;
  }
  return out;
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "METHOD" }), { status: 405, headers: h });
  let b: any = {};
  try { b = await req.json(); } catch { /* empty */ }
  const key = Deno.env.get("MAILERLITE_API_KEY");

  if (b.action === "backfill") {
    if (BACKFILL_TOKEN.startsWith("__") || b.token !== BACKFILL_TOKEN || !key) return new Response(JSON.stringify({ error: "FORBIDDEN" }), { status: 403, headers: h });
    try { return new Response(JSON.stringify({ ok: true, copied: await backfill(key) }), { headers: h }); }
    catch (e) { return new Response(JSON.stringify({ error: (e as Error).message }), { status: 502, headers: h }); }
  }

  // One-off: add existing clients (sent from the database, same token as backfill) to a MailerLite group.
  if (b.action === "push_contacts") {
    if (BACKFILL_TOKEN.startsWith("__") || b.token !== BACKFILL_TOKEN || !key) return new Response(JSON.stringify({ error: "FORBIDDEN" }), { status: 403, headers: h });
    const id = await groupId(key, clip(b.group, 100));
    const out = { added: 0, failed: [] as string[] };
    for (const c of (b.contacts || []).slice(0, 500)) {
      const email = String(c.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
      const fields: Record<string, string> = {};
      if (clip(c.first_name)) fields.name = clip(c.first_name);
      if (clip(c.last_name)) fields.last_name = clip(c.last_name);
      if (clip(c.phone)) fields.phone = clip(c.phone);
      try { await ml(key, "/subscribers", { method: "POST", body: JSON.stringify({ email, fields, groups: [id] }) }); out.added++; }
      catch (e) { out.failed.push(email + ": " + (e as Error).message); }
    }
    return new Response(JSON.stringify({ ok: true, ...out }), { headers: h });
  }

  const list = LISTS[String(b.list || "")];
  const email = String(b.email || "").trim().toLowerCase().slice(0, 200);
  if (!list || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return new Response(JSON.stringify({ error: "INVALID" }), { status: 400, headers: h });
  const [group, source, formName] = list;

  let status = "skipped", err: string | null = null;
  if (!group) status = "added"; // the free guide form adds them to MailerLite itself
  else if (!key) { status = "pending"; err = "MAILERLITE_API_KEY not set"; }
  else {
    try {
      const id = await groupId(key, group);
      const fields: Record<string, string> = {};
      if (clip(b.first_name)) fields.name = clip(b.first_name);
      if (clip(b.last_name)) fields.last_name = clip(b.last_name);
      if (clip(b.phone)) fields.phone = clip(b.phone);
      // Create or update the subscriber and add them to the group (other groups they're in are kept).
      await ml(key, "/subscribers", { method: "POST", body: JSON.stringify({ email, fields, groups: [id] }) });
      status = "added";
    } catch (e) {
      status = "failed"; err = (e as Error).message.slice(0, 300);
      console.error("mailerlite", err);
    }
  }
  await saveLead(source, email, b, status, err, undefined, formName);
  return new Response(JSON.stringify(status === "failed" ? { error: "MAILERLITE" } : { ok: true }), { status: status === "failed" ? 502 : 200, headers: h });
});
