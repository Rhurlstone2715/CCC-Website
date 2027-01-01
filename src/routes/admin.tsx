import {documentRecipients,documentRecipient,InvalidDocumentRecipient} from '../document-recipients.js';
import {markCustomerForQuickBooks} from '../quickbooks-customer-ready.js';
import {documentNumber} from '../document-numbers.js';
import{queueFinalInvoice,deliverFinalInvoiceEmails,invoiceNumber}from'../final-invoices.js';
import {randomUUID} from 'node:crypto';
import {CREW_NAMES,areaEta,etaTime,notifyEnRoute} from '../en-route.js';
import {weeklyMonthlyLines,confirmedReminderEnd,reminderRecipientVerified} from '../rental-reminder-plan.js';
import {rentalRemindersEnabled} from '../rental-reminders.js';
import {adminCustomerBrands,type RewardsBrand} from "../company-logos.js";
import {memberSinceDate} from "../views/layout.js";
import { phoneProblem } from "../phone.js";
import {sessionLabel} from '../booking-sessions.js';
import {queuePaidReceipt,deliverReceiptEmails,syncIssuedInvoicePayment} from '../receipts.js';
import { assertAvailability, AvailabilityError, lockInventory } from "../availability.js";
import { estimateMetadata, deliverEstimateEmails } from "../estimates.js";
import { PaymentProofSection, paymentProofMetadata } from "../payment-proofs.js";
import { Hono, type Context } from "hono";
import type { FC } from "hono/jsx";
import { type AppEnv, currentUser, marketingChange, newToken, publicUrl, requireAdmin, safeNext } from "../auth.js";
import { validateSignatureDrawing, bookingRef, contractSubject, contractText, parseDate, sendContract } from "../bookings.js";
import { TERM_LABELS, type PricedLine } from "../catalog.js";
import { verifiedCompanyId, syncCompanyMembership, validateCompany, verifiedCompanyMembership } from "../companies.js";
import { prisma } from "../db.js";
import { customerEmailsEnabled } from "../email.js";
import type { Booking, BookingStatus, User } from "../generated/prisma/client.js";
import { pendingBookingPoints, rewardsForUser } from "../rewards.js";
import { AdminPage, centsToInput, parseAmount, pendingCount } from "../views/admin-page.js";
import { Field, Notice, STATUS_LABELS, StatusBadge, caymanDate, money } from "../views/layout.js";
import { parseProfile, text } from "./account.js";

export const admin = new Hono<AppEnv>();


const NOTICES: Record<string, { tone: "success" | "error" | "info"; text: string }> = {
  "enroute-stale": {tone:"error",text:"That ETA is now outdated. Use the En route form to send a fresh arrival window."},
  "enroute-sent": {tone:"success",text:"En route notification emailed to the customer."},
  "enroute-failed": {tone:"error",text:"The email did not send. Retry the saved notification below."},
  "enroute-invalid": {tone:"error",text:"Choose different crew members for each role and enter a valid ETA window (1–240 minutes) when no area default exists."},
  "enroute-unconfigured": {tone:"error",text:"Customer email delivery is not configured."},
  "legacy-booking": {tone:"info",text:"This historical booking is already recorded in QuickBooks. Its saved invoice/reference is preserved; it does not issue a new invoice in the current sequence."},
  "estimate-details-required": {tone:"error",text:"Edit this estimate and add the requested date, whole-hour time and delivery details before accepting it as a booking."},
  "estimate-created-silent": {tone:"success",text:"Estimate and prospective customer saved without email. Review the PDF, then use Send saved estimate when ready."},
  "estimate-sent": {tone:"success",text:"Estimate email delivery requested. The send status is shown beside the saved PDF."},
  "estimate-created": {tone:"success",text:"Formal estimate saved and customer email queued. This estimate does not reserve equipment or earn rewards until accepted and paid."},
  "invoice-number-pending": {tone:"info",text:"Invoice saved. Its number will be confirmed in QuickBooks, then the customer email will be sent automatically."},
  "estimate-number-pending": {tone:"info",text:"Booking and estimate saved. The estimate number is awaiting QuickBooks; any requested customer email will send when ready."},
  "invoice-queued": {tone:"success",text:"Invoice saved. Email delivery is queued; see the invoice history below for its send status."},
  "invoice-stale": {tone:"error",text:"This booking has changed. Review the latest details before sending the invoice."},
  "invoice-unpriced": {tone:"error",text:"Confirm every price and delivery charge before issuing a invoice."},
  "rental-returned": {tone:"success",text:"Equipment marked returned. Pending rental reminders have been stopped."},
  "rental-resumed": {tone:"success",text:"Rental reminder eligibility will be checked again."},
  "booking-created": { tone: "success", text: "Booking created. Its PDF estimate is saved and queued for email to the customer." },
  "booking-edited-silent": {tone:"success",text:"Booking and revised PDFs saved without emailing the customer. No revision email is queued."},
  "booking-edited": { tone: "success", text: "Booking updated. A revised PDF estimate is saved and queued for email; the previous estimate is kept in change history." },
  "approved-sent": { tone: "success", text: "Booking approved. The customer has been emailed their confirmation and contract." },
  "approved-manual": { tone: "info", text: "Booking approved. Customer emails aren't set up yet, so send the contract below from your own inbox." },
  "approved-failed": { tone: "error", text: "Booking approved, but the contract email didn't send. Send it below from your own inbox." },
  "contract-sent": { tone: "success", text: "Contract emailed to the customer." },
  "contract-failed": { tone: "error", text: "The contract email didn't send. Try again, or send it from your own inbox." },
  declined: { tone: "success", text: "Booking declined." },
  cancelled: { tone: "success", text: "Booking cancelled." },
  "edit-sessions": {tone:"info",text:"This booking has dated work sessions. Use Edit booking to change each session’s start and end."},
  paid: { tone: "success", text: "Payment recorded. Rewards are updated and the PDF receipt is queued for email." },
  reopened: { tone: "success", text: "Booking reopened." },
  unpaid: { tone: "success", text: "Payment removed. The booking is back to approved." },
  "note-saved": { tone: "success", text: "Note saved." },
  linked: { tone: "success", text: "Booking linked to the customer's account." },
  deleted: { tone: "success", text: "Booking deleted." },
  "bad-document-recipient": {tone:"error",text:"Choose the booking customer or a verified contact from the same company and department."},
  "bad-payment-date": {tone:"error",text:"Choose a valid payment date on or before today (Cayman time)."},
  "bad-amount": { tone: "error", text: "Enter the amount paid in CI$, for example 1250 or 1250.50." },
  "inventory-conflict": { tone: "error", text: "This change would exceed available equipment for the selected rental period. Choose another time or reduce the quantity." },
  "bad-transition": { tone: "error", text: "That action doesn't apply to this booking any more. The page has been refreshed." },
  "credit-saved": { tone: "success", text: "Rewards credit saved." },
  "bad-credit": { tone: "error", text: "Enter the credit in CI$, for example 2500. Use 0 to remove it." },
  "profile-saved": { tone: "success", text: "Customer details saved." },
  "schedule-saved": { tone: "success", text: "Rental dates saved. The booking shows on those days in the calendar." },
  "schedule-cleared": { tone: "success", text: "Rental dates cleared." },
  "bad-schedule": { tone: "error", text: "Enter a first and last day, with the last day on or after the first, within a year." },
  "customer-deleted": { tone: "success", text: "Customer account deleted." },
  "cant-delete-self": { tone: "error", text: "You can't delete the account you're logged in with." },
  "last-admin": { tone: "error", text: "This is the only admin account, so it can't be deleted." },
  "removed-admin": { tone: "success", text: "Admin access removed. Their customer account is unchanged." },
  "cant-change-self": { tone: "error", text: "You can't remove your own admin access." },
  "admin-needed": { tone: "error", text: "There has to be at least one admin, so this account keeps admin access." },
  "marketing-off": { tone: "success", text: "Marketing emails stopped. Leave them off the next marketing list you download." },
};

function noticeFrom(c: Context): { tone: "success" | "error" | "info"; text: string } | undefined {
  const key = c.req.query("notice");
  return key ? NOTICES[key] : undefined;
}

// @db.Date values come back as UTC midnights.
const calendarDate = (d: Date) => d.toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "medium" });
const isoDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");

// ---------- Login ----------

// Admins log in through the normal account page; old admin login links land there.
admin.get("/login", c => c.redirect(`/account?next=${encodeURIComponent(safeNext(c.req.query("next"), "/admin"))}`));

// Everything below needs an admin session.
admin.use("/*", async (c, next) => {
  if (c.req.path === "/admin/login") return next();
  return requireAdmin(c, next);
});

admin.get("/", c => c.redirect("/admin/bookings"));

// ---------- Bookings ----------

const STATUSES: BookingStatus[] = ["QUOTED", "PENDING", "APPROVED", "PAID", "DECLINED", "CANCELLED"];

admin.get("/bookings", async c => {
  const user = (await currentUser(c))!;
  const requested = (c.req.query("status") ?? "PENDING").toUpperCase();
  const status = STATUSES.includes(requested as BookingStatus) ? (requested as BookingStatus) : null;

  const [groups, bookings] = await Promise.all([
    prisma.booking.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.booking.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { user: { select: { id: true, name: true } }, _count: { select: { paymentProofs: true } } },
    }),
  ]);
  const counts = Object.fromEntries(groups.map(g => [g.status, g._count._all])) as Partial<Record<BookingStatus, number>>;
  const total = groups.reduce((sum, g) => sum + g._count._all, 0);
  const notice = noticeFrom(c);

  return c.html(
    <AdminPage title="Bookings" user={user} pending={counts.PENDING ?? 0} active="bookings">
      <span hidden data-read-bookings={bookings.map(b=>b.id).join(",")} />
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <div class="page-head">
        <p class="eyebrow">Admin</p>
        <h1>Bookings &amp; estimates</h1><a class="button secondary" href="/admin/bookings/new?estimate=1">Create &amp; send estimate</a><a class="button primary" href="/admin/bookings/new">Add customer booking</a>
      </div>
      <nav class="tabs" aria-label="Filter bookings by status">
        {STATUSES.map(s => (
          <a href={`/admin/bookings?status=${s.toLowerCase()}`} aria-current={status === s ? "page" : undefined}>
            {STATUS_LABELS[s].admin} <span>{counts[s] ?? 0}</span>
          </a>
        ))}
        <a href="/admin/bookings?status=all" aria-current={status === null ? "page" : undefined}>
          All <span>{total}</span>
        </a>
      </nav>
      <details class="export">
        <summary>Export to a spreadsheet</summary>
        <form class="amount-form mt-3" method="get" action="/admin/bookings/export.csv">
          <input type="hidden" name="status" value={status ? status.toLowerCase() : "all"} />
          <div class="field">
            <label for="from">
              Received from <span class="optional">(optional)</span>
            </label>
            <input id="from" name="from" type="date" />
          </div>
          <div class="field">
            <label for="to">
              Received up to <span class="optional">(optional)</span>
            </label>
            <input id="to" name="to" type="date" />
          </div>
          <button class="button secondary" type="submit">
            Download CSV
          </button>
        </form>
        <p class="hint mt-3">
          Exports {status ? `${STATUS_LABELS[status].admin.toLowerCase()} bookings` : "all bookings"} with customer details, equipment, estimates and payments. Opens in Excel, Numbers or Google Sheets.
        </p>
      </details>
      <section class="card table-card">
        {bookings.length ? (
          <table class="data-table">
            <thead>
              <tr>
                <th scope="col">Booking</th>
                <th scope="col">Customer</th>
                <th scope="col">Account</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map(b => (
                <tr>
                  <td data-label="Booking">
                    <a href={`/admin/bookings/${b.id}`}>{bookingRef(b.id)}</a>
                    <span class="sub">Received {caymanDate(b.createdAt)}</span>
                    {b.scheduleStart ?? b.startDate ? <span class="sub">Starts {calendarDate((b.scheduleStart ?? b.startDate)!)}</span> : null}
                  </td>
                  <td data-label="Customer">
                    {b.customerName}
                    <span class="sub">{b.customerEmail}</span>
                  </td>
                  <td data-label="Account">
                    {b.user ? <a href={`/admin/customers/${b.user.id}`}>{b.user.name}</a> : <span class="muted">Guest</span>}
                    {b.discountPercent ? <span class="sub">{`${b.rewardTier}, ${b.discountPercent}% off`}</span> : null}
                  </td>
                  <td data-label="Status">
                    <StatusBadge status={b.status} audience="admin" />
                    {b._count.paymentProofs ? <a class="sub text-link" href={`/admin/bookings/${b.id}#payment-proofs`}>Payment proof received ({b._count.paymentProofs})</a> : null}
                    {b.amountPaidCents ? <span class="sub">{money(b.amountPaidCents)}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div class="empty">
            <p>{status ? `No ${STATUS_LABELS[status].admin.toLowerCase()} bookings.` : "No bookings yet."}</p>
          </div>
        )}
      </section>
      {bookings.length === 200 ? <p class="muted">Showing the 200 most recent.</p> : null}
    </AdminPage>,
  );
});

const JobDetails: FC<{ booking: Booking }> = ({ booking: b }) => {
  const lines = (b.items ?? []) as unknown as PricedLine[];
  const hasDetails = lines.length || b.startDate || b.area || b.siteAddress || b.phone || b.company;
  return (
    <section class="card">
      <h2>Job details</h2>
      {hasDetails ? (
        <>
          <dl class="facts mt-3">
            <dt>Requested start</dt>
            <dd>{b.startDate ? `${calendarDate(b.startDate)}${b.startTime ? ` at ${b.startTime}` : ""}` : "Not provided"}</dd>
            {b.rentalCollection ? <><dt>Tools / rental-item collection</dt><dd>{b.rentalCollection === "pickup" ? "Customer pickup" : "Delivery"}</dd></> : null}
            {b.area ? (
              <>
                <dt>Area</dt>
                <dd>{b.area}</dd>
              </>
            ) : null}
            {b.siteAddress ? (
              <>
                <dt>Site address</dt>
                <dd>{b.siteAddress}</dd>
              </>
            ) : null}
            {b.phone ? (
              <>
                <dt>Phone</dt>
                <dd>
                  <a href={`tel:${b.phone.replace(/[^\d+]/g, "")}`}>{b.phone}</a>
                </dd>
              </>
            ) : null}
            {b.company ? (
              <>
                <dt>Company</dt>
                <dd>{b.company}</dd>
              </>
            ) : null}
          </dl>
          {lines.length ? (
            <table class="data-table lines mt-3">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Term</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {lines.map(l => (
                  <tr>
                    <td data-label="Item">{l.name}</td>
                    <td data-label="Term">
                      {sessionLabel(l)?<span class="sub">{sessionLabel(l)}</span>:null}{l.amountOverride?<span class="sub">Agreed line price</span>:null}{TERM_LABELS[l.term] ?? l.term} × {l.qty}{(l.periods??1)>1?` units × ${l.periods} periods`:""}
                    </td>
                    <td data-label="Amount">{l.amount === null ? <span class="muted">To be quoted</span> : money(Math.round(l.amount * 100))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {b.estimateCents !== null ? (
            <p class="mt-3">
              <b>Estimate {money(b.estimateCents)}</b>{" "}
              <span class="muted">
                {b.discountPercent ? `after the ${b.rewardTier} ${b.discountPercent}% discount, ` : ""}before delivery. Priced from the catalog when the booking was made.
              </span>
            </p>
          ) : null}
        </>
      ) : (
        <p class="muted">This booking was made before job details were recorded separately. Everything is in the request below.</p>
      )}
    </section>
  );
};

// ---------- Spreadsheet export ----------

// Spreadsheet apps run cells that start with these as formulas, so they're
// prefixed with an apostrophe to keep them as text.
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

const caymanStamp = (d: Date | null) => (d ? new Date(d.getTime() - 5 * 60 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ") : null);
const dollars = (cents: number | null) => (cents === null ? null : cents / 100);

const CSV_HEADER = [
  "Reference",
  "Received (Cayman time)",
  "Status",
  "Customer",
  "Email",
  "Phone",
  "Company",
  "Account email",
  "Tier at booking",
  "Discount %",
  "Requested start",
  "Start time",
  "Area",
  "Site address",
  "Rental first day",
  "Rental last day",
  "Equipment",
  "Estimate (CI$)",
  "Amount paid (CI$)",
  "Paid on",
  "Approved on",
  "Contract emailed on",
  "Note",
];

admin.get("/bookings/export.csv", async c => {
  const requested = (c.req.query("status") ?? "all").toUpperCase();
  const status = STATUSES.includes(requested as BookingStatus) ? (requested as BookingStatus) : null;
  const from = parseDate(c.req.query("from"));
  const to = parseDate(c.req.query("to"));
  // A Cayman day (UTC-5) runs from 05:00 to 05:00 UTC.
  const fiveHours = 5 * 60 * 60 * 1000;
  const createdAt = { ...(from ? { gte: new Date(from.getTime() + fiveHours) } : {}), ...(to ? { lt: new Date(to.getTime() + 24 * 60 * 60 * 1000 + fiveHours) } : {}) };
  const bookings = await prisma.booking.findMany({
    where: { ...(status ? { status } : {}), ...(from || to ? { createdAt } : {}) },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { email: true } } },
  });

  const rows = bookings.map(b => [
    bookingRef(b.id),
    caymanStamp(b.createdAt),
    STATUS_LABELS[b.status].admin,
    b.customerName,
    b.customerEmail,
    b.phone,
    b.company,
    b.user?.email ?? null,
    b.rewardTier,
    b.discountPercent,
    isoDate(b.startDate) || null,
    b.startTime,
    b.area,
    b.siteAddress,
    isoDate(b.scheduleStart) || null,
    isoDate(b.scheduleEnd) || null,
    ((b.items ?? []) as unknown as PricedLine[]).map(l => `${l.name}${sessionLabel(l)?` — ${sessionLabel(l)}`:""} (${TERM_LABELS[l.term] ?? l.term} × ${l.qty}${(l.periods??1)>1?` × ${l.periods} periods`:""})`).join("; ") || null,
    dollars(b.estimateCents),
    dollars(b.amountPaidCents),
    caymanStamp(b.paidAt),
    caymanStamp(b.approvedAt),
    caymanStamp(b.contractSentAt),
    b.adminNote,
  ]);
  const csv = "\uFEFF" + [CSV_HEADER, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const stamp = new Date(Date.now() - fiveHours).toISOString().slice(0, 10);
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="ccc-bookings-${status ? status.toLowerCase() + "-" : ""}${stamp}.csv"`);
  return c.body(csv);
});

const ContractFallback: FC<{ booking: Booking }> = ({ booking }) => {
  const mailto = `mailto:${booking.customerEmail}?subject=${encodeURIComponent(contractSubject(booking))}&body=${encodeURIComponent(contractText(booking))}`;
  return (
    <div class="stack mt-3">
      <div class="actions-row">
        <a class="button secondary small" href={mailto}>
          Email from your inbox
        </a>
        <button class="button secondary small" type="button" data-copy="contract-text">
          Copy contract
        </button>
      </div>
      <details>
        <summary>Show contract text</summary>
        <textarea id="contract-text" readonly rows={12} aria-label="Contract email text">
          {contractText(booking)}
        </textarea>
      </details>
    </div>
  );
};

const BookingActions: FC<{ booking: Booking }> = ({ booking }) => {
  const action = (name: string) => `/admin/bookings/${booking.id}/${name}`;
  const emails = customerEmailsEnabled();
  switch (booking.status) {
    case "QUOTED":
    case "PENDING":
      return (
        <>
          <p class="muted">
            {emails
              ? `Approving emails ${booking.customerEmail} a confirmation with their booking summary and the agreement they signed. Save the rental dates first to include them.`
              : "Customer emails aren't set up yet, so after approving you'll send the contract from your own inbox."}
          </p>
          <div class="actions-row">
            <form method="post" action={action("approve")}>
              <button class="button primary" type="submit">
                {booking.status==='QUOTED'?"Accept estimate & approve booking":emails ? "Approve and email confirmation" : "Approve"}
              </button>
            </form>
            <form method="post" action={action("decline")} data-confirm="Decline this booking?">
              <button class="button secondary" type="submit">
                Decline
              </button>
            </form>
          </div>
        </>
      );
    case "APPROVED":
      return (
        <>
          <form class="amount-form" method="post" action={action("paid")}>
            <label class="field">Payment date<input type="date" name="paymentDate" min="1900-01-01" value={new Date((booking.paidAt??new Date()).getTime()-5*3600000).toISOString().slice(0,10)} max={new Date(Date.now()-5*3600000).toISOString().slice(0,10)} required /></label>
            <label class="field">Currency received<select name="paymentCurrency" required><option value="KYD" selected={booking.paymentCurrency!=="USD"}>KYD</option><option value="USD" selected={booking.paymentCurrency==="USD"}>USD — accounting transfer held</option></select></label>
            <Field label="Amount paid / KYD equivalent (CI$)" name="amount" inputmode="decimal" required hint="For USD receipts, enter the agreed KYD equivalent. USD transfers remain held until accounting setup is ready. Earns one rewards point per CI$1." />
            <button class="button primary" type="submit">
              Mark as paid
            </button>
          </form>
          <hr class="divider" />
          <h3>Contract</h3>
          {booking.contractSentAt ? (
            <p class="muted">Emailed to the customer {caymanDate(booking.contractSentAt)}.</p>
          ) : (
            <p class="muted">Not emailed yet.</p>
          )}
          {emails ? (
            <form method="post" action={action("send-contract")}>
              <button class="button secondary small" type="submit">
                {booking.contractSentAt ? "Email it again" : "Email contract"}
              </button>
            </form>
          ) : null}
          {!booking.contractSentAt ? <ContractFallback booking={booking} /> : null}
          <hr class="divider" />
          <form method="post" action={action("cancel")} data-confirm="Cancel this booking?">
            <button class="button secondary small" type="submit">
              Cancel booking
            </button>
          </form>
        </>
      );
    case "PAID":
      return (
        <>
          <p>
            Paid <b>{money(booking.amountPaidCents ?? 0)}</b>
            {booking.paidAt ? ` on ${caymanDate(booking.paidAt, false)}` : null}.
          </p>
          <form class="amount-form" method="post" action={action("paid")}>
            <label class="field">Payment date<input type="date" name="paymentDate" min="1900-01-01" value={new Date((booking.paidAt??new Date()).getTime()-5*3600000).toISOString().slice(0,10)} max={new Date(Date.now()-5*3600000).toISOString().slice(0,10)} required /></label>
            <label class="field">Currency received<select name="paymentCurrency" required><option value="KYD" selected={booking.paymentCurrency!=="USD"}>KYD</option><option value="USD" selected={booking.paymentCurrency==="USD"}>USD — accounting transfer held</option></select></label>
            <Field label="Confirmed total / KYD equivalent (CI$)" name="amount" inputmode="decimal" value={centsToInput(booking.amountPaidCents)} required />
            <button class="button secondary" type="submit">
              Update amount
            </button>
          </form>
          <form class="mt-3" method="post" action={action("reopen")} data-confirm="Remove the payment and move this booking back to approved? The customer loses the points it earned.">
            <button class="button secondary small" type="submit">
              Mark as unpaid
            </button>
          </form>
        </>
      );
    default:
      return (
        <form method="post" action={action("reopen")}>
          <button class="button secondary" type="submit">
            Reopen booking
          </button>
        </form>
      );
  }
};

admin.get("/bookings/:id{[0-9]+}", async c => {
  const user = (await currentUser(c))!;
  const booking = await prisma.booking.findUnique({ where: { id: Number(c.req.param("id")) }, include: { user: true, paymentReceipts:{where:{supersededAt:null},select:{id:true},take:1}, estimate: { select: estimateMetadata }, paymentProofs: { select: paymentProofMetadata, orderBy: { createdAt: "desc" } } } });
  if (!booking) return c.notFound();
  const [pending, matchingAccount] = await Promise.all([
    pendingCount(),
    booking.userId ? null : prisma.user.findUnique({ where: { email: booking.customerEmail.toLowerCase() }, select: { id: true, name: true } }),
  ]);
  const notice = noticeFrom(c);
  const ref = bookingRef(booking.id);
  const recipientChoices=await documentRecipients(prisma,booking);
  const recipientField=<label class="field">Send document to<select name="documentRecipientEmail">{recipientChoices.map(r=><option value={r.email} selected={r.email===(booking.documentRecipientEmail||booking.customerEmail).toLowerCase()}>{r.name} — {r.email}</option>)}</select></label>;
  const invoices=await prisma.finalInvoice.findMany({where:{bookingId:booking.id},orderBy:{id:"desc"},select:{id:true,number:true,numberPending:true,legacyNumber:true,createdAt:true,emailSentAt:true,supersededAt:true,bookingVersion:true}});
  const dispatches=await prisma.enRouteNotification.findMany({where:{bookingId:booking.id},orderBy:{createdAt:'desc'},take:10});
  const travel=areaEta(booking.area);
  const reminderLines=weeklyMonthlyLines(booking.items);
  const reminderVerified=reminderRecipientVerified(booking,booking.user);
  const missingReminderEnd=reminderLines.some(line=>!confirmedReminderEnd(booking,line));
  const reminderHistory=reminderLines.length?await prisma.rentalReminder.findMany({where:{bookingId:booking.id},orderBy:{dueAt:'desc'},take:6}):[];

  return c.html(
    <AdminPage title={ref} user={user} pending={pending} active="bookings">
      <span hidden data-read-bookings={String(booking.id)} />
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <p class="back-link">
        <a class="text-link" href="/admin/bookings">
          ← All bookings
        </a>
      </p>
      <div class="page-head">
        <p class="eyebrow">Booking</p>
        <h1>{ref}</h1><a class="button primary" href={`/admin/bookings/${booking.id}/edit`}>Edit booking</a>
        <p class="lede">
          <StatusBadge status={booking.status} audience="admin" /> Received {caymanDate(booking.createdAt)}
        </p>
      </div>
      <div class="grid-2">
        <div class="stack">
          <JobDetails booking={booking} />
          <section class="card">
            <h2>Request</h2>
            <pre class="request">{booking.requestText}</pre>
          </section>
          <section class="card">
            <h2>Signed agreement</h2>
            <dl class="facts mt-3">
              <dt>Signed by</dt>
              <dd>{booking.signature}</dd>
              {booking.signatureDrawing && validateSignatureDrawing(booking.signatureDrawing) ? <><dt>Handwritten signature</dt><dd><svg viewBox="0 0 1000 300" role="img" aria-label={`Signature of ${booking.signature}`} style="display:block;width:100%;max-width:500px;background:white;border:1px solid #aaa">{(JSON.parse(booking.signatureDrawing) as number[][][]).map(stroke=><polyline points={stroke.map(p=>p.join(',')).join(' ')} fill="none" stroke="#161616" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />)}</svg></dd></> : <><dt>Initials</dt><dd>{booking.initials || 'Not signed online'}</dd></>}
              <dt>Agreement</dt>
              <dd>{booking.agreedToTerms ? "Accepted" : "Not accepted"}</dd>
              <dt>Payment terms</dt>
              <dd>{booking.paymentAck ? "Acknowledged" : "Not acknowledged"}</dd>
            </dl>
            <details>
              <summary>Show the rental terms they signed</summary>
              <pre class="request">{booking.termsText}</pre>
            </details>
          </section>
        </div>
        <div class="stack">
          <section class="card">
            <h2>Customer</h2>
            <dl class="facts mt-3">
              <dt>Name</dt>
              <dd>{booking.customerName}</dd>
              <dt>Email</dt>
              <dd>
                <a href={`mailto:${booking.customerEmail}`}>{booking.customerEmail}</a>
              </dd>
              <dt>Account</dt>
              <dd>{booking.user ? <a href={`/admin/customers/${booking.user.id}`}>{booking.user.name}</a> : "Guest booking"}</dd>
              <dt>Booking rewards</dt>
              <dd>{['PENDING','APPROVED'].includes(booking.status) ? `${pendingBookingPoints(booking)?.toLocaleString('en-US') ?? 'To be confirmed'} pending points — ${booking.paymentProofs.length ? 'proof received; ' : ''}awaiting admin payment confirmation. Pending points do not unlock tiers.` : booking.status === 'PAID' ? `${Math.floor((booking.amountPaidCents ?? 0)/100).toLocaleString('en-US')} earned points — payment confirmed` : 'No points — booking inactive'}</dd>
              <dt>Discount tier on this booking</dt>
              <dd>{booking.discountPercent ? `${booking.rewardTier}, ${booking.discountPercent}% off all invoice items` : booking.rewardTier ?? "None"}</dd>
              <dt>Alert email</dt>
              <dd>{booking.alertSentAt ? `Sent ${caymanDate(booking.alertSentAt)}` : "Not sent (customer was offered the email fallback)"}</dd>
            </dl>
            {matchingAccount ? (
              <form class="mt-3" method="post" action={`/admin/bookings/${booking.id}/link`}>
                <p class="muted flush mb-2">
                  {matchingAccount.name} has an account with this email. Linking counts this booking toward their rewards once paid.
                </p>
                <button class="button secondary small" type="submit">
                  Link to {matchingAccount.name}'s account
                </button>
              </form>
            ) : null}
          </section>
          <section class="card"><h2>Invoice</h2>{booking.quickBooksExcluded?<p class="notice info">Legacy booking — excluded from QuickBooks import.{booking.quickBooksInvoiceNumber?` Recorded QuickBooks invoice #${booking.quickBooksInvoiceNumber}.`:null}</p>:null}<p>When the service or rental is completed, review the actual duration, equipment, quantities, rates and charges before sending.</p><a class="button secondary" href={`/admin/bookings/${booking.id}/edit`}>Edit booking before invoicing</a> <a class="button secondary" href={`/admin/bookings/${booking.id}/documents/invoice-preview`}>Preview invoice</a>
            {booking.quickBooksExcluded?<p>Use the saved historical invoice below; this booking does not issue a new invoice number.</p>:['APPROVED','PAID'].includes(booking.status)?<form method="post" action={`/admin/bookings/${booking.id}/final-invoice`} data-confirm="Confirm this rental/service is completed and email the invoice using the current booking details?"><input type="hidden" name="version" value={booking.updatedAt.toISOString()}/>{recipientField}<button type="submit" class="button primary">Send Invoice</button></form>:<p>Approve the booking before issuing a invoice.</p>}
            {!customerEmailsEnabled()?<p class="notice info">Customer email delivery is not configured; invoices will be saved for delivery once configured.</p>:null}
            {invoices.length?<ul>{invoices.map(i=><li><a href={`/admin/bookings/${booking.id}/documents/invoice-${i.id}`}>{i.legacyNumber!==null?"Legacy invoice":"Invoice"} {(i.numberPending?"Number pending":invoiceNumber(documentNumber(i)))}</a> · {caymanDate(i.createdAt)} · {i.emailSentAt?'Emailed':i.supersededAt?'Superseded — not sent':'Queued for email'}{i.bookingVersion.getTime()!==booking.updatedAt.getTime()?' · Earlier booking version':''}</li>)}</ul>:null}
          </section>
          <section class="card">
            <h2>Equipment en route</h2>
            <p>Notify {booking.customerName} at {booking.customerEmail} when equipment leaves for {booking.siteAddress||booking.area||"their site"}.</p>
            {['APPROVED','PAID'].includes(booking.status)&&!booking.rentalReturnedAt&&booking.rentalCollection!=='pickup'?<form class="form" method="post" action={`/admin/bookings/${booking.id}/en-route`} data-confirm="Send this customer an en route email now?">
              <input type="hidden" name="dispatchKey" value={randomUUID()}/>
              <label>Operator / driver<select name="operator"><option value="">CCC delivery team</option>{CREW_NAMES.map(n=><option value={n}>{n}</option>)}</select></label>
              <label>Banksman / rigger (optional)<select name="rigger"><option value="">None</option>{CREW_NAMES.map(n=><option value={n}>{n}</option>)}</select></label>
              {travel?<p>ETA: {travel[0]}–{travel[1]} minutes after clicking, based on {booking.area}. The email shows the arrival time window in Cayman time.</p>:<><p>No automatic ETA is set for {booking.area||"this area"}. Enter the travel time below.</p><label>Earliest arrival (minutes from now)<input type="number" name="etaMin" min="1" max="240" required/></label><label>Latest arrival (minutes from now)<input type="number" name="etaMax" min="1" max="240" required/></label></>}
              <button class="button primary" type="submit">En route — notify customer</button>
            </form>:<p>Available for approved or paid deliveries that have not been marked returned.</p>}
            {dispatches.length?<ul>{dispatches.map(n=><li>{n.sentAt?'Sent':'Not sent'} · {caymanDate(n.createdAt)} · ETA {etaTime(n.etaStart)}–{etaTime(n.etaEnd)} · {n.operator||'CCC team'}{n.rigger?` · Rigger: ${n.rigger}`:''}{!n.sentAt&&['APPROVED','PAID'].includes(booking.status)?<form method="post" action={`/admin/bookings/${booking.id}/en-route`}><input type="hidden" name="dispatchKey" value={n.id}/><button class="button secondary small" type="submit">Retry original email</button></form>:null}</li>)}</ul>:null}
          </section>
          <section class="card">
            <h2>Rental dates</h2>
            <p class="muted">
              {booking.scheduleStart
                ? "Confirmed dates, shown on the calendar."
                : booking.startDate
                  ? "Not confirmed yet. The calendar shows the requested start date until you save dates here."
                  : "Set dates to place this booking on the calendar."}
            </p>
            {reminderLines.length?<div class="notice info"><b>Rental reminder emails</b><p>{booking.rentalReturnedAt?"Equipment is marked returned. No further rental reminders will be sent.":!rentalRemindersEnabled()?"Automatic reminders are not enabled.":!customerEmailsEnabled()?"Customer email delivery is not configured yet.":!reminderVerified?"Link a verified customer account whose email matches this booking before reminders can be sent.":!booking.estimate?"Save a rental estimate before reminders can be queued.":missingReminderEnd?"Confirm the actual last rental day below. Reminders are held until an end date is confirmed.":"Reminders are checked automatically: 9 am the day before and 8 am on the final day (Cayman time). Only approved/paid bookings with a verified customer and saved contract are eligible."}</p>{reminderHistory.length?<ul>{reminderHistory.map(r=><li>{r.kind==='day-before'?'Day-before':'Final-day'} · {r.endDate.toISOString().slice(0,10)} · {r.sentAt?'Sent':r.cancelledAt?'Cancelled / superseded':r.attempts?'Retry pending':'Scheduled'}</li>)}</ul>:null}{['APPROVED','PAID'].includes(booking.status)?<form method="post" action={`/admin/bookings/${booking.id}/${booking.rentalReturnedAt?'rental-resumed':'rental-returned'}`} data-confirm={booking.rentalReturnedAt?'Resume eligible rental reminders?':'Mark all rental equipment returned and stop remaining reminders?'}><button class="button secondary small" type="submit">{booking.rentalReturnedAt?'Resume reminders':'Mark all equipment returned'}</button></form>:null}</div>:null}
            {Array.isArray(booking.items)&&booking.items.some(l=>Boolean((l as {sessionStart?:string}).sessionStart))?<p class="hint">This booking has dated work sessions. Use <a href={`/admin/bookings/${booking.id}/edit`}>Edit booking</a> to change the dates, hours and prices for each session.</p>:<>
            <form class="form" method="post" action={`/admin/bookings/${booking.id}/schedule`}>
              <div class="rate-grid">
                <div class="field">
                  <label for="scheduleStart">First day</label>
                  <input id="scheduleStart" name="scheduleStart" type="date" value={isoDate(booking.scheduleStart ?? booking.startDate)} required />
                </div>
                <div class="field">
                  <label for="scheduleEnd">Last day</label>
                  <input id="scheduleEnd" name="scheduleEnd" type="date" value={isoDate(booking.scheduleEnd ?? (reminderLines.length?null:booking.scheduleStart ?? booking.startDate))} required={reminderLines.length>0} />
                </div>
              </div>
              <div class="form-actions">
                <button class="button secondary small" type="submit">
                  Save dates
                </button>
              </div>
            </form></>}
            {booking.scheduleStart ? (
              <form class="mt-3" method="post" action={`/admin/bookings/${booking.id}/schedule`}>
                <input type="hidden" name="clear" value="1" />
                <button class="link-button text-link" type="submit">
                  Clear dates
                </button>
              </form>
            ) : null}
          </section>
          {booking.status==='PAID'&&booking.paymentReceipts.length?<p><a class="button secondary" href={`/admin/bookings/${booking.id}/documents/receipt`}>View paid receipt PDF</a></p>:null}
          {booking.estimate ? <section class="card"><h2>{booking.estimate.legacyNumber!==null?"Legacy estimate":"Customer estimate"} {booking.estimate.numberPending?"— number pending":"#"+documentNumber(booking.estimate)}</h2><p>{booking.estimate.totalCents === null ? "Total awaits manual pricing confirmation." : `Estimated total including delivery: ${money(booking.estimate.totalCents)}`}</p><a class="button secondary small" href={`/admin/bookings/${booking.id}/documents/estimate`}>View estimate PDF</a>{booking.status==='QUOTED'&&!booking.estimate.emailSentAt?<form method="post" action={`/admin/bookings/${booking.id}/send-estimate`}><input type="hidden" name="version" value={booking.updatedAt.toISOString()}/>{recipientField}<button type="submit" class="button primary small">Send saved estimate</button></form>:null}<p class="hint">{booking.estimate.emailSuppressed ? "Saved without emailing the customer. No estimate email is queued." : booking.estimate.emailSentAt ? `Emailed ${caymanDate(booking.estimate.emailSentAt)}.` : booking.estimate.numberPending ? "Email delivery will wait for QuickBooks to confirm the number." : "Email copy queued. The PDF is available to download now."}</p></section> : null}
          <section class="card" id="payment-proofs">
            <h2>Proof of payment</h2>
            <PaymentProofSection bookingId={booking.id} proofs={booking.paymentProofs} />
          </section>
          <section class="card">
            <h2>Actions</h2>
            <div class="mt-3">
              <BookingActions booking={booking} />
            </div>
          </section>
          <section class="card">
            <h2>Notes</h2>
            <form class="form" method="post" action={`/admin/bookings/${booking.id}/note`}>
              <div class="field">
                <label for="note">Private note</label>
                <textarea id="note" name="note" maxlength={5000} aria-describedby="note-hint">
                  {booking.adminNote ?? ""}
                </textarea>
                <small id="note-hint" class="hint">
                  Only admins see this.
                </small>
              </div>
              <div class="form-actions">
                <button class="button secondary small" type="submit">
                  Save note
                </button>
              </div>
            </form>
          </section>
          <section class="card danger-zone">
            <h2>Delete booking</h2>
            <p class="muted">For test or duplicate requests. This can't be undone.</p>
            <form method="post" action={`/admin/bookings/${booking.id}/delete`} data-confirm={`Delete ${ref} permanently?`}>
              <button class="button danger small" type="submit">
                Delete {ref}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AdminPage>,
  );
});

admin.post("/bookings/:id{[0-9]+}/:action", async c => {
  const id = Number(c.req.param("id"));
  const action = c.req.param("action");
  const booking = await prisma.booking.findUnique({ where: { id } });
  if (!booking) return c.notFound();
  const back = (notice: string) => c.redirect(`/admin/bookings/${id}?notice=${notice}`);
  const body = await c.req.parseBody();
  const update = (data: Parameters<typeof prisma.booking.update>[0]["data"]) => prisma.$transaction(async tx=>{
    await lockInventory(tx);
    const current=await tx.booking.findUniqueOrThrow({where:{id}});
    if(data.status==='PAID'&&current.status==='PAID'&&!body.paymentDate)data={...data,paidAt:current.paidAt??data.paidAt};
    const changed=await tx.booking.update({where:{id},data});
    if(['PENDING','APPROVED','PAID'].includes(changed.status)&&('status' in data||'scheduleStart' in data||'scheduleEnd' in data))await assertAvailability(tx,Array.isArray(changed.items)?changed.items as unknown as PricedLine[]:[],changed,id);
    if(changed.status==='PAID'&&('status' in data||'amountPaidCents' in data))await queuePaidReceipt(tx,changed);
    if(changed.status!=='PAID'&&('status' in data||'amountPaidCents' in data))await syncIssuedInvoicePayment(tx,changed);
    if(changed.status!=='PAID')await tx.paymentReceipt.updateMany({where:{bookingId:id,supersededAt:null,emailSentAt:null},data:{supersededAt:new Date()}});
    return changed;
  },{timeout:30000,maxWait:15000});

  try { switch (action) {
    case "send-estimate": {
      if(booking.status!=='QUOTED'||body.version!==booking.updatedAt.toISOString())return back('bad-transition');
      let recipient:string;try{recipient=await documentRecipient(prisma,booking,text(body.documentRecipientEmail));}catch(e){if(e instanceof InvalidDocumentRecipient)return back('bad-document-recipient');throw e;}
      const number=await prisma.$transaction(async tx=>{await lockInventory(tx);const fresh=await tx.booking.findUniqueOrThrow({where:{id}});if(fresh.status!=='QUOTED'||body.version!==fresh.updatedAt.toISOString())return null;const estimate=await tx.estimate.findUnique({where:{bookingId:id},select:{number:true}});if(!estimate)return null;await tx.estimate.updateMany({where:{number:estimate.number,emailSentAt:null},data:{emailRecipient:recipient,emailSuppressed:false,nextEmailAttemptAt:new Date()}});return estimate.number;});
      if(number===null)return back('bad-transition');await deliverEstimateEmails(number);return back('estimate-sent');
    }
    case "final-invoice": {const notice=await queueFinalInvoice(id,text(body.version),text(body.documentRecipientEmail));if(notice==='invoice-queued')void deliverFinalInvoiceEmails();return back(notice);}
    case "en-route": return back(await notifyEnRoute(id,{key:text(body.dispatchKey),operator:text(body.operator),rigger:text(body.rigger),min:text(body.etaMin),max:text(body.etaMax)}));
    case "approve": {
      if (!["QUOTED","PENDING"].includes(booking.status)) return back("bad-transition");
      if(booking.status==='QUOTED'&&(!booking.startDate||!booking.startTime||(booking.rentalCollection!=='pickup'&&(!booking.siteAddress||!booking.area))))return back("estimate-details-required");
      const approved = await update({ status: "APPROVED", approvedAt: new Date() });
      if (!customerEmailsEnabled()) return back("approved-manual");
      if (await sendContract(approved)) {
        await update({ contractSentAt: new Date() });
        return back("approved-sent");
      }
      return back("approved-failed");
    }
    case "send-contract": {
      if (!["APPROVED", "PAID"].includes(booking.status) || !customerEmailsEnabled()) return back("bad-transition");
      if (!(await sendContract(booking))) return back("contract-failed");
      await update({ contractSentAt: new Date() });
      return back("contract-sent");
    }
    case "decline":
      if (!["QUOTED","PENDING"].includes(booking.status)) return back("bad-transition");
      await update({ status: "DECLINED" });
      return back("declined");
    case "cancel":
      if (!["QUOTED", "PENDING", "APPROVED"].includes(booking.status)) return back("bad-transition");
      await update({ status: "CANCELLED" });
      return back("cancelled");
    case "paid": {
      if (!["APPROVED", "PAID"].includes(booking.status)) return back("bad-transition");
      const currency = String(body.paymentCurrency || "KYD");
      if (!["KYD", "USD"].includes(currency)) return back("bad-amount");
      const cents = parseAmount(body.amount);
      if (cents === null) return back("bad-amount");
      const rawDate=String(body.paymentDate||'');
      const paidAt=rawDate?new Date(rawDate+'T12:00:00-05:00'):(booking.paidAt??new Date());
      if(rawDate&&(rawDate<'1900-01-01'||!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)||!Number.isFinite(paidAt.getTime())||new Date(paidAt.getTime()-5*3600000).toISOString().slice(0,10)!==rawDate||rawDate>new Date(Date.now()-5*3600000).toISOString().slice(0,10)))return back('bad-payment-date');
      await update({ status: "PAID", amountPaidCents: cents, paymentCurrency: currency, paidAt, paymentConfirmedAt:new Date() });
      await deliverReceiptEmails();
      return back("paid");
    }
    case "reopen":
      if (booking.status === "PAID") {
        await update({ status: "APPROVED", amountPaidCents: null, paymentCurrency: null, paidAt: null, paymentConfirmedAt:null });
        return back("unpaid");
      }
      if (!["DECLINED", "CANCELLED"].includes(booking.status)) return back("bad-transition");
      await update({ status: "PENDING", approvedAt: null });
      return back("reopened");
    case "rental-returned": {
      if(!['APPROVED','PAID'].includes(booking.status))return back('bad-transition');
      await update({rentalReturnedAt:new Date()});
      await prisma.rentalReminder.updateMany({where:{bookingId:id,sentAt:null,cancelledAt:null},data:{cancelledAt:new Date()}});
      return back('rental-returned');
    }
    case "rental-resumed": {
      if(!['APPROVED','PAID'].includes(booking.status))return back('bad-transition');
      await update({rentalReturnedAt:null});return back('rental-resumed');
    }
    case "schedule": {
      if(Array.isArray(booking.items)&&booking.items.some(l=>Boolean((l as {sessionStart?:string}).sessionStart)))return back('edit-sessions');
      if (body.clear === "1") {
        await update({ scheduleStart: null, scheduleEnd: null });
        return back("schedule-cleared");
      }
      const start = parseDate(body.scheduleStart);
      const end = parseDate(body.scheduleEnd) ?? start;
      if (!start || !end || end < start || end.getTime() - start.getTime() > 366 * 24 * 60 * 60 * 1000) return back("bad-schedule");
      await update({ scheduleStart: start, scheduleEnd: end });
      return back("schedule-saved");
    }
    case "note":
      await update({ adminNote: text(body.note).slice(0, 5000) || null });
      return back("note-saved");
    case "link": {
      if (booking.userId) return back("bad-transition");
      const account = await prisma.user.findUnique({ where: { email: booking.customerEmail.toLowerCase() } });
      if (!account) return back("bad-transition");
      await update({ userId: account.id });
      return back("linked");
    }
    case "delete":
      await prisma.booking.delete({ where: { id } });
      return c.redirect("/admin/bookings?status=all&notice=deleted");
    default:
      return c.notFound();
  }
  } catch(error){if(error instanceof AvailabilityError)return back("inventory-conflict");throw error;}
});

// ---------- Customers ----------


admin.get("/customers", async c => {
  const user = (await currentUser(c))!;
  const q = text(c.req.query("q")).slice(0, 100);
  const where = q
    ? {
        OR: [
          { name: { contains: q, mode: "insensitive" as const } },
          { email: { contains: q, mode: "insensitive" as const } },
          { company: { contains: q, mode: "insensitive" as const } },
          { phone: { contains: q } },
        ],
      }
    : {};
  const [pending, customers, optedIn] = await Promise.all([
    pendingCount(),
    prisma.user.findMany({ where: {AND:[where,{OR:[{emailVerifiedAt:{not:null}},{role:"ADMIN"}]}]}, orderBy: { createdAt: "desc" }, take: 200, include: { _count: { select: { bookings: true } } } }),
    prisma.user.count({ where: { marketingOptIn: true, emailVerifiedAt: {not:null} } }),
  ]);
  const prospects=await prisma.booking.findMany({where:{status:'QUOTED',userId:null,adminEditedAt:{not:null},...(q?{OR:[{customerName:{contains:q,mode:'insensitive' as const}},{customerEmail:{contains:q,mode:'insensitive' as const}},{company:{contains:q,mode:'insensitive' as const}}]}:{})},distinct:['customerEmail'],orderBy:{createdAt:'desc'},take:100,select:{id:true,customerName:true,customerEmail:true,company:true}});
  const notice = noticeFrom(c);

  const customerRewards = new Map(await Promise.all(customers.map(async u => [u.id, await rewardsForUser(u.id)] as const)));
  const customerBrands=await adminCustomerBrands(customers.map(u=>u.id));
  return c.html(
    <AdminPage title="Customers" user={user} pending={pending} active="customers">
      <span hidden data-read-customers={customers.filter(c=>c.emailVerifiedAt).map(c=>c.id).join(",")} />
      <p><a href="/admin/companies">Manage company loyalty accounts</a></p>
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <div class="page-head">
        <p class="eyebrow">Admin</p>
        <h1>Customers</h1><a class="button primary" href="/admin/bookings/new?estimate=1">Add prospect &amp; create estimate</a>
      </div>
      {prospects.length?<section class="card"><h2>Prospective customers — no login created</h2><p>Saved estimate contacts can register later using the same email. Paid rentals count after email verification; sending an estimate does not subscribe a prospect to marketing.</p><ul>{prospects.map(p=><li><a href={`/admin/bookings/${p.id}`}>{p.customerName}</a> · {p.customerEmail}{p.company?' · '+p.company:''}</li>)}</ul></section>:null}
      <form class="search-form" method="get" action="/admin/customers" role="search">
        <input type="search" name="q" value={q} placeholder="Name, email, company or phone" aria-label="Search customers" />
        <button class="button secondary" type="submit">
          Search
        </button>
      </form>
      <p class="muted">
        {optedIn === 1 ? "1 customer has" : `${optedIn} customers have`} agreed to offers and news.{" "}
        {optedIn ? (
          <a class="text-link" href="/admin/customers/marketing.csv">
            Download the marketing list (CSV)
          </a>
        ) : null}
      </p>
      <p class="hint">For marketing campaigns, use a fresh export and include each recipient’s Unsubscribe URL as an unsubscribe link in every marketing email.</p>
      <section class="card table-card">
        {customers.length ? (
          <table class="data-table">
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Contact</th>
                <th scope="col">Rewards</th>
                <th scope="col">Bookings</th>
              </tr>
            </thead>
            <tbody>
              {customers.map(u => {
                const rewards = customerRewards.get(u.id)!;
                return (
                  <tr>
                    <td data-label="Customer">
                      <div class="admin-customer-identity"><AdminCompanyLogo brand={customerBrands.get(u.id)}/><div><a href={`/admin/customers/${u.id}`}>{u.name}</a>{u.company?<span class="sub">{u.company}</span>:null}<time class="sub" dateTime={u.createdAt.toISOString()}>Member since {memberSinceDate(u.createdAt)}</time></div></div>
                      {u.role === "ADMIN" ? <span class="sub">Admin</span> : null}
                    </td>
                    <td data-label="Contact">
                      {u.email}
                      {u.phone ? <span class="sub">{u.phone}</span> : null}
                      {u.emailVerifiedAt ? null : <span class="sub">Email not confirmed</span>}
                      {u.marketingOptIn ? <span class="sub">Agreed to offers</span> : null}
                    </td>
                    <td data-label="Rewards">
                      {rewards.tier}
                      <span class="sub">{money(rewards.spendCents)} paid</span>
                    </td>
                    <td data-label="Bookings">{u._count.bookings}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div class="empty">
            <p>{q ? `No customers match "${q}".` : "No customer accounts yet."}</p>
          </div>
        )}
      </section>
    </AdminPage>,
  );
});

// Only verified customers with an active marketing subscription are exported.
admin.get("/customers/marketing.csv", async c => {
  const people = await prisma.user.findMany({ where: { marketingOptIn: true, emailVerifiedAt: {not:null} }, orderBy: { marketingOptInAt: "asc" } });
  const links = await Promise.all(people.map(async u => {
    const saved = u.marketingUnsubscribeToken ? u : await prisma.user.update({ where: { id: u.id }, data: { marketingUnsubscribeToken: newToken().token } });
    return `${publicUrl(c)}/account/unsubscribe?token=${saved.marketingUnsubscribeToken}`;
  }));
  const rows = [
    ["Name", "Email", "Phone", "Company", "Subscribed on", "Unsubscribe URL"],
    ...people.map((u, i) => [u.name, u.email, u.phone, u.company, u.marketingOptInAt ? caymanStamp(u.marketingOptInAt)!.slice(0, 10) : null, links[i]]),
  ];
  const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="ccc-marketing-list-${caymanStamp(new Date())!.slice(0, 10)}.csv"`);
  return c.body(csv);
});

function AdminCompanyLogo({brand}:{brand:RewardsBrand|undefined}){
 if(!brand)return null;
 return <span class="admin-company-logo">{brand.logoUrl?<img src={brand.logoUrl} alt={`${brand.name} logo`} width="104" height="64" loading="lazy"/>:<span class="admin-company-initials" title={`Logo not available for ${brand.name}`}>{brand.initials}</span>}</span>;
}

async function renderCustomer(c: Context<AppEnv>, customer: User, extra: { profileError?: string } = {}) {
  const user = (await currentUser(c))!;
  const [pending, rewards, bookings] = await Promise.all([
    pendingCount(),
    rewardsForUser(customer.id),
    prisma.booking.findMany({ where: { userId: customer.id }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  const companyId = await verifiedCompanyId(customer.id);
  const loyaltyCompany = companyId ? await prisma.company.findUnique({ where: { id: companyId } }) : null;
  const loyaltySubCompany = loyaltyCompany && !loyaltyCompany.poolSubcompanyRewards && customer.subCompanyId ? await prisma.subCompany.findFirst({ where: { id: customer.subCompanyId, companyId: loyaltyCompany.id } }) : null;
  const notice = noticeFrom(c);
  const brand=(await adminCustomerBrands([customer.id])).get(customer.id);

  return c.html(
    <AdminPage title={customer.name} user={user} pending={pending} active="customers">
      <span hidden data-read-customers={customer.emailVerifiedAt?String(customer.id):""} />
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <p class="back-link">
        <a class="text-link" href="/admin/customers">
          ← All customers
        </a>
      </p>
      <div class="page-head">
        <p class="eyebrow">{customer.role === "ADMIN" ? "Admin account" : "Customer"}</p>
        <div class="admin-customer-identity"><AdminCompanyLogo brand={brand}/><div><h1>{customer.name}{customer.company?` (${customer.company})`:''}</h1><p class="lede"><time dateTime={customer.createdAt.toISOString()}>Member since {memberSinceDate(customer.createdAt)}</time></p></div></div>
      </div>
      <div class="grid-2">
        <div class="stack">
          <section class="card">
            <h2>Details</h2>
            <form class="form" method="post" action={`/admin/customers/${customer.id}/profile`}>
              {extra.profileError ? <Notice tone="error">{extra.profileError}</Notice> : null}
              <Field label="Full name" name="name" value={customer.name} required maxlength={120} />
              <Field label="Email" name="email" type="email" value={customer.email} required maxlength={254} />
              <Field label="Phone" name="phone" type="tel" value={customer.phone} maxlength={40} />
              <Field label="Company" name="company" value={customer.company} maxlength={120} /><input type="hidden" name="subCompanyId" value={customer.subCompanyId ?? ""} /><script src="/company-signup.js" defer></script>
              <div class="form-actions">
                <button class="button secondary small" type="submit">
                  Save details
                </button>
              </div>
            </form>
          </section>
          <section class="card">
            <h2>Email and marketing</h2>
            <dl class="facts mt-3">
              <dt>Email</dt>
              <dd>{customer.emailVerifiedAt ? `Confirmed ${caymanDate(customer.emailVerifiedAt, false)}` : "Not confirmed yet, so they can't book"}</dd>
              <dt>Offers and news</dt>
              <dd>{customer.marketingOptIn ? `Subscribed ${customer.marketingOptInAt ? caymanDate(customer.marketingOptInAt, false) : ""}` : "Unsubscribed"}</dd>
            </dl>
            <div class="actions-row mt-3">
              {customer.emailVerifiedAt ? null : <p class="muted">The customer must confirm their own email using the verification link. They can resend it from their account.</p>}
              {customer.marketingOptIn ? (
                <form method="post" action={`/admin/customers/${customer.id}/marketing-off`} data-confirm={`Stop marketing emails to ${customer.name}?`}>
                  <button class="button secondary small" type="submit">
                    Stop marketing emails
                  </button>
                </form>
              ) : null}
            </div>
            <p class="hint">New customer signups include offers and news. Customers can unsubscribe from their account or a marketing email. If one asks you to stop, use the button here.</p>
          </section>
          <section class="card">
            <h2>Customer account recovery</h2>
            <p>Customers confirm their own email and choose their own passwords. Their email address is their username.</p>
            <a class="text-link" href="/account/forgot">Customer username / password recovery</a>
          </section>
        </div>
        <div class="stack">
          <section class="card">
            <h2>{loyaltyCompany ? `${loyaltyCompany.name} — ${loyaltyCompany.domain ? "shared company rewards" : "single-email company rewards"}` : "Rewards"}</h2>
            <dl class="facts mt-3">
              <dt>Tier</dt>
              <dd>{rewards.discountPercent ? `${rewards.tier}, ${rewards.discountPercent}% off all invoice items` : rewards.tier}</dd>
              <dt>Points</dt>
              <dd>{rewards.points.toLocaleString("en-US")}</dd>
              <dt>Counted spend</dt>
              <dd>{money(rewards.spendCents)}</dd>
              <dt>Next tier</dt>
              <dd>{rewards.nextTier ? `${rewards.nextTier} in ${money(rewards.amountToNextCents)}` : "Already at the top"}</dd>
            </dl>
            <form class="amount-form mt-4" method="post" action={`/admin/customers/${customer.id}/credit`}>
              <Field
                label={loyaltySubCompany ? `Sub-company rewards credit: ${loyaltySubCompany.name} (CI$)` : loyaltyCompany ? "Company rewards credit (CI$)" : "Rewards credit (CI$)"}
                name="credit"
                inputmode="decimal"
                value={centsToInput(loyaltySubCompany?.rewardCreditCents ?? loyaltyCompany?.rewardCreditCents ?? customer.rewardCreditCents) || "0"}
                required
                hint="Spend from before their account existed, or a correction. Counts toward their tier."
              />
              <button class="button secondary" type="submit">
                Save credit
              </button>
            </form>
          </section>
          <section class="card">
            <div class="card-head">
              <h2>Bookings</h2>
              <span class="muted">{bookings.length ? `${bookings.length} total` : null}</span>
            </div>
            {bookings.length ? (
              <ul class="booking-list">
                {bookings.map(b => (
                  <li>
                    <div class="booking-row">
                      <div>
                        <a class="text-link" href={`/admin/bookings/${b.id}`}>
                          {bookingRef(b.id)}
                        </a>{" "}
                        <span class="muted">· {caymanDate(b.createdAt, false)}</span>
                      </div>
                      <span>
                        <StatusBadge status={b.status} audience="admin" />
                        {b.amountPaidCents ? <span class="muted"> {money(b.amountPaidCents)}</span> : null}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p class="muted">No bookings on this account yet.</p>
            )}
          </section>
          {customer.role === "ADMIN" ? (
            <section class="card">
              <h2>Admin access</h2>
              <p class="muted">
                {customer.id === user.id
                  ? "This is your account. You can't remove your own admin access."
                  : `${customer.name} can use the admin area: bookings, customers, the calendar and the catalog.`}
              </p>
              {customer.id !== user.id ? (
                <form method="post" action={`/admin/customers/${customer.id}/role`} data-confirm={`Remove ${customer.name}'s admin access?`}>
                  <input type="hidden" name="role" value="CUSTOMER" />
                  <button class="button secondary small" type="submit">
                    Remove admin access
                  </button>
                </form>
              ) : null}
            </section>
          ) : null}
          {customer.id !== user.id ? (
            <section class="card danger-zone">
              <h2>Delete account</h2>
              <p class="muted">
                Deletes their login, details and rewards credit. Use this when a customer asks to be removed. This can't be undone.
              </p>
              <form
                class="form"
                method="post"
                action={`/admin/customers/${customer.id}/delete`}
                data-confirm={`Delete ${customer.name}'s account permanently?`}
              >
                {bookings.length ? (
                  <label class="check">
                    <input type="checkbox" name="deleteBookings" value="1" />
                    <span>
                      {bookings.length === 1
                        ? "Also delete their booking. Leave this unticked to keep it as a guest booking for your records."
                        : `Also delete their ${bookings.length} bookings. Leave this unticked to keep them as guest bookings for your records.`}
                    </span>
                  </label>
                ) : null}
                <div class="form-actions">
                  <button class="button danger small" type="submit">
                    Delete {customer.name}'s account
                  </button>
                </div>
              </form>
            </section>
          ) : null}
        </div>
      </div>
    </AdminPage>,
  );
}

admin.get("/customers/:id{[0-9]+}", async c => {
  const customer = await prisma.user.findUnique({ where: { id: Number(c.req.param("id")) } });
  return customer ? renderCustomer(c, customer) : c.notFound();
});

admin.post("/customers/:id{[0-9]+}/:action", async c => {
  const id = Number(c.req.param("id"));
  const customer = await prisma.user.findUnique({ where: { id } });
  if (!customer) return c.notFound();
  const body = await c.req.parseBody();
  const back = (notice: string) => c.redirect(`/admin/customers/${id}?notice=${notice}`);

  switch (c.req.param("action")) {
    case "credit": {
      const cents = parseAmount(body.credit);
      if (cents === null) return back("bad-credit");
      const membership = await verifiedCompanyMembership(id);
      const companyId = membership?.companyAccountId ?? null;
      const company = companyId ? await prisma.company.findUnique({ where: { id: companyId } }) : null;
      if (company && !company.poolSubcompanyRewards && membership?.subCompanyId) await prisma.subCompany.update({ where: { id: membership.subCompanyId, companyId: company.id }, data: { rewardCreditCents: cents } });
      else if (companyId) await prisma.company.update({ where: { id: companyId }, data: { rewardCreditCents: cents } });
      else await prisma.user.update({ where: { id }, data: { rewardCreditCents: cents } });
      return back("credit-saved");
    }
    case "profile": {
      const profile = parseProfile(body);
      if ("error" in profile) return renderCustomer(c, customer, { profileError: profile.error });
      if (profile.email !== customer.email && (await prisma.user.findUnique({ where: { email: profile.email } }))) {
        return renderCustomer(c, customer, { profileError: "Another account already uses that email." });
      }
      const companyIssue = await validateCompany(profile.email, profile.company, profile.subCompanyId);
      if (companyIssue) return renderCustomer(c, customer, { profileError: companyIssue });
      const phoneIssue = profile.phone ? await phoneProblem(profile.phone, id) : null;
      if (phoneIssue) return renderCustomer(c, customer, {profileError:phoneIssue});
      // A changed address has to be confirmed again by the customer.
      await prisma.user.update({ where: { id }, data: { ...profile, companyAccountId: null, ...(profile.email !== customer.email ? { emailVerifiedAt: null } : {}) } });
      await syncCompanyMembership(id);
      await markCustomerForQuickBooks(id);
      return back("profile-saved");
    }
    case "confirm-email":
      return c.text("Customers must confirm their own email using the emailed verification link.", 403);
    case "marketing-off":
      await prisma.user.update({ where: { id }, data: marketingChange(customer.marketingOptIn, false) });
      return back("marketing-off");
    case "role": {
      // Customer promotion is unavailable, including direct or stale form submissions.
      if (body.role !== "CUSTOMER") return c.text("Granting admin access is disabled.", 403);
      if (id === (await currentUser(c))!.id) return back("cant-change-self");
      if (customer.role === "ADMIN" && (await prisma.user.count({ where: { role: "ADMIN" } })) <= 1) return back("admin-needed");
      await prisma.user.update({ where: { id }, data: { role: "CUSTOMER" } });
      return back("removed-admin");
    }
    case "reset-link":
      return c.text("Customers must request their own password reset through account recovery.", 403);
    case "delete": {
      if (id === (await currentUser(c))!.id) return back("cant-delete-self");
      if (customer.role === "ADMIN" && (await prisma.user.count({ where: { role: "ADMIN" } })) <= 1) return back("last-admin");
      // Sessions and reset links go with the user; kept bookings are unlinked (onDelete: SetNull).
      await prisma.$transaction([
        ...(body.deleteBookings === "1" ? [prisma.booking.deleteMany({ where: { userId: id } })] : []),
        prisma.user.delete({ where: { id } }),
      ]);
      return c.redirect("/admin/customers?notice=customer-deleted");
    }
    default:
      return c.notFound();
  }
});
