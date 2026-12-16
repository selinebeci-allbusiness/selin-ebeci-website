// Connects Selin's Google Calendar (hello@selinebeci.com) once, so booking confirmations go out as Google Calendar invites.
// GET ?connect=<state>   -> Google's sign-in and permission screen (the state is kept in yoga.google_calendar)
// GET ?code=..&state=..  -> Google comes back here: keeps the connection and makes the "Yoga with Selin" calendar.
// GET ?status=<state>    -> whether it is connected
import { createClient } from "npm:@supabase/supabase-js@2";
import { connection, gapi, REDIRECT, SCOPE } from "./gcal.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "yoga" } });
const page = (title: string, text: string, status = 200) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;font-family:Helvetica,Arial,sans-serif;background:#E3E9EC;color:#4D4953"><div style="max-width:520px;margin:60px auto;background:#F3F5F6;border-radius:18px 0;padding:32px">
<div style="font-family:Georgia,serif;font-size:24px;color:#504D42">Yoga with Selin</div><h1 style="font-family:Georgia,serif;font-weight:400;font-size:22px">${title}</h1><p style="line-height:1.6">${text}</p></div></body></html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const conn = await connection();
  const state = conn?.connect_state || "";
  const id = Deno.env.get("GOOGLE_CLIENT_ID"), secret = Deno.env.get("GOOGLE_CLIENT_SECRET");

  if (u.searchParams.has("status")) {
    if (!state || u.searchParams.get("status") !== state) return page("Not found", "This link is not valid.", 404);
    return new Response(JSON.stringify({ connected: !!conn?.refresh_token && !!conn?.calendar_id, email: conn?.connected_email || null, secrets: !!id && !!secret }),
      { headers: { "Content-Type": "application/json" } });
  }

  if (u.searchParams.has("connect")) {
    if (!state || u.searchParams.get("connect") !== state) return page("Not found", "This link is not valid.", 404);
    if (!id || !secret) return page("Almost there", "The Google keys (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) are not saved in Supabase yet.", 400);
    const g = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    g.search = new URLSearchParams({ client_id: id, redirect_uri: REDIRECT, response_type: "code", scope: SCOPE,
      access_type: "offline", prompt: "consent", include_granted_scopes: "false", login_hint: "hello@selinebeci.com", state }).toString();
    return Response.redirect(g.toString(), 302);
  }

  if (u.searchParams.has("code") || u.searchParams.has("error")) {
    if (!state || u.searchParams.get("state") !== state) return page("Not found", "This link is not valid.", 404);
    if (u.searchParams.get("error")) return page("Not connected", "Google didn't give permission, so nothing changed. You can try the link again.", 400);
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: u.searchParams.get("code")!, client_id: id!, client_secret: secret!, redirect_uri: REDIRECT, grant_type: "authorization_code" }),
    });
    const t = await r.json();
    if (!r.ok || !t.refresh_token) return page("Not connected", "Google didn't complete the connection (" + String(t.error_description || t.error || r.status).replace(/[<>&]/g, "") + "). Please try the link again.", 400);
    // The calendar the invites come from. It sits in your Google Calendar as "Yoga with Selin" and can be hidden.
    let cal = conn?.calendar_id || "";
    if (cal) { try { await gapi(t.access_token, "GET", "/calendars/" + encodeURIComponent(cal)); } catch { cal = ""; } }
    if (!cal) cal = (await gapi(t.access_token, "POST", "/calendars", { summary: "Yoga with Selin", description: "Class bookings at Coorabell Hall. Each booking is sent to the student as a Google Calendar invite.", timeZone: "Australia/Sydney" })).id;
    let email = "";
    try { const tok = await (await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + t.access_token)).json(); email = tok.email || ""; } catch { /* optional */ }
    await db.from("google_calendar").update({ refresh_token: t.refresh_token, calendar_id: cal, connected_email: email || null, updated_at: new Date().toISOString() }).eq("id", 1);
    return page("Google Calendar connected", "From now on, every class booking is sent to the student as a Google Calendar invite from your <b>Yoga with Selin</b> calendar. You can close this page.");
  }
  return page("Not found", "This link is not valid.", 404);
});
