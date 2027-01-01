import {markCustomerForQuickBooks} from '../quickbooks-customer-ready.js';
import {documentNumber} from '../document-numbers.js';
import{claimGuestBookings}from'../guest-booking-claims.js';
import {memberSinceDate} from "../views/layout.js";
import { phoneProblem, phoneConflict } from "../phone.js";
import { rewardsBrand, type RewardsBrand } from "../company-logos.js";
import { estimateMetadata } from "../estimates.js";
import { PaymentProofSection, paymentProofMetadata } from "../payment-proofs.js";
import { Hono, type Context } from "hono";
import type { FC } from "hono/jsx";
import {
  type AppEnv,
  type SessionUser,
  EMAIL_PATTERN,
  PASSWORD_MIN,
  createConfirmLink,
  createResetLink,
  currentUser,
  endAllSessions,
  endSession,
  findValidReset,
  hashPassword,
  marketingChange,
  mustConfirmEmail,
  publicUrl,
  normalizeEmail,
  passwordProblem,
  requireCustomer,
  safeNext,
  startSession,
  useConfirmLink,
  verifyAgainstDummy,
  verifyPassword,
} from "../auth.js";
import { bookingRef } from "../bookings.js";
import { prisma } from "../db.js";
import { customerEmailsEnabled, sendEmail } from "../email.js";
import { clientIp, createLimiter } from "../ratelimit.js";
import { companyEmailDomain, companyNameKeys, validateCompany, syncCompanyMembership, verifiedCompanyId } from "../companies.js";
import { TIERS, rewardsForUser, pendingRewardsForUser, pendingBookingPoints, type Rewards } from "../rewards.js";
import { Field, Layout, Notice, PHONE_DISPLAY, PHONE_LINK, StatusBadge, WHATSAPP_LINK, caymanDate, money } from "../views/layout.js";

export const account = new Hono<AppEnv>();

// GET only shows confirmation, so email link scanners do not change preferences.
account.get("/unsubscribe", async c => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  const token = c.req.query("token") || "";
  const user = /^[A-Za-z0-9_-]{43}$/.test(token) ? await prisma.user.findUnique({ where: { marketingUnsubscribeToken: token } }) : null;
  if (!user) return c.html(<Layout title="Unsubscribe" area="account"><h1>Link unavailable</h1><p>You can change your marketing preference from your account.</p></Layout>, 400);
  return c.html(<Layout title="Unsubscribe" area="account"><h1>Unsubscribe from marketing emails</h1><p>Stop offers and news from Cayman Crane. You will still receive account and booking emails.</p><form method="post" action="/account/unsubscribe"><input type="hidden" name="token" value={token} /><button class="button primary" type="submit">Unsubscribe</button></form></Layout>);
});
account.post("/unsubscribe", async c => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  const body = await c.req.parseBody();
  const token = typeof body.token === "string" ? body.token : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return c.text("Invalid unsubscribe link.", 400);
  const result = await prisma.user.updateMany({ where: { marketingUnsubscribeToken: token }, data: { marketingOptIn: false, marketingOptInAt: null } });
  if (!result.count) return c.text("Invalid unsubscribe link.", 400);
  return c.html(<Layout title="Unsubscribed" area="account"><h1>You’re unsubscribed</h1><p>Offers and news have been switched off. You will still receive account and booking emails.</p></Layout>);
});

const loginByIp = createLimiter(20, 15 * 60_000);
const loginByEmail = createLimiter(10, 15 * 60_000);
const signupByIp = createLimiter(10, 60 * 60_000);
const forgotByIp = createLimiter(5, 15 * 60_000);
const confirmsByUser = createLimiter(5, 60 * 60_000);

export function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

// Shared by the customer and admin login forms.
export async function attemptLogin(c: Context<AppEnv>, emailInput: string, password: string): Promise<{ user: SessionUser } | { error: string }> {
  const email = normalizeEmail(emailInput);
  if (loginByIp(clientIp(c)) || loginByEmail(email)) {
    return { error: "Too many login attempts. Wait 15 minutes and try again." };
  }
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  if (!user) {
    await verifyAgainstDummy(password);
    return { error: "That email and password don't match an account." };
  }
  if (!(await verifyPassword(password, user.passwordHash))) {
    return { error: "That email and password don't match an account." };
  }
  // Only wrong guesses should count toward the limit.
  loginByEmail.reset(email);
  if(user.role==='CUSTOMER'&&user.emailVerifiedAt)await prisma.$transaction(tx=>claimGuestBookings(tx,user.id),{timeout:15000});
  await startSession(c, user.id);
  return { user };
}

type ProfileInput = { name: string; email: string; phone: string | null; billingAddress?: string | null; company: string | null; subCompanyId: number | null };

export function parseProfile(body: Record<string, unknown>): ProfileInput | { error: string; values: ProfileInput } {
  const values = {
    name: text(body.name),
    email: normalizeEmail(text(body.email)),
    phone: text(body.phone) || null,
    ...(body.billingAddress !== undefined ? {billingAddress: text(body.billingAddress) || null} : {}),
    company: text(body.company) || null,
    subCompanyId: text(body.subCompanyId) ? Number(text(body.subCompanyId)) : null,
  };
  if (values.subCompanyId !== null && (!Number.isSafeInteger(values.subCompanyId) || values.subCompanyId < 1)) return { error: "Select a valid sub-company.", values };
  if (!values.name || values.name.length > 120) return { error: "Enter your name.", values };
  if (!EMAIL_PATTERN.test(values.email) || values.email.length > 254) return { error: "Enter a valid email address.", values };
  if ((values.billingAddress?.length ?? 0) > 500) return { error: "Keep the billing address under 500 characters.", values };
  if ((values.phone?.length ?? 0) > 40) return { error: "That phone number is too long.", values };
  if ((values.company?.length ?? 0) > 120) return { error: "That company name is too long.", values };
  return values;
}

const NOTICES: Record<string, { tone: "success" | "info" | "error"; text: string }> = {
  "proof-uploaded": { tone: "success", text: "Your proof of payment was uploaded. Points remain pending until an admin checks and confirms payment." },
  "proof-invalid": { tone: "error", text: "Choose a JPEG, PNG, WebP image or PDF receipt to upload." },
  "proof-too-large": { tone: "error", text: "The receipt must be 5 MB or smaller. Choose a smaller file and try again." },
  "proof-limit": { tone: "error", text: "This booking already has 5 payment files. Contact Cayman Crane to send further documents." },
  "proof-confirm-email": { tone: "error", text: "Confirm your email address before uploading proof of payment." },
  welcome: { tone: "success", text: "Your account is ready. Every paid rental you book counts toward your rewards." },
  "email-confirmed": { tone: "success", text: "Thanks, your email is confirmed. You can book equipment now." },
  "email-changed": { tone: "info", text: "Your details are saved. We've sent a link to your new email address; confirm it before your next booking." },
  saved: { tone: "success", text: "Your details are saved." },
  "password-changed": { tone: "success", text: "Your password has been changed." },
  "password-reset": { tone: "success", text: "Your password has been reset and you're logged in." },
  "not-admin": { tone: "info", text: "That page is for Cayman Crane staff. Here's your account." },
};

// ---------- Log in / sign up ----------

type AuthState = {
  next: string;
  loginEmail?: string;
  loginError?: string;
  signup?: Partial<ProfileInput> & { marketing?: boolean };
  signupError?: string;
};

// Existing customers can change their marketing subscription in their profile.
const MarketingChoice: FC<{ checked?: boolean }> = ({ checked }) => (
  <label class="check">
    <input type="checkbox" name="marketing" checked={Boolean(checked)} />
    <span>Marketing emails (optional): email me offers and news from Cayman Crane. Unsubscribe at any time using the link in a marketing email or from your account.</span>
  </label>
);

// Emails a link that confirms the account's address; `next` is where the link leads afterwards.
async function sendConfirmEmail(c: Context, user: { id: number; email: string; name: string }, next: string): Promise<boolean> {
  const link = await createConfirmLink(c, user, next);
  return sendEmail({
    to: user.email,
    subject: "Confirm your email for Cayman Crane",
    text: [
      `Hi ${user.name.split(/\s+/)[0]},`,
      "",
      "Please confirm this is your email address so you can book equipment with Cayman Crane. Open this link (it works for 48 hours):",
      "",
      link,
      "",
      "If you didn't create a Cayman Crane account, you can ignore this email.",
      "",
      "Cayman Crane Company",
    ].join("\n"),
  });
}

const AuthPage: FC<AuthState> = ({ next, loginEmail, loginError, signup, signupError }) => (
  <Layout title="Log in or create an account" area="account">
    <div class="page-head">
      <p class="eyebrow">Cayman Crane Rewards</p>
      <h1>Your account</h1>
      <p class="lede">
        You need an account to book equipment. Once you're logged in you can see your rewards tier and booking history, and your discount is
        applied to equipment at checkout automatically.
      </p>
    </div>
    {next.startsWith("/rentals") ? (
      <Notice tone="info">
        Log in or create an account to send your booking request. Your cart is saved, and checkout opens again once you're in.{" "}
        <a class="text-link" href="#signup-title">
          New here? Create an account
        </a>
      </Notice>
    ) : null}
    <div class="grid-2">
      <section class="card" aria-labelledby="login-title">
        <h2 id="login-title">Log in</h2>
        <form class="form" method="post" action="/account/login">
          {loginError ? <Notice tone="error">{loginError}</Notice> : null}
          <input type="hidden" name="next" value={next} />
          <Field label="Email / username" name="email" type="email" value={loginEmail} required autocomplete="username" hint="Your email address is your username." />
          <Field label="Password" name="password" type="password" required autocomplete="current-password" />
          <div class="form-actions">
            <button class="button primary" type="submit">
              Log in
            </button>
            <a class="text-link" href="/account/forgot">
              Forgot username or password?
            </a>
          </div>
        </form>
      </section>
      <section class="card" aria-labelledby="signup-title">
        <h2 id="signup-title">Create an account</h2>
        <p class="muted">Confirm your email to activate your account. Earn one point for every CI$1 of paid rentals. Silver unlocks 5% off at CI$5,000.</p>
        <form class="form" method="post" action="/account/signup">
          {signupError ? <Notice tone="error">{signupError}</Notice> : null}
          <input type="hidden" name="next" value={next} />
          <Field label="Full name" name="name" value={signup?.name} required autocomplete="name" maxlength={120} />
          <Field label="Email" name="email" type="email" value={signup?.email} required autocomplete="email" maxlength={254} />
          <Field label="Phone" name="phone" type="tel" value={signup?.phone} required autocomplete="tel" maxlength={40} hint="Use your own phone number. Each number can be registered to one account only." />
          <Field label="Billing address" name="billingAddress" value={signup?.billingAddress} required autocomplete="billing street-address" maxlength={500} hint="Your personal or company billing address, saved for checkout and estimates." />
          <Field label="Company" name="company" value={signup?.company} autocomplete="organization" maxlength={120} hint="Use a matching work email for shared company rewards, or register a new company with this email as its only login. Email verification is required." />
          <input type="hidden" name="subCompanyId" value={signup?.subCompanyId ?? ""} /><script src="/company-signup.js" defer></script>
          <Field
            label="Password"
            name="password"
            type="password"
            required
            autocomplete="new-password"
            minlength={PASSWORD_MIN}
            hint={`At least ${PASSWORD_MIN} characters.`}
          />
          <p class="hint">Your free account includes Cayman Crane offers and news by email. Unsubscribe at any time using the link in a marketing email or from your account.</p>
          <div class="form-actions">
            <button class="button primary" type="submit">
              Send confirmation email
            </button>
          </div>
          <p class="hint flush">
            We keep your details to run your account and bookings. See our{" "}
            <a class="text-link" href="/privacy">
              privacy notice
            </a>
            .
          </p>
        </form>
      </section>
    </div>
  </Layout>
);

// Where to go after logging in when no page was asked for: admins to the admin area.
const homeFor = (user: SessionUser) => (user.role === "ADMIN" ? "/admin" : "/account/profile");

account.get("/", async c => {
  const next = safeNext(c.req.query("next"), "");
  const user = await currentUser(c);
  if (user) return c.redirect(next || homeFor(user));
  return c.html(<AuthPage next={next} />);
});

account.post("/login", async c => {
  const body = await c.req.parseBody();
  const next = safeNext(body.next, "");
  const email = text(body.email);
  const result = await attemptLogin(c, email, typeof body.password === "string" ? body.password : "");
  if ("error" in result) return c.html(<AuthPage next={next} loginEmail={email} loginError={result.error} />, 401);
  return c.redirect(mustConfirmEmail(result.user) ? `/account/verify${next ? `?next=${encodeURIComponent(next)}` : ""}` : next || homeFor(result.user));
});

account.get("/company-suggestion", async c => {
  const domain = companyEmailDomain(c.req.query("email") || "");
  c.header("Cache-Control", "private, no-store");
  if (!domain) return c.json({ eligible: true, mode: "single-email", company: null });
  const company = await prisma.company.findFirst({ where: { archivedAt: null, OR: [{ domain },{emailDomains:{some:{domain}}}, { subCompanies: { some: { domain } } }] }, include: { emailDomains:true,subCompanies: { orderBy: [{ group: "asc" }, { name: "asc" }] } } });
  return c.json({ eligible: true, domain, companyDomain: company?.emailDomains.some(d=>d.domain===domain)?domain:company?.domain ?? domain, company: company?.name ?? null, requiresSubCompany: company?.poolSubcompanyRewards === false && Boolean(company.subCompanies.length), subCompanies: company?.subCompanies.filter(sub => domain === company.domain || company.emailDomains.some(d=>d.domain===domain) || domain === sub.domain).map(sub => ({ id: sub.id, name: sub.name, group: sub.group })) ?? [], suggestion: domain.split('.')[0].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) });
});

account.get("/company-search", async c => {
  c.header("Cache-Control", "private, no-store");
  const q=(c.req.query("q")||"").trim().slice(0,120),email=(c.req.query("email")||"").trim().toLowerCase(),domain=companyEmailDomain(email);
  if(q.length<2)return c.json({companies:[]});
  const companies=await prisma.company.findMany({where:{archivedAt:null,AND:[{OR:[{name:{contains:q,mode:"insensitive"}},{nameKey:{in:companyNameKeys(q)}}]},{OR:[{domain:null,ownerEmail:null,emailDomains:{none:{}}},...(EMAIL_PATTERN.test(email)?[{ownerEmail:email}]:[]),...(domain?[{domain},{emailDomains:{some:{domain}}},{subCompanies:{some:{domain}}}]:[])]}]},select:{name:true,domain:true,emailDomains:{select:{domain:true}}},orderBy:{name:"asc"},take:12});
  return c.json({companies:companies.map(co=>({name:co.name,domain:co.domain||co.emailDomains[0]?.domain||null}))});
});

account.post("/signup", async c => {
  const body = await c.req.parseBody();
  const next = safeNext(body.next, "");
  const profile = parseProfile(body);
  const password = typeof body.password === "string" ? body.password : "";
  const marketing = true;
  const fail = (error: string, values: Partial<ProfileInput>, status: 400 | 409 | 429 = 400) =>
    c.html(<AuthPage next={next} signup={{ ...values, marketing }} signupError={error} />, status);

  if (signupByIp(clientIp(c))) return fail("Too many new accounts from this connection. Try again later.", { name: text(body.name), email: text(body.email) }, 429);
  if ("error" in profile) return fail(profile.error, profile.values);
  if (!profile.phone) return fail("Enter your phone number so we can reach you about bookings.", profile);
  if (!profile.billingAddress) return fail("Enter your billing address for estimates and invoices.", profile);
  const problem = passwordProblem(password);
  if (problem) return fail(problem, profile);
  if (await prisma.user.findUnique({ where: { email: profile.email } })) {
    return fail("This email has already been submitted. Confirm your email first, or sign in to resend the confirmation link. Verified customers can use account recovery.", profile, 409);
  }

  const companyIssue = await validateCompany(profile.email, profile.company, profile.subCompanyId);
  if (companyIssue) return fail(companyIssue, profile);
  const phoneIssue = await phoneProblem(profile.phone);
  if (phoneIssue) return fail(phoneIssue, profile, 409);
  const passwordHash = await hashPassword(password);
  let user;
  try { user = await prisma.$transaction(async tx => {
    const created = await tx.user.create({ data: { ...profile, ...marketingChange(false, marketing), passwordHash } });
    return created;
  }); } catch (error) {
    if (phoneConflict(error)) return fail("This phone number is already registered. Use your existing account.", profile, 409);
    if (String(error).includes("Unique constraint")) return fail("This email is already registered. Log in or use account recovery.", profile, 409);
    throw error;
  }
  await startSession(c, user.id);
  if (mustConfirmEmail(user)) {
    const sent = await sendConfirmEmail(c, user, next);
    return c.redirect(`/account/verify?${next ? `next=${encodeURIComponent(next)}&` : ""}${sent ? "" : "notice=send-failed"}`.replace(/[?&]$/, ""));
  }
  return c.redirect(next || "/account/profile?notice=welcome");
});

account.post("/logout", async c => {
  const body = await c.req.parseBody();
  await endSession(c);
  return c.redirect(safeNext(body.next, "/rentals"));
});

// ---------- Profile ----------

const RewardsCard: FC<{ rewards: Rewards; brand: RewardsBrand|null; pending: {points:number;unpricedCount:number} }> = ({ rewards,brand,pending }) => (
  <section class="card rewards-card" aria-labelledby="rewards-title">
    {brand ? <div class="company-rewards-brand"><span class="company-rewards-logo">{brand.logoUrl?<img src={brand.logoUrl} alt={`${brand.name} logo`} width="220" height="100" />:<span class="company-rewards-initials" aria-hidden="true">{brand.initials}</span>}</span><div><p class="company-rewards-name">{brand.name}</p>{brand.parentName?<small>{brand.parentName}</small>:null}<small>Company rewards membership</small></div></div>:null}
    <p class="eyebrow" id="rewards-title">
      Rewards tier
    </p>
    <div class={`tier-name tier-${rewards.tier.toLowerCase()}`}>{rewards.tier}</div>
    <p class="progress-label">
      {rewards.discountPercent ? `${rewards.discountPercent}% off all invoice items rentals at checkout` : "Your discount starts at Silver"}
    </p>
    <div class="rewards-stats">
      <div>
        <b>{rewards.points.toLocaleString("en-US")}</b>
        <small>earned points</small>
      </div>
      <div>
        <b>{money(rewards.spendCents)}</b>
        <small>paid rentals</small>
      </div>
    </div>
    <p class="booking-meta"><b>{pending.points.toLocaleString("en-US")} pending points</b>{pending.unpricedCount ? ` · ${pending.unpricedCount} booking(s) awaiting a final estimate` : ""}<br/>Pending points do not unlock discount tiers. Payment or uploaded proof must be checked and confirmed by an admin first.</p>
    {rewards.nextTier ? (
      <>
        <div class="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={rewards.progressPercent} aria-label={`Progress to ${rewards.nextTier}`}>
          <span style={`width:${rewards.progressPercent}%`}></span>
        </div>
        <p class="progress-label">
          {Math.ceil(rewards.amountToNextCents / 100).toLocaleString("en-US")} points until {rewards.nextTier}
        </p>
      </>
    ) : (
      <p class="progress-label">You've reached the highest tier.</p>
    )}
    <ol class="tier-ladder">
      {TIERS.map(t => (
        <li aria-current={t.name === rewards.tier ? "true" : undefined}>
          <b>{t.name}</b>
          {t.discountPercent ? `${t.discountPercent}% off · ${money(t.minCents)}` : "Starting tier"}
        </li>
      ))}
    </ol>
  </section>
);

type ProfileState = {
  notice?: string;
  detailsError?: string;
  detailsValues?: Partial<ProfileInput>;
  passwordError?: string;
};

async function renderProfile(c: Context<AppEnv>, user: SessionUser, state: ProfileState, status: 200 | 400 | 401 | 409 = 200) {
  const [rewards, bookings,brand,pendingRewards] = await Promise.all([
    rewardsForUser(user.id),
    prisma.booking.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 50, include: { finalInvoices:{where:{emailSentAt:{not:null}},select:{id:true},orderBy:{id:"desc"},take:1}, estimate: { select: estimateMetadata }, paymentProofs: { select: paymentProofMetadata, orderBy: { createdAt: "desc" } }, paymentReceipts:{where:{supersededAt:null},select:{id:true},take:1} } }),
    rewardsBrand(user.id),
    pendingRewardsForUser(user.id),
  ]);
  const notice = state.notice ? NOTICES[state.notice] : undefined;
  const membership = await prisma.user.findUnique({ where: { id: user.id }, select: { createdAt: true, subCompanyId: true, subCompany: { select: { name: true } } } });
  const details = state.detailsValues ?? { ...user, subCompanyId: membership?.subCompanyId ?? null };
  const companyId = await verifiedCompanyId(user.id);
  const firstName = user.name.split(/\s+/)[0];

  return c.html(
    <Layout title="Your account" area="account" user={user}>
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      {mustConfirmEmail(user) ? <ConfirmReminder email={user.email} next="" /> : null}
      <section class="page-head account-welcome" aria-labelledby="welcome-title">
        <p class="eyebrow">Your account</p>
        <h1 id="welcome-title">Welcome back, {firstName}</h1>
        <p class="member-profile-name">{user.name}{user.company?` (${user.company})`:''}</p>
        {membership?<p class="member-since"><time dateTime={membership.createdAt.toISOString()}>Member since {memberSinceDate(membership.createdAt)}</time></p>:null}
      </section>
      <div class="grid-2">
        <div class="stack">
          <>{companyId ? <p class="hint">Company loyalty: {user.company}{membership?.subCompany ? ` / ${membership.subCompany.name}` : ""}. {membership?.subCompany ? "Staff in your sub-company share its rewards. Points stay separate from other departments." : "Company rewards are linked to your verified login. Registered work-domain companies can share points across staff."}</p> : null}<RewardsCard rewards={rewards} brand={brand} pending={pendingRewards} /></>
          <a class="button primary" href="/rentals#catalog">
            Browse equipment
          </a>
        </div>
        <section class="card" aria-labelledby="bookings-title">
          <div class="card-head">
            <h2 id="bookings-title">Your bookings</h2>
            <span class="muted">{bookings.length ? `${bookings.length} total` : null}</span>
          </div>
          {bookings.length ? (
            <ul class="booking-list">
              {bookings.map(b => (
                <li id={`booking-${b.id}`}>
                  <div class="booking-row">
                    <div>
                      <b>{bookingRef(b.id)}</b> <span class="muted">· {caymanDate(b.createdAt, false)}</span>
                    </div>
                    <StatusBadge status={b.status} audience="customer" />
                  </div>
                  {b.discountPercent || b.amountPaidCents ? (
                    <p class="booking-meta">
                      {b.discountPercent ? `${b.rewardTier} discount (${b.discountPercent}%)` : null}
                      {b.discountPercent && b.amountPaidCents ? " · " : null}
                      {b.amountPaidCents ? `Paid ${money(b.amountPaidCents)}` : null}
                    </p>
                  ) : null}
                  {['PENDING','APPROVED'].includes(b.status) ? <p class="booking-meta"><b>{pendingBookingPoints(b) === null ? 'Pending points: to be confirmed' : `${pendingBookingPoints(b)!.toLocaleString('en-US')} pending points`}</b><br/>{b.paymentProofs.length ? 'Proof received — awaiting admin payment confirmation.' : 'Awaiting payment or proof of payment and admin confirmation.'} Points unlock tiers only after payment is confirmed.</p> : b.status === 'PAID' ? <p class="booking-meta">Payment confirmed · {Math.floor((b.amountPaidCents ?? 0)/100).toLocaleString('en-US')} earned points</p> : null}
                  {b.finalInvoices.length?<p class="booking-meta"><a class="text-link" href={`/account/bookings/${b.id}/invoices/${b.finalInvoices[0].id}.pdf`}>Download invoice (PDF)</a></p>:null}
                  {b.status==='PAID'&&b.paymentReceipts.length?<p class="booking-meta"><a class="text-link" href={`/account/bookings/${b.id}/receipt.pdf`}>Download paid receipt (PDF)</a></p>:null}
                  {b.estimate ? <p class="booking-meta"><a class="text-link" href={b.estimate.numberPending?"/account/profile":`/account/bookings/${b.id}/estimate.pdf`}>{b.estimate.numberPending?"Estimate being prepared — booking saved":`Download ${b.estimate.legacyNumber!==null?"legacy estimate":"estimate"} #${documentNumber(b.estimate)} (PDF)`}</a></p> : null}
                  <details>
                    <summary>View request</summary>
                    <pre class="request">{b.requestText}</pre>
                  </details>
                  <details class="payment-proof-details" open={c.req.query("notice")?.startsWith("proof-") && c.req.query("booking") === String(b.id) ? true : undefined}>
                    <summary>{b.paymentProofs.length ? `Proof of payment · ${b.paymentProofs.length} file${b.paymentProofs.length === 1 ? "" : "s"}` : "Upload proof of payment"}</summary>
                    <PaymentProofSection bookingId={b.id} proofs={b.paymentProofs} customer />
                  </details>
                </li>
              ))}
            </ul>
          ) : (
            <div class="empty">
              <p>No bookings yet. Requests you send while logged in will show up here.</p>
              <a class="text-link" href="/rentals#catalog">
                Browse equipment
              </a>
            </div>
          )}
        </section>
      </div>
      <div class="grid-2 mt-4">
        <section class="card" aria-labelledby="details-title">
          <h2 id="details-title">Your details</h2>
          <p class="muted">We use these to fill in your booking requests.</p>
          <form class="form" method="post" action="/account/profile">
            {state.detailsError ? <Notice tone="error">{state.detailsError}</Notice> : null}
            <Field label="Full name" name="name" value={details.name} required autocomplete="name" maxlength={120} />
            <Field label="Email" name="email" type="email" value={details.email} required autocomplete="email" maxlength={254} />
            <Field label="Phone" name="phone" type="tel" value={details.phone} autocomplete="tel" maxlength={40} />
            <Field label="Billing address" name="billingAddress" value={details.billingAddress} autocomplete="billing street-address" maxlength={500} hint="Saved for checkout and estimates." />
            <Field label="Company" name="company" value={details.company} autocomplete="organization" maxlength={120} hint="Select a matching work-domain company, or register a new company limited to this email login. Verify your email to activate rewards." />
            <input type="hidden" name="subCompanyId" value={details.subCompanyId ?? ""} /><script src="/company-signup.js" defer></script>
            <MarketingChoice checked={user.marketingOptIn} />
            <div class="form-actions">
              <button class="button secondary" type="submit">
                Save details
              </button>
            </div>
          </form>
        </section>
        <section class="card" aria-labelledby="password-title">
          <h2 id="password-title">Change password</h2>
          <form class="form" method="post" action="/account/password">
            {state.passwordError ? <Notice tone="error">{state.passwordError}</Notice> : null}
            <Field label="Current password" name="current" type="password" required autocomplete="current-password" />
            <Field
              label="New password"
              name="password"
              type="password"
              required
              autocomplete="new-password"
              minlength={PASSWORD_MIN}
              hint={`At least ${PASSWORD_MIN} characters. Changing it logs you out on other devices.`}
            />
            <div class="form-actions">
              <button class="button secondary" type="submit">
                Change password
              </button>
            </div>
          </form>
        </section>
      </div>
    </Layout>,
    status,
  );
}

account.get("/profile", requireCustomer, async c => {
  return renderProfile(c, (await currentUser(c))!, { notice: c.req.query("notice") });
});

account.post("/profile", requireCustomer, async c => {
  const user = (await currentUser(c))!;
  const body = await c.req.parseBody();
  const profile = parseProfile(body);
  if ("error" in profile) return renderProfile(c, user, { detailsError: profile.error, detailsValues: profile.values }, 400);
  const companyIssue = await validateCompany(profile.email, profile.company, profile.subCompanyId);
  if (companyIssue) return renderProfile(c, user, { detailsError: companyIssue, detailsValues: profile }, 400);
  const emailChanged = profile.email !== user.email;
  if (emailChanged && (await prisma.user.findUnique({ where: { email: profile.email } }))) {
    return renderProfile(c, user, { detailsError: "Another account already uses that email.", detailsValues: profile }, 409);
  }
  const phoneIssue = await phoneProblem(profile.phone, user.id);
  if (phoneIssue) return renderProfile(c, user, {detailsError:phoneIssue,detailsValues:profile},409);
  // A new address has to be confirmed again before account access.
  let updated;
  try { updated = await prisma.user.update({
    where: { id: user.id },
    data: { ...profile, companyAccountId: null, ...marketingChange(user.marketingOptIn, body.marketing === "on"), ...(emailChanged ? { emailVerifiedAt: null } : {}) },
  }); } catch (error) {
    if (phoneConflict(error)) return renderProfile(c,user,{detailsError:"This phone number is already registered. Use your existing account.",detailsValues:profile},409);
    throw error;
  }
  await syncCompanyMembership(updated.id);
  await markCustomerForQuickBooks(updated.id);
  if (emailChanged && mustConfirmEmail(updated)) {
    await sendConfirmEmail(c, updated, "");
    return c.redirect("/account/profile?notice=email-changed");
  }
  return c.redirect("/account/profile?notice=saved");
});

account.post("/password", requireCustomer, async c => {
  const user = (await currentUser(c))!;
  const body = await c.req.parseBody();
  const current = typeof body.current === "string" ? body.current : "";
  const password = typeof body.password === "string" ? body.password : "";
  const record = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await verifyPassword(current, record.passwordHash))) {
    return renderProfile(c, user, { passwordError: "Your current password isn't right." }, 401);
  }
  const problem = passwordProblem(password);
  if (problem) return renderProfile(c, user, { passwordError: problem }, 400);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password) } });
  await endAllSessions(user.id);
  await startSession(c, user.id);
  return c.redirect("/account/profile?notice=password-changed");
});

// ---------- Email confirmation ----------

const CONFIRM_NOTICES: Record<string, { tone: "success" | "error" | "info"; text: string }> = {
  resent: { tone: "success", text: "We've sent you a new link." },
  "send-failed": { tone: "error", text: "The email didn't send. Try again in a minute, or call us." },
  "too-many": { tone: "error", text: "We've sent several links already. Check your spam folder, or try again in an hour." },
};

const ResendForm: FC<{ next: string; label: string }> = ({ next, label }) => (
  <form method="post" action="/account/verify/resend">
    <input type="hidden" name="next" value={next} />
    <button class="button secondary small" type="submit">
      {label}
    </button>
  </form>
);

const ConfirmReminder: FC<{ email: string; next: string }> = ({ email, next }) => (
  <Notice tone="info">
    <p>Confirm your email address to book equipment. We sent a link to {email}.</p>
    <ResendForm next={next} label="Send a new link" />
  </Notice>
);

const CheckEmailPage: FC<{ user: SessionUser; next: string; notice?: string }> = ({ user, next, notice }) => {
  const shown = notice ? CONFIRM_NOTICES[notice] : undefined;
  return (
    <Layout title="Confirm your email" area="account">
      <div class="narrow">
        <div class="page-head">
          <p class="eyebrow">One more step</p>
          <h1>Confirm your email</h1>
        </div>
        <section class="card stack">
          {shown ? <Notice tone={shown.tone}>{shown.text}</Notice> : null}
          <p>
            Check the inbox for <b>{user.email}</b>. Your registration is pending. You cannot log in to your account or book until you confirm this email address.
            {next.startsWith("/rentals") ? " Your cart is saved, and checkout opens again when you click the link on this device." : null}
          </p>
          <p class="muted">The link works for 48 hours. Can't find it? Check your spam or junk folder.</p>
          <div class="actions-row">
            <ResendForm next={next} label="Send a new link" />
            <a class="text-link" href={PHONE_LINK}>
              Wrong email? Contact us to correct your pending registration
            </a>
          </div>
        </section>
      </div>
    </Layout>
  );
};

const ConfirmResultPage: FC<{ ok: boolean; next: string; signedIn: boolean }> = ({ ok, next, signedIn }) => (
  <Layout title={ok ? "Email confirmed" : "Link expired"} area="account">
    <div class="narrow">
      <div class="page-head">
        <p class="eyebrow">Your account</p>
        <h1>{ok ? "Email confirmed" : "This link has expired"}</h1>
      </div>
      <section class="card stack">
        {ok ? (
          <>
            <p>Thanks, your email address is confirmed. Log in to book equipment.</p>
            <a class="button primary" href={`/account${next ? `?next=${encodeURIComponent(next)}` : ""}`}>
              Log in
            </a>
          </>
        ) : (
          <>
            <p>This confirmation link has expired, has already been used, or was for an email address the account no longer uses.</p>
            {signedIn ? (
              <ResendForm next={next} label="Send a new link" />
            ) : (
              <a class="button primary" href={`/account?next=${encodeURIComponent("/account/verify")}`}>
                Log in to get a new link
              </a>
            )}
          </>
        )}
      </section>
    </div>
  </Layout>
);

account.get("/verify", async c => {
  const token = c.req.query("token");
  const next = safeNext(c.req.query("next"), "");
  const user = await currentUser(c);
  if (token) {
    const userId = await useConfirmLink(token);
    if (userId === null) return c.html(<ConfirmResultPage ok={false} next={next} signedIn={Boolean(user)} />, 400);
    // Opened in the browser they're logged in on: straight back to what they were doing.
    if (user?.id === userId) return c.redirect(next || "/account/profile?notice=email-confirmed");
    return c.html(<ConfirmResultPage ok next={next} signedIn={false} />);
  }
  const here = `/account/verify${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  if (!user) return c.redirect(`/account?next=${encodeURIComponent(here)}`);
  if (!mustConfirmEmail(user)) return c.redirect(next || "/account/profile");
  return c.html(<CheckEmailPage user={user} next={next} notice={c.req.query("notice")} />);
});

account.post("/verify/resend", requireCustomer, async c => {
  const user = (await currentUser(c))!;
  const next = safeNext((await c.req.parseBody()).next, "");
  if (!mustConfirmEmail(user)) return c.redirect(next || "/account/profile");
  const back = (notice: string) => c.redirect(`/account/verify?notice=${notice}${next ? `&next=${encodeURIComponent(next)}` : ""}`);
  if (confirmsByUser(String(user.id))) return back("too-many");
  return back((await sendConfirmEmail(c, user, next)) ? "resent" : "send-failed");
});

// ---------- Password reset ----------

const ForgotPage: FC<{ sent?: boolean; error?: string }> = ({ sent, error }) => (
  <Layout title="Recover your account" area="account">
    <div class="narrow">
      <div class="page-head">
        <p class="eyebrow">Your account</p>
        <h1>Forgot username or password?</h1>
      </div>
      <section class="card">
        {!customerEmailsEnabled() ? (
          <Notice tone="error">Account recovery email is temporarily unavailable. Please try again later. Passwords can only be reset using the private link sent to your account email.</Notice>
        ) : sent ? (
          <Notice tone="success">
            <p>If there’s an account for that email, a recovery email will be sent with your username and a password-reset link. The link works for one hour.</p>
            <p>Nothing arrived? Check your spam folder, or call {PHONE_DISPLAY}.</p>
          </Notice>
        ) : (
          <form class="form flush" method="post" action="/account/forgot">
            {error ? <Notice tone="error">{error}</Notice> : null}
            <p class="muted flush">Your email address is your username. Enter it below to receive a username reminder and a link to choose a new password. If you have forgotten which email you used, check your previous Cayman Crane booking emails.</p>
            <Field label="Email" name="email" type="email" required autocomplete="email" />
            <div class="form-actions">
              <button class="button primary" type="submit">
                Email account recovery link
              </button>
              <a class="text-link" href="/account">
                Back to log in
              </a>
            </div>
          </form>
        )}
      </section>
    </div>
  </Layout>
);

account.get("/forgot", c => c.html(<ForgotPage />));

account.post("/forgot", async c => {
  if (!customerEmailsEnabled()) return c.html(<ForgotPage />);
  if (forgotByIp(clientIp(c))) return c.html(<ForgotPage error="Too many requests. Wait 15 minutes and try again." />, 429);
  const email = normalizeEmail(text((await c.req.parseBody()).email));
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  if (user && !mustConfirmEmail(user)) {
    const link = await createResetLink(c, user.id, 1);
    await sendEmail({
      to: user.email,
      subject: "Your Cayman Crane username and password recovery",
      text: [
        `Hi ${user.name.split(/\s+/)[0]},`,
        "",
        `Your username (login email): ${user.email}`,
        "Use this private link to choose a new password for your Cayman Crane account. It works for one hour and can only be used once.",
        "",
        link,
        "",
        "If you didn't ask for this, you can ignore this email and your password stays the same.",
        "",
        "Cayman Crane Company",
      ].join("\n"),
    });
  }
  // Same response either way, so this page can't be used to check who has an account.
  return c.html(<ForgotPage sent />);
});

const ResetPage: FC<{ token?: string; error?: string; invalid?: boolean }> = ({ token, error, invalid }) => (
  <Layout title="Choose a new password" area="account">
    <div class="narrow">
      <div class="page-head">
        <p class="eyebrow">Your account</p>
        <h1>Choose a new password</h1>
      </div>
      <section class="card">
        {invalid ? (
          <>
            <Notice tone="error">This reset link has expired or has already been used.</Notice>
            <a class="text-link" href="/account/forgot">
              Get a new link
            </a>
          </>
        ) : (
          <form class="form flush" method="post" action="/account/reset">
            {error ? <Notice tone="error">{error}</Notice> : null}
            <input type="hidden" name="token" value={token} />
            <Field
              label="New password"
              name="password"
              type="password"
              required
              autocomplete="new-password"
              minlength={PASSWORD_MIN}
              hint={`At least ${PASSWORD_MIN} characters.`}
            />
            <div class="form-actions">
              <button class="button primary" type="submit">
                Save new password
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  </Layout>
);

account.get("/reset", async c => {
  const token = c.req.query("token") ?? "";
  if (!(await findValidReset(token))) return c.html(<ResetPage invalid />, 400);
  return c.html(<ResetPage token={token} />);
});

account.post("/reset", async c => {
  const body = await c.req.parseBody();
  const token = text(body.token);
  const password = typeof body.password === "string" ? body.password : "";
  const reset = await findValidReset(token);
  if (!reset) return c.html(<ResetPage invalid />, 400);
  const problem = passwordProblem(password);
  if (problem) return c.html(<ResetPage token={token} error={problem} />, 400);

  const passwordHash = await hashPassword(password);
  const changed = await prisma.$transaction(async tx => {
    const claimed = await tx.passwordReset.updateMany({ where: { id: reset.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) return false;
    await tx.user.update({ where: { id: reset.userId }, data: { passwordHash } });
    await tx.passwordReset.updateMany({ where: { userId: reset.userId, usedAt: null }, data: { usedAt: new Date() } });
    await tx.session.deleteMany({ where: { userId: reset.userId } });
    return true;
  });
  if (!changed) return c.html(<ResetPage invalid />, 400);
  await startSession(c, reset.userId);
  return c.redirect("/account/profile?notice=password-reset");
});
