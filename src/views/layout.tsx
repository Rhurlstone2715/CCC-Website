import { raw } from "hono/html";
import type { Child, FC } from "hono/jsx";
import type { BookingStatus } from "../generated/prisma/client.js";
import type { SessionUser } from "../auth.js";

export const PHONE_DISPLAY = "(345) 916-0816";
export const PHONE_LINK = "tel:+13459160816";
export const WHATSAPP_LINK = "https://wa.me/13459160816";

export function money(cents: number): string {
  const dollars = cents / 100;
  return `CI$${dollars.toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

export function caymanDate(date: Date, withTime = true): string {
  return date.toLocaleString("en-US", { timeZone: "America/Cayman", dateStyle: "medium", ...(withTime ? { timeStyle: "short" } : {}) });
}

export function memberSinceDate(date: Date): string {
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Cayman',day:'numeric',month:'long',year:'numeric'}).formatToParts(date);
  const part=(type:string)=>parts.find(p=>p.type===type)!.value;
  const day=Number(part('day')),suffix=day%100>=11&&day%100<=13?'th':({1:'st',2:'nd',3:'rd'}[day%10]??'th');
  return `${day}${suffix} ${part('month')} ${part('year')}`;
}

export const STATUS_LABELS: Record<BookingStatus, { customer: string; admin: string }> = {
  QUOTED: {customer: "Estimate only", admin: "Estimates"},
  PENDING: { customer: "Waiting for review", admin: "Pending" },
  APPROVED: { customer: "Approved", admin: "Approved" },
  PAID: { customer: "Paid", admin: "Paid" },
  DECLINED: { customer: "Declined", admin: "Declined" },
  CANCELLED: { customer: "Cancelled", admin: "Cancelled" },
};

export const StatusBadge: FC<{ status: BookingStatus; audience: "customer" | "admin" }> = ({ status, audience }) => (
  <span class={`badge badge-${status.toLowerCase()}`}>{STATUS_LABELS[status][audience]}</span>
);

export const Notice: FC<{ tone?: "success" | "error" | "info"; children: Child }> = ({ tone = "info", children }) => (
  <div class={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
    {children}
  </div>
);

export const Field: FC<{
  label: string;
  name: string;
  type?: string;
  value?: string | null;
  required?: boolean;
  autocomplete?: string;
  hint?: string;
  minlength?: number;
  maxlength?: number;
  inputmode?: "decimal" | "email" | "numeric" | "tel" | "text";
  step?: string;
  min?: string;
}> = ({ label, name, type = "text", value, required, autocomplete, hint, minlength, maxlength, inputmode, step, min }) => {
  const id = `field-${name}`;
  return (
    <div class="field">
      <label for={id}>
        {label}
        {required ? null : <span class="optional"> (optional)</span>}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        value={value ?? undefined}
        required={required}
        autocomplete={autocomplete}
        minlength={minlength}
        maxlength={maxlength}
        inputmode={inputmode}
        step={step}
        min={min}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint ? (
        <small id={`${id}-hint`} class="hint">
          {hint}
        </small>
      ) : null}
    </div>
  );
};

type LayoutProps = {
  title: string;
  area: "account" | "admin";
  user?: SessionUser | null;
  pendingCount?: number;
  active?: "bookings" | "calendar" | "customers" | "catalog" | "assistant" | "reports";
  children: Child;
};

export const Layout: FC<LayoutProps> = ({ title, area, user, pendingCount, active, children }) => (
  <>
    {raw("<!doctype html>")}
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta name="theme-color" content="#a3070b" />
        <meta name="robots" content="noindex" />
        <title>{`${title} | Cayman Crane Company`}</title>
        <link rel="icon" href="/favicon.ico?v=ccc-hook-2" sizes="any" />
        <link rel="icon" type="image/png" sizes="32x32" href="/assets/ccc-icon-32.png?v=hook-2" />
        <link rel="icon" type="image/png" sizes="192x192" href="/assets/ccc-icon-192.png?v=hook-2" />
        <link rel="apple-touch-icon" sizes="180x180" href="/assets/ccc-icon-180.png?v=hook-2" />
        {area==='admin'?<><link rel="manifest" href="/admin.webmanifest" /><meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-title" content="CCC Admin" /><script src="/admin-push.js" defer></script></>:null}
        <link rel="stylesheet" href="/portal.css" />
        <script src="/portal.js" defer></script>
        {area==='account'?<><script src="/site-reports.js" defer></script><link rel="stylesheet" href="/rental-assistant.css"/><script src="/rental-assistant.js" defer></script></>:null}
      </head>
      <body class={`area-${area}`}>
        <a class="skip-link" href="#main">
          Skip to content
        </a>
        <div class="utility">
          <div class="wrap utility-inner">
            <span>{area === "admin" ? "Cayman Crane admin" : "Serving Grand Cayman"}</span>
            <span>
              <a href={PHONE_LINK}>{PHONE_DISPLAY}</a>
              <i></i>
              <a href={WHATSAPP_LINK} target="_blank" rel="noopener">
                WhatsApp
              </a>
            </span>
          </div>
        </div>
        <header class="site-header">
          <div class="wrap nav-row">
            <a class="brand" href={area === "admin" ? "/admin" : "/rentals"}>
              <img src="/assets/cayman-crane-logo.png" alt="" width="58" height="52" />
              <span class="brand-copy">
                <b>Cayman Crane Company</b>
                <small>{area === "admin" ? "Admin" : "Services • Rentals • Rigging"}</small>
              </span>
            </a>
            <nav aria-label={area === "admin" ? "Admin" : "Account"}>
              {area === "admin" && user?.role === "ADMIN" ? (
                <>
                  <a href="/admin/bookings" aria-current={active === "bookings" ? "page" : undefined}>
                    Bookings{pendingCount ? <span class="count">{pendingCount}</span> : null}
                  </a>
                  <a href="/admin/calendar" aria-current={active === "calendar" ? "page" : undefined}>
                    Calendar
                  </a>
                  <a href="/admin/customers" aria-current={active === "customers" ? "page" : undefined}>
                    Customers
                  </a>
                  <a href="/admin/catalog" aria-current={active === "catalog" ? "page" : undefined}>
                    Catalog
                  </a>
                  <a href="/admin/quickbooks">QuickBooks</a>
                  <a href="/admin/reports" aria-current={active === "reports" ? "page" : undefined}>Reports</a>
                  <a href="/admin/assistant" aria-current={active === "assistant" ? "page" : undefined}>Assistant</a>
                  <a href="/rentals">View site</a>
                </>
              ) : (
                <a href="/rentals">Browse equipment</a>
              )}
              {user ? (
                <form method="post" action="/account/logout" class="inline-form">
                  <input type="hidden" name="next" value="/rentals" />
                  <button type="submit" class="link-button">
                    Log out
                  </button>
                </form>
              ) : null}
            </nav>
          </div>
        </header>
        <main id="main" class="wrap portal-main">
          {area==='admin'?<section class="admin-push-panel" aria-label="Admin notifications"><div><strong>Customer & booking alerts on this device</strong><p id="adminPushStatus" role="status">Checking notification support…</p></div><div class="admin-push-actions"><button type="button" id="enableAdminPush" class="button secondary small" disabled>Enable admin alerts</button><button type="button" id="disableAdminPush" class="button secondary small" hidden>Disable alerts</button></div><p id="adminPushInstall" class="hint" hidden>On iPhone (iOS 16.4 or later), open this admin page in Safari, tap Share → Add to Home Screen, then open the home-screen icon and enable alerts. If your old icon opens a Safari tab, replace it with this home-screen web app. Allow Notifications and Badges when prompted.</p></section>:null}
          {children}
        </main>
        <footer class="portal-footer">
          <div class="wrap foot-bottom">
            <span class="foot-copy">
              © {new Date().getFullYear()} Cayman Crane Company · <a href="/privacy">Privacy</a>
            </span>
            <a class="foot-by" href="https://gannonrutty.com" rel="noopener">
              Designed by: <span class="gr-mark" role="img" aria-label="GR Studio"></span>
            </a>
            <span class="foot-help">
              Questions? Call <a href={PHONE_LINK}>{PHONE_DISPLAY}</a> or{" "}
              <a href={WHATSAPP_LINK} target="_blank" rel="noopener">
                message us on WhatsApp
              </a>
              .
            </span>
          </div>
        </footer>
      </body>
    </html>
  </>
);
