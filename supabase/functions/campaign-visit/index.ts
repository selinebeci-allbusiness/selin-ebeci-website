// Saves which ad or link (UTM) a visit, a free guide sign-up or a strategy session booking came from, for the Ads tab in
// app.selinebeci.com. Called by src/assets/source.js. No names, emails or IP addresses are saved here.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGINS = ["https://www.selinebeci.com", "https://selinebeci.com"];
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// "FG1 Break Through..." and "fg1-break-through..." count as the same ad.
const slug = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");

Deno.serve(async (req) => {
  const o = req.headers.get("origin") ?? "";
  const h = { "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0], "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type" };
  const end = (status: number) => new Response(null, { status, headers: h });
  if (req.method === "OPTIONS") return end(204);
  if (req.method !== "POST" || !ORIGINS.includes(o)) return end(403);
  if (/bot|crawl|spider|facebookexternalhit|meta-external|headless/i.test(req.headers.get("user-agent") ?? "")) return end(204);
  const text = await req.text();
  if (text.length > 4000) return end(413);
  let b: any;
  try { b = JSON.parse(text); } catch { return end(400); }
  if (!b || !UUID.test(String(b.visit ?? "")) || !["visit", "guide", "booking"].includes(b.kind)) return end(400);
  const row: Record<string, unknown> = {
    visit_id: b.visit, kind: b.kind, code: slug(b.content), source: slug(b.source), medium: slug(b.medium),
    campaign: slug(b.campaign), term: slug(b.term), path: String(b.path ?? "").split(/[?#]/)[0].slice(0, 120),
  };
  if (!row.code && !row.source && !row.campaign) return end(400);
  if (b.kind === "booking") {
    // A booking only counts if its private link matches a booking made in the last hour.
    const token = String(b.token ?? "").slice(0, 200);
    if (!token) return end(400);
    const { data } = await db.from("bookings").select("id").eq("manage_token", token).gte("created_at", new Date(Date.now() - 3600e3).toISOString()).maybeSingle();
    if (!data) return end(400);
    row.booking_id = data.id;
  }
  const { error } = await db.from("ad_visits").insert(row);
  if (error && error.code !== "23505") { console.error(error.message); return end(500); } // 23505: already counted
  return end(204);
});
