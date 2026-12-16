// Google Calendar for Yoga with Selin: booking confirmations go out as Google Calendar invites from the
// Google account hello@selinebeci.com: the "Yoga with Selin" calendar if it was connected with yoga-gcal, otherwise
// the main calendar through the Google connection the hypnotherapy bookings already use (public.google_connections).
// Needs the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets. Kept the same in yoga-emails and yoga-gcal.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "yoga" } });
const pub = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
export const SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const REDIRECT = Deno.env.get("SUPABASE_URL")! + "/functions/v1/yoga-gcal";
const API = "https://www.googleapis.com/calendar/v3";

export async function connection() {
  const { data } = await db.from("google_calendar").select("*").eq("id", 1).maybeSingle();
  return data as { refresh_token: string | null; calendar_id: string | null; connected_email: string | null; connect_state: string | null } | null;
}

export async function token(refresh: string) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: Deno.env.get("GOOGLE_CLIENT_ID") || "", client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") || "",
      refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error("Google sign-in: " + (j.error_description || j.error || r.status));
  return j.access_token as string;
}

export async function gapi(access: string, method: string, path: string, body?: unknown) {
  const r = await fetch(API + path, {
    method, headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e: any = new Error("Google Calendar: " + (j.error?.message || r.status)); e.status = r.status; throw e; }
  return j;
}

/** null when Google Calendar isn't connected yet (then the booking email is sent instead). */
export async function ready() {
  if (!Deno.env.get("GOOGLE_CLIENT_ID")) return null;
  const c = await connection();
  if (c?.refresh_token && c.calendar_id) return { access: await token(c.refresh_token), calendar: c.calendar_id };
  const { data: g } = await pub.from("google_connections").select("refresh_token").eq("email", "hello@selinebeci.com").maybeSingle();
  if (!g?.refresh_token) return null;
  return { access: await token(g.refresh_token), calendar: "primary" };
}
