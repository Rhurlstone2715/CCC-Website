import {CREW_SERVICE_IDS} from "./staff-services.js";
import {sessionWindow,sessionLabel} from './booking-sessions.js';
import {DURATION_RENTAL_IDS} from './delivery-policy.js';
import { allocations, rentalHours } from "./availability.js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { prisma } from "./db.js";
import { bookingRef } from "./bookings.js";
import type { Booking } from "./generated/prisma/client.js";
import { TERM_LABELS, type PricedLine } from "./catalog.js";

export const GOOGLE_CALENDAR_EMAIL = "caymancrane@gmail.com";
export const googleConfigured = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.PUBLIC_URL);
export const googleRedirectUri = () => `${process.env.PUBLIC_URL!.replace(/\/$/, "")}/admin/google-calendar/callback`;
export function encryptRefreshToken(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(process.env.GOOGLE_CLIENT_SECRET!).digest(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(b => b.toString("base64url")).join(".");
}
function decryptRefreshToken(value: string): string {
  const [iv, tag, data] = value.split(".").map(v => Buffer.from(v, "base64url"));
  const cipher = createDecipheriv("aes-256-gcm", createHash("sha256").update(process.env.GOOGLE_CLIENT_SECRET!).digest(), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8");
}
export async function googleToken(params: Record<string, string>): Promise<{ access_token: string; refresh_token?: string }> {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...params, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET! }), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("Google authorization needs to be reconnected.");
  const data = await r.json() as { access_token: string; refresh_token?: string };
  if (!data.access_token) throw new Error("Google did not return an access token.");
  return data;
}
// Surface Google's error code without logging response bodies, tokens or customer data.
export async function calendarApiError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => ({})) as { error?: { status?: string; errors?: { reason?: string }[]; details?: { reason?: string; metadata?: { consumer?: string } }[] } };
  const reasons = [...(body.error?.errors ?? []).map(e => e.reason), ...(body.error?.details ?? []).map(e => e.reason)].filter((v): v is string => Boolean(v && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(v)));
  const code = reasons.join(", ") || (response.status === 403 ? "access-denied" : "request-failed");
  let help = "";
  if (reasons.some(r => ["accessNotConfigured", "SERVICE_DISABLED"].includes(r))) {
    const consumer = body.error?.details?.map(d => d.metadata?.consumer).find(v => v && /^projects\/\d+$/.test(v));
    help = ` Enable Google Calendar API in the Google Cloud project used by this OAuth client${consumer ? ` (${consumer})` : ""}.`;
  } else if (reasons.some(r => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(r))) {
    help = " Reconnect Google and approve permission to manage calendar events.";
  } else if (reasons.some(r => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "RATE_LIMIT_EXCEEDED"].includes(r))) {
    help = " Google has limited requests; automatic sync will retry.";
  }
  return new Error(`Google Calendar sync failed (HTTP ${response.status}; ${code}).${help}`);
}
const date = (d: Date) => d.toISOString().slice(0, 10);
function serviceDescription(requestText: string): string {
  const match = requestText?.match(/(?:^|\n)Job details:[ \t]*([\s\S]*?)(?=\r?\n(?:BOOKING ITEMS:|Priced equipment estimate:)|$)/);
  return match?.[1].trim() || "Not provided — see booking for details.";
}
function serviceTime(value: string | null): string {
  if (!value || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return "To be confirmed";
  const [hour, minute] = value.split(":").map(Number);
  return `${new Date(Date.UTC(2000, 0, 1, hour, minute)).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })} (Cayman time; requested start)`;
}
const readableDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export function bookingGoogleEvent(b: Booking, baseUrl: string) {
  if (["QUOTED", "CANCELLED", "DECLINED"].includes(b.status)) return null;
  const start = b.scheduleStart ?? b.startDate;
  if (!start) return null; // No invented dates for bookings awaiting scheduling.
  const last = b.scheduleStart ? (b.scheduleEnd ?? start) : start;
  const end = new Date(Math.max(start.getTime(), last.getTime()) + 86400000);
  const items = Array.isArray(b.items) ? b.items as unknown as PricedLine[] : [];
  const exact=(Boolean(b.adminEditedAt)||items.some(i=>DURATION_RENTAL_IDS.includes(i.id)||CREW_SERVICE_IDS.includes(i.id)))&&!b.scheduleStart&&Boolean(b.startTime);
  let exactStart=exact?new Date(`${date(start)}T${b.startTime}:00-05:00`):null;
  const hours=items.filter(i=>!i.operator||CREW_SERVICE_IDS.includes(i.id)).map(i=>(CREW_SERVICE_IDS.includes(i.id)&&i.term==='hourly'?1:rentalHours(i.term,i.qty))*(i.periods??1));
  let exactEnd=exactStart?new Date(exactStart.getTime()+Math.max(1,...(hours.length?hours:[24]))*3600000):null;
  if(items.some(i=>sessionWindow(i))){const windows=[...allocations(items,b,new Map(items.map(i=>[i.id,{id:i.id,operatorService:i.operator}]))),...items.filter(i=>CREW_SERVICE_IDS.includes(i.id)).flatMap(i=>{const w=sessionWindow(i);return w?[w]:[];})];if(windows.length){exactStart=new Date(Math.min(...windows.map(w=>w.start)));exactEnd=new Date(Math.max(...windows.map(w=>w.end)));}}
  return {
    summary: `${bookingRef(b.id)} | ${b.customerName}${b.status === "PENDING" ? " | Pending" : ""}`,
    description: [
      "BOOKING", `Booking number: ${bookingRef(b.id)}`, `Client: ${b.customerName}`,
      `Status: ${b.status === "PENDING" ? "Pending approval" : b.status === "PAID" ? "Paid" : "Approved"}`,
      "", "RENTAL / SERVICE",
      `Location: ${[b.siteAddress, b.area].filter(Boolean).join(", ") || "To be confirmed"}`,
      `Date: ${readableDate(start)}${last > start ? ` – ${readableDate(last)}` : ""}${b.scheduleStart ? " (confirmed)" : " (requested; dates not confirmed)"}`,
      `Time: ${serviceTime(b.startTime)}`,
      ...(b.rentalCollection ? [`Tools / rental-item collection: ${b.rentalCollection === "pickup" ? "Customer pickup" : "Delivery"}`] : []),
      `Description: ${b.jobDetails||serviceDescription(b.requestText)}`,
      "", "EQUIPMENT REQUESTED",
      ...(items.length ? items.map(i => `• ${i.name}${sessionLabel(i)?` — ${sessionLabel(i)}`:""}${i.operator ? " (operator service)" : ""} — ${TERM_LABELS[i.term] || i.term} × ${i.qty}${CREW_SERVICE_IDS.includes(i.id)?` ${i.qty===1?'rigger':'riggers'} × ${i.periods??1} ${i.term==='hourly'?'hour':'day'}${(i.periods??1)===1?'':'s'} per rigger`:''}${!CREW_SERVICE_IDS.includes(i.id)&&(i.periods??1)>1?` × ${i.periods} periods`:""}`) : ["See booking for equipment details."]),
      ...(items.some(i => i.fuelType) ? ["", "FUEL RETURN", ...items.filter(i => i.fuelType).map(i => `${i.name}: Return with a full tank of ${i.fuelType === "diesel" ? "diesel fuel" : "gasoline"}.`)] : []),
      "", "CLIENT CONTACT", `Email: ${b.customerEmail}`, ...(b.phone ? [`Phone: ${b.phone}`] : []),
      "", "VIEW BOOKING", `${baseUrl.replace(/\/$/, "")}/admin/bookings/${b.id}`,
    ].join("\n"),
    location: [b.siteAddress, b.area].filter(Boolean).join(", "),
    start: exactStart?{dateTime:exactStart.toISOString(),timeZone:"America/Cayman"}:{ date: date(start) }, end: exactEnd?{dateTime:exactEnd.toISOString(),timeZone:"America/Cayman"}:{ date: date(end) },
    status: b.status === "PENDING" ? "tentative" : "confirmed",
    extendedProperties: { private: { cccBookingId: String(b.id), cccSource: baseUrl } },
  };
}
export const googleBookingEventId = (id: number, baseUrl: string) => "ccc" + createHash("sha256").update(`${baseUrl}|${id}`).digest("hex");
type Synced = Record<string, { id: string; hash: string }>;
let syncing = false;
export async function syncGoogleCalendar(): Promise<void> {
  if (syncing || !googleConfigured()) return;
  syncing = true;
  try {
    const link = await prisma.googleCalendarLink.findUnique({ where: { id: 1 } });
    if (!link?.encryptedToken) return;
    const token = await googleToken({ grant_type: "refresh_token", refresh_token: decryptRefreshToken(link.encryptedToken) });
    const base = process.env.PUBLIC_URL!.replace(/\/$/, "");
    const endpoint = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR_EMAIL)}/events`;
    const request = (url: string, method: string, body?: unknown) => fetch(url + "?sendUpdates=none", { method, headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    const previous = link.events as Synced;
    const next: Synced = { ...previous };
    const bookings = await prisma.booking.findMany();
    const active = new Set<string>();
    for (const b of bookings) {
      const event = bookingGoogleEvent(b, base);
      if (!event) continue;
      const key = String(b.id); active.add(key);
      const hash = createHash("sha256").update(JSON.stringify(event)).digest("hex");
      if (previous[key]?.hash === hash) continue;
      const id = googleBookingEventId(b.id, base);
      // New events must be inserted; update only events already tracked by the site.
      let r = previous[key]
        ? await request(`${endpoint}/${id}`, "PUT", event)
        : await request(endpoint, "POST", { id, ...event });
      if (previous[key] && [404, 410].includes(r.status)) r = await request(endpoint, "POST", { id, ...event });
      if (r.status === 409) r = await request(`${endpoint}/${id}`, "PUT", event);
      if (!r.ok) throw await calendarApiError(r);
      next[key] = { id, hash };
      // Persist progress so retries do not recreate events after partial failures.
      await prisma.googleCalendarLink.update({ where: { id: 1 }, data: { events: next } });
    }
    for (const [key, old] of Object.entries(previous)) {
      if (active.has(key)) continue;
      const r = await request(`${endpoint}/${old.id}`, "DELETE");
      if (!r.ok && ![404, 410].includes(r.status)) throw await calendarApiError(r);
      delete next[key];
      await prisma.googleCalendarLink.update({ where: { id: 1 }, data: { events: next } });
    }
    await prisma.googleCalendarLink.update({ where: { id: 1 }, data: { lastSyncedAt: new Date(), lastError: null } });
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith("Google ") ? error.message : "Calendar sync could not finish. Try syncing again or reconnect Google.";
    await prisma.googleCalendarLink.updateMany({ where: { id: 1 }, data: { lastError: message } }).catch(() => {});
    console.error(message);
  } finally { syncing = false; }
}
export function startGoogleCalendarSync() {
  void syncGoogleCalendar();
  return setInterval(() => { void syncGoogleCalendar(); }, 60000).unref();
}
