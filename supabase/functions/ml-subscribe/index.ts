// Adds a person to a MailerLite group from selinebeci.com (MailerLite account 2850220).
// Used by the free strategy session booking: as soon as someone enters their name, email and phone (step 1),
// they're added to the group "Strategy Session - Details Entered", before they choose a time.
// The group is created in MailerLite the first time it's needed. Needs the MAILERLITE_API_KEY secret; until then nothing is sent.

const ML = "https://connect.mailerlite.com/api";
const ORIGINS = ["https://www.selinebeci.com", "https://selinebeci.com"];
const GROUPS: Record<string, string> = { strategy_details: "Strategy Session - Details Entered" };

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

let groupIds: Record<string, string> = {};
async function groupId(key: string, name: string) {
  if (groupIds[name]) return groupIds[name];
  const found = await ml(key, "/groups?limit=100&filter[name]=" + encodeURIComponent(name));
  let g = (found.data || []).find((x: any) => x.name === name);
  if (!g) g = (await ml(key, "/groups", { method: "POST", body: JSON.stringify({ name }) })).data;
  return (groupIds[name] = g.id);
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "METHOD" }), { status: 405, headers: h });
  let b: any = {};
  try { b = await req.json(); } catch { /* empty */ }
  const group = GROUPS[String(b.list || "")];
  const email = String(b.email || "").trim().toLowerCase().slice(0, 200);
  if (!group || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return new Response(JSON.stringify({ error: "INVALID" }), { status: 400, headers: h });
  const key = Deno.env.get("MAILERLITE_API_KEY");
  if (!key) return new Response(JSON.stringify({ waiting: "MAILERLITE_API_KEY not set" }), { headers: h });
  const clip = (v: unknown) => String(v || "").trim().slice(0, 120);
  try {
    const id = await groupId(key, group);
    const fields: Record<string, string> = {};
    if (clip(b.first_name)) fields.name = clip(b.first_name);
    if (clip(b.last_name)) fields.last_name = clip(b.last_name);
    if (clip(b.phone)) fields.phone = clip(b.phone);
    // Create or update the subscriber and add them to the group (other groups they're in are kept).
    await ml(key, "/subscribers", { method: "POST", body: JSON.stringify({ email, fields, groups: [id] }) });
    return new Response(JSON.stringify({ ok: true }), { headers: h });
  } catch (e) {
    console.error("mailerlite", (e as Error).message);
    return new Response(JSON.stringify({ error: "MAILERLITE" }), { status: 502, headers: h });
  }
});
