// Adds Yoga with Selin students to the Yoga with Selin MailerLite account (group "Yoga with Selin Students"),
// so they get the weekly theme emails. Runs every 15 minutes (pg_cron) and is safe to call any time.
//
// Students go to theme-emails ?add=1 in the bloom-yoga-ballina project, which holds the MailerLite keys. It uses the
// same shared secret as yoga-theme-relay (yoga.private_settings theme_relay_secret). It never resubscribes anyone
// who unsubscribed. Until MAILERLITE_YOGA_API_KEY is added there, nothing is marked done, so everyone is added
// as soon as the key is in.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false }, db: { schema: "yoga" },
});
const ADD = "https://iypzxiwqxqbgjtlvvjbx.supabase.co/functions/v1/theme-emails?add=1";
const OWN = new Set(["hello@selinebeci.com", "yoga@selinebeci.com", "selin@bloomyogaballina.com.au", "selin@selinebeci.com",
  "selin.ebeci@gmail.com", "selene.hare@gmail.com"]); // Selin's own and test addresses
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

Deno.serve(async () => {
  try {
    const { data: s } = await db.from("private_settings").select("value").eq("key", "theme_relay_secret").maybeSingle();
    if (!s?.value) return json({ error: "no secret" }, 500);
    const { data: students, error } = await db.from("students").select("id, first_name, last_name, email")
      .is("mailerlite_synced_at", null).not("email", "is", null).order("created_at").limit(100);
    if (error) throw new Error(error.message);
    const todo = (students || []).filter((x) => !OWN.has(String(x.email).toLowerCase()));
    if (!todo.length) return json({ ok: true, added: 0 });
    const r = await fetch(ADD, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand: "yoga", secret: s.value, contacts: todo.map((x) => ({ email: x.email, name: `${x.first_name || ""} ${x.last_name || ""}`.trim() })) }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409) return json({ ok: false, waiting: "MAILERLITE_YOGA_API_KEY isn't added yet", pending: todo.length });
    if (!r.ok) throw new Error("theme-emails " + r.status + ": " + (j?.error || ""));
    const done = new Map<string, string>((j.results || []).map((x: any) => [x.email, x.result]));
    const ids = todo.filter((x) => { const res = done.get(String(x.email).toLowerCase()); return res && res !== "failed"; }).map((x) => x.id);
    if (ids.length) await db.from("students").update({ mailerlite_synced_at: new Date().toISOString() }).in("id", ids);
    return json({ ok: true, results: j.results });
  } catch (err) {
    console.error(err);
    return json({ error: (err as Error).message }, 500);
  }
});
