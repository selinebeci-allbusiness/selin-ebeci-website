// Book page (selinebeci.com/book): saves a name and email to public.book_waitlist so Selin can email them when the book is ready.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGINS = ["https://www.selinebeci.com", "https://selinebeci.com"];
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) || o.startsWith("http://localhost") ? o : ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Content-Type": "application/json",
  };
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "METHOD" }), { status: 405, headers: h });
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  if (body.website) return new Response(JSON.stringify({ ok: true }), { headers: h }); // spam trap
  const name = String(body.name || "").trim().slice(0, 120);
  const email = String(body.email || "").trim().toLowerCase().slice(0, 200);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return new Response(JSON.stringify({ error: "INVALID" }), { status: 400, headers: h });
  }
  const source = String(body.source || "book").slice(0, 200);
  const { data: existing } = await db.from("book_waitlist").select("id").ilike("email", email).maybeSingle();
  if (!existing) {
    const { error } = await db.from("book_waitlist").insert({ name, email, source });
    if (error) return new Response(JSON.stringify({ error: "SAVE" }), { status: 500, headers: h });
  }
  return new Response(JSON.stringify({ ok: true }), { headers: h });
});
