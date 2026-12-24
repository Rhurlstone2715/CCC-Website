import { siteLogo } from "./site-logo.js";
import{quickBooksAdmin,quickBooksSoap}from'./routes/quickbooks.js';
import{trafficApi,reports}from'./routes/reports.js';
import{recordWebBooking}from'./traffic.js';
import{weather}from'./weather.js';
import{rentalAssistant,adminAssistant}from'./routes/rental-assistant.js';
import{compress}from'hono/compress';
import{seo,rentalsSeoHtml}from'./seo.js';
import{finalInvoiceDocuments}from'./final-invoices.js';
import {craneSelector} from "./routes/crane-selector.js";
import {rewardsBrand} from "./company-logos.js";
import {memberSinceDate} from "./views/layout.js";
import {adminDocuments} from "./routes/admin-documents.js";
import { phoneProblem, phoneConflict } from "./phone.js";
import { adminBookingEditor } from "./routes/admin-booking-editor.js";
import { adminPush, queueAdminBookingNotices, deliverAdminPushNotifications } from "./admin-push.js";
import { LIFTING_CATEGORIES } from "./delivery-policy.js";
import { companyLogos } from "./company-logos.js";
import { assertAvailability, AvailabilityError, lockInventory, inventoryNow } from "./availability.js";
import { createBookingEstimate, deliverEstimateEmails, estimates } from "./estimates.js";
import { paymentProofs } from "./payment-proofs.js";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { fileURLToPath } from "node:url";
import { type AppEnv, currentUser, mustConfirmEmail, sameOriginWrites } from "./auth.js";
import { bookingRef, parseBooking, sendBookingAlert } from "./bookings.js";
import { catalogScript, checkSets, priceItems } from "./catalog.js";
import { verifiedCompanyMembership } from "./companies.js";
import { prisma } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";
import { clientIp, createLimiter } from "./ratelimit.js";
import { rewardsForUser, pendingRewardsForUser } from "./rewards.js";
import { account } from "./routes/account.js";
import { adminCompanies } from "./routes/admin-companies.js";
import { admin } from "./routes/admin.js";
import { googleCalendar } from "./routes/google-calendar.js";
import { adminCalendar } from "./routes/admin-calendar.js";
import { adminCatalog } from "./routes/admin-catalog.js";
import { PrivacyPage } from "./views/privacy.js";
import { notFoundHtml, wantsJson } from "./views/not-found.js";

const publicDir = fileURLToPath(new URL("../public", import.meta.url));
export const app = new Hono<AppEnv>();

// The default "no-referrer" makes browsers send "Origin: null" on form posts,
// which hides where a request came from; use the browsers' standard policy.
const publicCompression=compress({encoding:'gzip',threshold:1024});
app.use('*',async(c,next)=>{
 if(['GET','HEAD'].includes(c.req.method)&&/^\/(rentals|equipment\/[^/]+|sitemap\.xml|robots\.txt|bundles\/[^/]+\.(?:js|css)|[^/]+\.(?:js|css))$/.test(c.req.path)&&c.req.header('accept-encoding')?.includes('gzip'))return publicCompression(c,next);
 return next();
});
app.use(secureHeaders({ referrerPolicy: "strict-origin-when-cross-origin" }));

// Once the site has its own domain (PUBLIC_URL), page visits to the Railway
// address are sent there, so links, logins and search engines use one address.
// Form posts are left alone so a page that was already open still works.
app.use(async (c, next) => {
  const publicUrl = process.env.PUBLIC_URL?.replace(/\/$/, "");
  const host = (c.req.header("x-forwarded-host") || c.req.header("host") || "").toLowerCase();
  if (publicUrl && host.endsWith(".up.railway.app") && ["GET", "HEAD"].includes(c.req.method) && c.req.path !== "/healthz") {
    const url = new URL(c.req.url);
    return c.redirect(`${publicUrl}${url.pathname}${url.search}`, 301);
  }
  await next();
});

app.use(sameOriginWrites);

// "/rentals/" would break the page's relative asset paths, so send it to "/rentals".
// The Location is relative so it stays on https behind Railway's proxy, and
// leading slashes are collapsed so "//other.site/" can't become an off-site redirect.
app.use(async (c, next) => {
  await next();
  const { path, method } = c.req;
  if (c.res.status === 404 && (method === "GET" || method === "HEAD") && path !== "/" && path.endsWith("/")) {
    c.res = c.redirect(`/${path.replace(/^\/+|\/+$/g, "")}${new URL(c.req.url).search}`, 301);
  }
});

// Uploads never change (a new upload gets a new URL); photos and load charts
// rarely do; public pages and code always revalidate; anything personal
// (accounts, admin, API) is never stored by the browser or proxies.
app.use("/*", async (c, next) => {
  await next();
  const path = c.req.path;
  if (/\.(csv|pdf)$/i.test(path)||/^\/(previews|downloads)(\/|$)/.test(path)||path.includes("email-preview"))c.header("X-Robots-Tag","noindex, noarchive");
  if (path === "/assets/site-logo.png") c.header("Cache-Control", "no-store");
  else if (/^\/(account|admin|api)(\/|$)/.test(path)) {c.header("Cache-Control", "private, no-store");c.header("X-Robots-Tag","noindex, nofollow, noarchive");}
  else if (c.res.status === 200 || c.res.status === 206) {
    c.header(
      "Cache-Control",
      (path.startsWith("/uploads/")||/^\/bundles\/site\.[a-f0-9]+\.(js|css)$/.test(path)) ? "public, max-age=31536000, immutable" : path.startsWith("/assets/") ? "public, max-age=86400" : "no-cache",
    );
  }
});

app.get("/healthz", async c => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return c.json({ ok: true });
  } catch (error) {
    console.error("Health check failed", error);
    return c.json({ ok: false }, 503);
  }
});

// The rentals page lives at /rentals, matching the original site's URLs.
app.get("/", c => c.redirect(`/rentals${new URL(c.req.url).search}`,301));
app.get("/index.html", c => c.redirect(`/rentals${new URL(c.req.url).search}`, 301));
app.get("/rentals.html", c => c.redirect(`/rentals${new URL(c.req.url).search}`, 301));
app.get("/rentals", async c=>c.html(await rentalsSeoHtml(c.req.query("category"))));
app.route("/",seo);
app.route("/api/traffic",trafficApi);
app.route("/admin/reports",reports);
app.route("/api/weather",weather);
app.route("/api/assistant",rentalAssistant);
app.route("/admin/assistant",adminAssistant);

app.get("/privacy", async c => c.html(<PrivacyPage user={await currentUser(c)} />));

// The rentals page loads this before app.js to get the current catalog.
app.get('/api/inventory',async c=>{c.header('Cache-Control','no-store');return c.json({inventory:await inventoryNow(prisma)});});

app.get("/catalog.js", async c => {
  c.header("Content-Type", "text/javascript; charset=utf-8");
  return c.body(await catalogScript());
});

// Images and load charts uploaded in the admin catalog editor.
app.get("/uploads/:id{[a-z0-9]+}", async c => {
  const upload = await prisma.upload.findUnique({ where: { id: c.req.param("id") } });
  if (!upload) return c.notFound();
  c.header("Content-Type", upload.contentType);
  c.header("Content-Length", String(upload.size));
  return c.body(new Uint8Array(upload.data));
});

app.get("/assets/load-charts/terex-rt40.pdf", c => c.redirect("/assets/load-charts/ph-omega-40.pdf", 301));
app.route("/api/crane-selector",craneSelector);
app.route("/admin/push",adminPush);
app.route("/admin/bookings",adminBookingEditor);
app.route("/admin/bookings",adminDocuments);
app.route("/company-logos",companyLogos);
app.route("/account/bookings", finalInvoiceDocuments);
app.route("/account/bookings", estimates);
app.route("/account/bookings", paymentProofs);
app.route("/account", account);
app.route("/admin/catalog", adminCatalog);
app.route("/admin/calendar", adminCalendar);
app.route("/admin/google-calendar", googleCalendar);
app.route("/admin/quickbooks",quickBooksAdmin);
app.route("/api/quickbooks",quickBooksSoap);
app.route("/admin/companies", adminCompanies);
app.route("/admin", admin);

// The rentals page calls this on load. Signed-out visitors get a 401, see
// standard pricing and are asked to log in before checkout; signed-in customers
// get their tier, which the cart uses to apply their discount, plus their
// details to prefill the checkout.
app.get("/api/rewards", async c => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: "Sign in to view rewards." }, 401);
  const rewards = await rewardsForUser(user.id);
  const [department,brand,pending]=await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { createdAt:true, subCompany: { select: { name: true } } } }),rewardsBrand(user.id),pendingRewardsForUser(user.id)]);
  return c.json({
    rewards: {
      tier: rewards.tier,
      discountPercent: rewards.discountPercent,
      nextTier: rewards.nextTier,
      amountToNextCents: rewards.amountToNextCents,
      points: rewards.points,
      progressPercent:rewards.progressPercent,
      pendingPoints:pending.points,
    },
    brand,
    profile: { name: user.name, memberSince:department?memberSinceDate(department.createdAt):null, email: user.email, phone: user.phone, billingAddress: user.billingAddress, company: user.company, companyDisplayName: department?.subCompany ? `${user.company} / ${department.subCompany.name}` : user.company, emailConfirmed: !mustConfirmEmail(user) },
    admin: user.role === "ADMIN",
  });
});

// Rejected requests fall back to the page's prepared email, so nobody loses a booking to this.
const bookingsByIp = createLimiter(5, 15 * 60_000);

app.post("/api/bookings", bodyLimit({ maxSize: 256 * 1024, onError: c => c.json({ error: "Booking request is too large." }, 413) }), async c => {
  if (bookingsByIp(clientIp(c))) return c.json({ error: "Too many booking requests. Please try again later." }, 429);

  // Booking needs an account, so Cayman Crane always knows who is asking. The
  // page sends signed-out visitors to log in before checkout; this is the backstop.
  const user = await currentUser(c);
  if (!user) return c.json({ error: "Log in or create an account to book.", signIn: true }, 401);
  if (mustConfirmEmail(user)) return c.json({ error: "Confirm your email address to book.", confirmEmail: true }, 403);

  const input = parseBooking(await c.req.json().catch(() => null));
  if ("error" in input) return c.json(input, 400);
  const setIssue = await checkSets(input.details.items);
  if (setIssue) return c.json({ error: setIssue }, 400);

  // The tier is recorded from the server's own numbers so Cayman Crane can check any discount shown.
  const rewards = await rewardsForUser(user.id);
  const discountPercent = rewards.discountPercent;
  // Lines are priced from the catalog here, not taken from the page, so the
  // stored estimate reflects the prices in effect when the booking was made.
  const { details, ...fields } = input;
  if (!user.phone && details.phone) {
    const issue = await phoneProblem(details.phone, user.id);
    if (issue) return c.json({error:issue},409);
  }
  const priced = details.items.length ? await priceItems(details.items, discountPercent) : null;
  const fuelConditions = priced?.lines.filter(line => line.fuelType).map(line => `${line.name}: Return with a full tank of ${line.fuelType === "diesel" ? "diesel fuel" : "gasoline"}.`) ?? [];
  const membership = await verifiedCompanyMembership(user.id);
  const companyAccountId = membership?.companyAccountId ?? null;
  const deliveryOnly=await prisma.product.count({where:{id:{in:details.items.map(i=>i.id)},category:{in:LIFTING_CATEGORIES}}})>0;
  const outcome = await prisma.$transaction(async tx => {
  const missing = { ...(!user.phone && details.phone ? { phone: details.phone } : {}), ...(!user.billingAddress && details.billingAddress ? {billingAddress: details.billingAddress} : {}) };
  if (Object.keys(missing).length) await tx.user.update({where:{id:user.id},data:missing});
  await lockInventory(tx);
  await assertAvailability(tx,details.items,{startDate:details.startDate,startTime:details.startTime,scheduleStart:null,scheduleEnd:null});
  const booking = await tx.booking.create({
    data: {
      ...fields,
      termsText: fields.termsText + (fuelConditions.length ? `\n\nFUEL RETURN REQUIREMENTS\n${fuelConditions.join("\n")}` : ""),
      rentalCollection: deliveryOnly?"delivery":details.rentalCollection,
      // The booking goes to the account's email, whatever the form says.
      customerEmail: user.email,
      companyAccountId,
      subCompanyId: membership?.subCompanyId ?? null,
      userId: user.id,
      rewardTier: rewards.tier,
      discountPercent,
      phone: details.phone,
      billingAddress: details.billingAddress || user.billingAddress || null,
      jobDetails: details.jobDetails,
      company: membership?.companyDisplayName ?? details.company,
      startDate: details.startDate,
      startTime: details.startTime,
      area: details.area,
      siteAddress: details.siteAddress,
      items: priced ? (priced.lines as unknown as Prisma.InputJsonValue) : undefined,
      estimateCents: priced?.estimateCents ?? null,
    },
  });
  const estimate = await createBookingEstimate(tx, booking);
  await queueAdminBookingNotices(tx,booking.id);
  return { booking, estimate };
  }, { timeout: 30_000, maxWait: 15_000 }).catch(error=>{if(error instanceof AvailabilityError)return error;if(phoneConflict(error))return {phoneConflict:true as const};throw error;});
  if(outcome instanceof AvailabilityError)return c.json(outcome.result,outcome.status);
  if("phoneConflict" in outcome)return c.json({error:"This phone number is already registered. Use your existing account."},409);
  const {booking,estimate}=outcome;
  if(user.role!=='ADMIN')await recordWebBooking();
  void deliverAdminPushNotifications();
  const ref = bookingRef(booking.id);
  const estimateInfo = { estimateNumber: estimate.numberPending?null:estimate.number, estimatePending:estimate.numberPending, estimateUrl: `/account/bookings/${booking.id}/estimate.pdf` };
  await deliverEstimateEmails(estimate.number);

  // The page only shows "booking sent" on a 2xx. If Cayman Crane can't be
  // alerted, answer 503 so the customer is offered the prepared email instead.
  if (!(await sendBookingAlert(booking, user))) {
    return c.json({ saved: true, bookingId: ref, ...estimateInfo, error: "Booking saved, but the alert email could not be sent." }, 503);
  }
  await prisma.booking.update({ where: { id: booking.id }, data: { alertSentAt: new Date() } });
  return c.json({ ok: true, bookingId: ref, ...estimateInfo }, 201);
});

app.route("/assets/site-logo.png", siteLogo);

app.use("/*", serveStatic({ root: publicDir }));

// Pages get the branded hook 404; API clients keep getting JSON.
app.notFound(c => {
  c.header("X-Robots-Tag", "noindex");
  if (wantsJson(c.req.path, c.req.header("accept"))) return c.json({ error: "Not found" }, 404);
  return c.html(notFoundHtml(), 404);
});
app.onError((error, c) => {
  console.error(error);
  return c.req.path.startsWith("/api/") ? c.json({ error: "Something went wrong." }, 500) : c.text("Something went wrong.", 500);
});
