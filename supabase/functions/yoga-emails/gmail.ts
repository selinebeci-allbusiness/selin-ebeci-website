// Sends an email through Selin's Gmail (connected once with yoga-gcal ?gmail=...), so it arrives as a personal email.
// Returns null when Gmail isn't connected, so the caller sends it the usual way instead.
import { createClient } from "npm:@supabase/supabase-js@2";
import { token } from "./gcal.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "yoga" } });

const b64 = (s: string) => { const bytes = new TextEncoder().encode(s); let bin = ""; for (const x of bytes) bin += String.fromCharCode(x); return btoa(bin); };
const header = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
const wrap = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");

export async function sendGmail(m: { from: string; fromName: string; replyTo: string; to: string; subject: string; html: string; text: string }) {
  const { data } = await db.from("private_settings").select("value").eq("key", "gmail_refresh_token").maybeSingle();
  if (!data?.value) return null;
  const access = await token(data.value as string);
  const boundary = "b" + crypto.randomUUID().replace(/-/g, "");
  const mime = [
    `From: ${header(m.fromName)} <${m.from}>`, `To: ${m.to}`, `Reply-To: ${m.replyTo}`, `Subject: ${header(m.subject)}`,
    "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(b64(m.text)),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(b64(m.html)),
    `--${boundary}--`, "",
  ].join("\r\n");
  const raw = b64(mime).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST", headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" }, body: JSON.stringify({ raw }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Gmail: " + (j?.error?.message || r.status));
  return "gmail:" + j.id;
}
