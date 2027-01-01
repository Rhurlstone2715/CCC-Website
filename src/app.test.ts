// Integration tests against a real Postgres test database.
// Run with `npm test`; needs TEST_DATABASE_URL (see .env.example).
// test-env must stay the first import: it points Prisma at the test database.
import "./test-env.js";
import{collectCustomers,customerProfile}from'./quickbooks-people.js';
import{markCustomerForQuickBooks}from'./quickbooks-customer-ready.js';
import{loyaltyItems}from'./quickbooks-loyalty.js';
import{correctParagonEstimateNumber,ESTIMATE_REPAIR_KEY}from'./estimate-number-correction.js';
import{collectPayments,paymentRequest,paymentResponse,makePaymentSnapshot,paymentAddXml}from'./quickbooks-payments.js';
import{xml as qbXml,parseXml as qbParse,digest as qbDigest,collectDocuments as qbCollect}from'./quickbooks.js';
import{queueFinalInvoice,deliverFinalInvoiceEmails,backfillInvoiceWatermarks,invoiceWideDiscount}from'./final-invoices.js';

import * as webPush from "web-push";
import { deliverAdminPushNotifications, queueAdminSignupNotices } from "./admin-push.js";
import { inventoryNow } from "./availability.js";
import { deliverEstimateEmails, renderEstimatePdf, estimateSnapshot, createBookingEstimate, type EstimateSnapshot } from "./estimates.js";
import {deliverReceiptEmails,queuePaidReceipt,refreshPaidDocumentBalances} from "./receipts.js";
import {areaEta,enRouteText,notifyEnRoute} from './en-route.js';
import {runRentalReminders} from "./rental-reminders.js";
import {brandedEmailHtml,sendEmail} from "./email.js";
import {correctJRDocuments} from "./booking-document-correction.js";
import {runBookingTransportRepair} from "./booking-transport-repair.js";
import { PDFDocument } from "pdf-lib";

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { app } from "./app.js";
import { hashPassword, safeNext, verifyPassword } from "./auth.js";
import { parseBooking, parseDetails } from "./bookings.js";
import { buildCatalog, ensureCatalogSeeded, priceItems, setProblem } from "./catalog.js";
import { prisma } from "./db.js";
import { deliverAccountEmails, queueWelcomeEmail } from "./account-emails.js";
import { companyEmailDomain, syncCompanyMembership } from "./companies.js";
import { pendingRewardsForUser, pendingBookingPoints, rewardsForUser, rewardsForSpend } from "./rewards.js";
import {memberSinceDate} from "./views/layout.js";
import { csvCell } from "./routes/admin.js";
import { parseAmount } from "./views/admin-page.js";
import { readFileSync,appendFileSync } from "node:fs";

const TEST_DB = process.env.TEST_DATABASE_URL;

after(() => prisma.$disconnect());

// No database needed: unknown routes fall through to app.notFound.
describe("not found page", () => {
  test("unknown public pages get the hook 404 page", async () => {
    const res = await app.request("/this-page-does-not-exist", { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type")!, /text\/html/);
    assert.match(res.headers.get("x-robots-tag")!, /noindex/);
    const html = await res.text();
    assert.match(html, /Page not found/);
    assert.match(html, /lifted out of reach/);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.match(html, /href="\/404\.css"/);
    assert.ok(!html.includes("404-preview"));
    assert.equal((await app.request("/no-accept-header")).status, 404);
  });
  test("unknown API routes and JSON requests stay JSON", async () => {
    for (const [path, headers] of [["/api/this-does-not-exist", {}], ["/api/this-does-not-exist", { accept: "text/html" }], ["/somewhere-else", { accept: "application/json" }]] as const) {
      const res = await app.request(path, { headers });
      assert.equal(res.status, 404);
      assert.match(res.headers.get("content-type")!, /application\/json/);
      assert.match(res.headers.get("x-robots-tag")!, /noindex/);
      assert.deepEqual(await res.json(), { error: "Not found" });
    }
  });
  test("trailing slash on an unknown page still redirects", async () => {
    const res = await app.request("/this-page-does-not-exist/");
    assert.equal(res.status, 301);
    assert.equal(res.headers.get("location"), "/this-page-does-not-exist");
  });
});

describe("rewards tiers", () => {
  test("thresholds match the advertised tiers", () => {
    assert.deepEqual(
      [0, 4_999_99, 5_000_00, 14_999_99, 15_000_00, 25_000_00, 90_000_00].map(cents => {
        const r = rewardsForSpend(cents);
        return [r.tier, r.discountPercent];
      }),
      [
        ["Member", 0],
        ["Member", 0],
        ["Silver", 5],
        ["Silver", 5],
        ["Gold", 10],
        ["Platinum", 15],
        ["Platinum", 15],
      ],
    );
  });

  test("progress and points", () => {
    const r = rewardsForSpend(10_000_00);
    assert.equal(r.nextTier, "Gold");
    assert.equal(r.amountToNextCents, 5_000_00);
    assert.equal(r.progressPercent, 50);
    assert.equal(r.points, 10_000);
    const top = rewardsForSpend(30_000_00);
    assert.equal(top.nextTier, null);
    assert.equal(top.amountToNextCents, 0);
  });
});

describe("passwords and redirects", () => {
  test("member since dates use Cayman time and correct ordinal day suffixes",()=>{
    for(const [day,suffix]of [[1,'st'],[2,'nd'],[3,'rd'],[5,'th'],[11,'th'],[12,'th'],[13,'th'],[21,'st'],[22,'nd'],[23,'rd'],[30,'th']] as const)assert.equal(memberSinceDate(new Date(`2026-09-${String(day).padStart(2,'0')}T17:00:00Z`)),`${day}${suffix} September 2026`);
    assert.equal(memberSinceDate(new Date('2026-09-06T01:00:00Z')),'5th September 2026');
  });
  test("hash round trip", async () => {
    const hash = await hashPassword("correct horse");
    assert.match(hash, /^scrypt\$/);
    assert.equal(await verifyPassword("correct horse", hash), true);
    assert.equal(await verifyPassword("wrong horse", hash), false);
  });

  test("csv cells are quoted and formulas neutralised", () => {
    assert.equal(csvCell('He said "hi"'), '"He said ""hi"""');
    assert.equal(csvCell("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
    assert.equal(csvCell("+1 345 555 0100"), `"'+1 345 555 0100"`);
    assert.equal(csvCell(12.5), "12.5");
    assert.equal(csvCell(null), "");
  });

  test("new checkout requests accept Grand Cayman areas only", () => {
    const valid={customerName:"Test",customerEmail:"test@example.com",requestText:"Rental",termsText:"Terms",signature:"Test",initials:"T",agreement:true,paymentAck:true};
    for(const area of ["George Town","7 Mile Beach","West Bay","Red Bay","Prospect","Spotts","Savannah","Bodden Town","East End","North Side"])assert.equal("error" in parseBooking({...valid,details:{area}}),false);
    for(const area of ["Other","Cayman Brac","Little Cayman","Other / Cayman Brac / Little Cayman"])assert.equal("error" in parseBooking({...valid,details:{area}}),true);
    assert.equal("error" in parseBooking({...valid,details:{rentalCollection:"pickup"}}),false);
  });

  test("checkout accepts whole-hour start times and rejects minutes or invalid hours", () => {
    const valid={customerName:"Test",customerEmail:"test@example.com",requestText:"Rental",termsText:"Terms",signature:"Test",initials:"T",agreement:true,paymentAck:true};
    for(let h=0;h<24;h++) assert.equal("error" in parseBooking({...valid,details:{startTime:`${String(h).padStart(2,"0")}:00`}}),false);
    for(const startTime of ["08:30","08:01","24:00","99:00","8:00","08:00:00",123]) assert.equal("error" in parseBooking({...valid,details:{startTime}}),true);
  });

  test("booking details drop anything malformed", () => {
    const d = parseDetails({
      phone: "345 555 0100",
      startDate: "2030-02-30",
      startTime: "8am",
      items: [{ id: "rt40", term: "hourly", qty: 4 }, { id: "x", term: "yearly", qty: 1 }, { id: "y", term: "daily", qty: -1 }, "junk"],
    });
    assert.equal(d.phone, "345 555 0100");
    assert.equal(d.startDate, null);
    assert.equal(d.startTime, null);
    assert.deepEqual(d.items, [{ id: "rt40", term: "hourly", qty: 4 }]);
  });

  test("vibrator motors are rented as sets of motor, shaft and head", () => {
    const products = [
      { id: "motor", name: "Vibrator Motor", hidden: false, addOns: ["shaft14", "shaft20", "head1", "head2", "strap"], setPart: null },
      { id: "shaft14", name: "14 ft shaft", hidden: false, addOns: [], setPart: "Shaft" },
      { id: "shaft20", name: "20 ft shaft", hidden: false, addOns: [], setPart: "Shaft" },
      { id: "head1", name: "Head 1", hidden: false, addOns: [], setPart: "Head" },
      { id: "head2", name: "Head 2", hidden: false, addOns: [], setPart: "Head" },
      { id: "strap", name: "Strap", hidden: false, addOns: [], setPart: null },
      { id: "loose", name: "Unoffered part", hidden: false, addOns: [], setPart: "Head" },
    ];
    const line = (id: string, qty = 1, term = "daily") => ({ id, term, qty });
    assert.equal(setProblem([line("motor"), line("shaft14"), line("head1")], products), null);
    assert.equal(setProblem([line("motor", 2), line("shaft14"), line("shaft20"), line("head2", 2), line("strap")], products), null);
    assert.match(setProblem([line("motor")], products)!, /Vibrator Motor has to be rented as a set, with one shaft and one head/);
    assert.ok(setProblem([line("shaft14")], products), "a part on its own");
    assert.ok(setProblem([line("motor", 2), line("shaft14"), line("head1")], products), "two motors, one set of parts");
    assert.ok(setProblem([line("motor", 1, "weekly"), line("shaft14"), line("head1")], products), "parts on a different term");
    assert.equal(setProblem([line("loose")], products), null, "a part nothing offers is an ordinary item");
  });

  test("safeNext only allows local paths", () => {
    assert.equal(safeNext("/rentals", "/x"), "/rentals");
    assert.equal(safeNext("//evil.example", "/x"), "/x");
    assert.equal(safeNext("https://evil.example", "/x"), "/x");
    assert.equal(safeNext("/\\evil.example", "/x"), "/x");
  });
});

describe("site", { skip: TEST_DB ? false : "TEST_DATABASE_URL not set" }, () => {
  const realFetch = globalThis.fetch;

  before(() => {
    execSync("npx prisma migrate deploy", { env: process.env, stdio: "pipe" });
  });

  beforeEach(async () => {
    signupPhone=100;
    await prisma.$executeRawUnsafe('TRUNCATE "EstimateNumberRepair", "QuickBooksTicket", "QuickBooksExport", "QuickBooksConnection", "TrafficSeen", "TrafficMetric", "CompanyLogo", "AccountEmail", "Booking", "Session", "PasswordReset", "EmailVerification", "User", "Company", "Product", "RiggingOption", "Upload" RESTART IDENTITY CASCADE');
    await ensureCatalogSeeded();
    await prisma.invoiceCounter.updateMany({data:{lastNumber:6906}});
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    delete process.env.RENTAL_REMINDERS_ENABLED;
    delete process.env.WEB_PUSH_PUBLIC_KEY;delete process.env.WEB_PUSH_PRIVATE_KEY;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });


  const trafficEvent=(extra={})=>({event:'page',page:'/rentals',visitor:'visitor-000000000000000000000',session:'session-000000000000000000000',id:randomUUID(),source:'google',screen:'mobile',...extra});
  test('report tracking deduplicates page delivery and daily visitors while counting separate visits and contact actions',async()=>{
    const event=trafficEvent(),post=(json:unknown)=>req('/api/traffic',{json});
    assert.deepEqual((await Promise.all([post(event),post(event)])).map(r=>r.status),[204,204]);
    await post(trafficEvent({page:'/rentals?category=cranes'}));
    await post(trafficEvent({session:'session-222222222222222222222'}));
    for(const event of['phone','whatsapp','email'])await post(trafficEvent({event,email:'not-retained@example.test'}));
    await post(trafficEvent({event:'equipment',product:'rt890e'}));
    const rows=await prisma.trafficMetric.findMany(),values=new Map(rows.map(r=>[r.key,r.count]));
    assert.equal(values.get('views'),3);assert.equal(values.get('visitors'),1);assert.equal(values.get('visits'),2);assert.equal(values.get('action:phone'),1);assert.equal(values.get('equipment:rt890e'),1);
    assert.ok(!JSON.stringify(rows).includes('not-retained'));const seen=await prisma.trafficSeen.findMany();assert.ok(seen.every(r=>/^[a-f0-9]{64}$/.test(r.hash)));assert.ok(!JSON.stringify(seen).includes(event.visitor));
  });
  test('reports are admin-only, filter Cayman dates and export correct daily CSV totals',async()=>{
    await req('/api/traffic',{json:trafficEvent()});await req('/api/traffic',{json:trafficEvent({event:'phone'})});
    const customer=await signup(),admin=await makeAdmin();assert.equal((await req('/admin/reports')).status,302);assert.equal((await req('/admin/reports?format=csv',{cookie:customer})).status,302);
    const{trafficDay}=await import('./traffic.js');const day=trafficDay();
    const path='/admin/reports?from='+day+'&to='+day;
    const report=await req(path,{cookie:admin});assert.equal(report.status,200);assert.match(report.headers.get('cache-control')||'',/no-store/);const html=await report.text();assert.match(html,/Report Center/);assert.match(html,/not connected calls/);
    const csv=await req(path+'&format=csv',{cookie:admin});assert.match(csv.headers.get('content-disposition')||'',/attachment/);const lines=(await csv.text()).trim().split(/\r?\n/);assert.equal(lines.length,2);assert.equal(lines[1].split(',')[5],'1');
    assert.equal((await req('/admin/reports?from=2026-02-30&to='+day,{cookie:admin})).status,400);
  });
  test('traffic excludes admins and known bots, rejects sensitive paths and keeps website booking counts server-side',async()=>{
    const admin=await makeAdmin();await req('/api/traffic',{cookie:admin,json:trafficEvent()});
    await app.request('/api/traffic',{method:'POST',headers:{'content-type':'application/json','user-agent':'Googlebot'},body:JSON.stringify(trafficEvent())});
    await app.request('/api/traffic',{method:'POST',headers:{'content-type':'application/json','DNT':'1'},body:JSON.stringify(trafficEvent())});
    assert.equal(await prisma.trafficMetric.count(),0);
    assert.equal((await req('/api/traffic',{json:trafficEvent({page:'/admin/customers'})})).status,400);
    assert.equal((await req('/api/traffic',{json:trafficEvent(),origin:'https://untrusted.example'})).status,403);
    const customer=await signup();await req('/api/bookings',{cookie:customer,json:booking});
    assert.equal((await prisma.trafficMetric.findFirstOrThrow({where:{key:'booking:web'}})).count,1);
    await req('/api/bookings',{cookie:customer,json:{}});assert.equal((await prisma.trafficMetric.findFirstOrThrow({where:{key:'booking:web'}})).count,1);
  });

  test('assistant uses fresh rates, rejects unsafe requests and never creates bookings',async()=>{
    const ask=(message:string,extra={})=>req('/api/assistant/message',{method:'POST',json:{message,...extra},ip:'assistant-test'});
    let r=await ask('cement mixer');assert.equal(r.status,200);let data=await r.json();assert.ok(data.cards.length);const id=data.cards[0].id;
    await prisma.product.update({where:{id},data:{rates:{daily:47}}});
    data=await(await ask('rates',{productId:id})).json();assert.equal(data.cards[0].rates[0].amount,47);
    assert.equal(await prisma.booking.count(),0);assert.equal(await prisma.accountEmail.count(),0);
    data=await(await ask('delivery for 75 ICF braces to 7 Mile Beach')).json();assert.equal(data.intent,'delivery');assert.match(data.texts.join(' '),/200.00/);assert.match(data.texts.join(' '),/regardless of quantity/);
    data=await(await ask('which crane for 10000 lbs at 50 feet high radius 30')).json();assert.equal(data.intent,'lift-planning');assert.match(data.links[0].url,/chatLoadLb=10000/);assert.ok(!data.cards);
    data=await(await ask('CCC-12345')).json();assert.equal(data.private,true);assert.match(data.texts.join(' '),/sign in/i);
    assert.equal((await req('/api/assistant/availability',{method:'POST',json:{productId:id,date:'2026-02-31',time:'09:30',term:'daily',qty:1}})).status,400);
    assert.equal((await req('/api/assistant/message',{method:'POST',json:{message:'hello'},origin:'https://evil.example'})).status,403);
    assert.equal((await req('/admin/assistant')).status,302);
    await prisma.assistantMetric.deleteMany();
    await req('/api/assistant/event',{method:'POST',json:{event:'opened',email:'do-not-store@example.test'}});
    const rows=await prisma.assistantMetric.findMany();assert.equal(rows.length,1);assert.equal(rows[0].key,'action:opened');assert.ok(!JSON.stringify(rows).includes('do-not-store'));
  });

  test('assistant date checks respect stock and private booking lookups respect ownership',async()=>{
    await prisma.product.update({where:{id:'plumwall'},data:{availableQuantity:300}}); // Explicit capacity fixture.

    const cookie=await signup();const user=await prisma.user.findUniqueOrThrow({where:{email:'kim@example.com'}});
    const b=await prisma.booking.create({data:{customerName:user.name,customerEmail:user.email,requestText:'Braces',termsText:'Terms',signature:user.name,initials:'KE',agreedToTerms:true,paymentAck:true,userId:user.id,status:'APPROVED',startDate:new Date('2030-01-10'),startTime:'09:00',items:[{id:'plumwall',name:'ICF braces',term:'daily',qty:250,periods:7,rate:1,amount:250,operator:false}]}});
    const check=(qty:number)=>req('/api/assistant/availability',{json:{productId:'plumwall',date:'2027-01-10',time:'09:00',term:'daily',qty,periods:7}});
    assert.equal((await check(50)).status,200);
    const invalid=await req('/api/assistant/availability',{json:{productId:'plumwall',date:'2030-01-10',time:'09:00',term:'daily',qty:100,periods:7}});
    assert.equal(invalid.status,400); // checks are limited to two years ahead
    await prisma.booking.update({where:{id:b.id},data:{startDate:new Date('2027-01-10')}});
    const conflict=await(await check(100)).json();assert.match(conflict.texts.join(' '),/Already booked/);assert.match(conflict.texts.join(' '),/next available/);assert.ok(!JSON.stringify(conflict).includes('kim@example.com'));
    assert.equal(await prisma.booking.count(),1);
    const own=await(await req('/api/assistant/message',{cookie,json:{message:'CCC-'+b.id}})).json();assert.match(own.texts.join(' '),/approved/);assert.match(own.links[0].url,new RegExp('booking-'+b.id));
    const other=await signup('outsider@example.test');const denied=await(await req('/api/assistant/message',{cookie:other,json:{message:'CCC-'+b.id}})).json();assert.match(denied.texts.join(' '),/could not find/);assert.ok(!JSON.stringify(denied).includes('approved'));
    const admin=await makeAdmin();const page=await req('/admin/assistant',{cookie:admin});assert.equal(page.status,200);assert.match(await page.text(),/Rental assistant insights/);
  });

  test('public SEO pages render catalog links, metadata and local business data before JavaScript',async()=>{
    const {load}=await import('cheerio');const response=await req('/rentals');assert.equal(response.status,200);const $=load(await response.text());assert.equal($('link[rel=canonical]').attr('href'),'https://www.caymancrane.com/rentals');assert.match($('title').text(),/Grand Cayman/);assert.ok($('#categoryGrid a').length>5);assert.equal($('h1').length,1);assert.ok($('#categoryNavLinks a').length>5);
    const graph=JSON.parse($('script[type="application/ld+json"]').text())['@graph'];const business=graph.find((v:{'@type':string})=>v['@type']==='LocalBusiness');assert.equal(business.telephone,'+13459160816');assert.equal(business.address.addressCountry,'KY');assert.equal(business.areaServed.name,'Grand Cayman, Cayman Islands');assert.equal(business.aggregateRating,undefined);
    const category=load(await(await req('/rentals?category=cranes&utm_source=test')).text());assert.equal(category('link[rel=canonical]').attr('href'),'https://www.caymancrane.com/rentals?category=cranes');assert.match(category('#productGrid').text(),/Grove RT890E/);assert.equal(category('#productGrid article').length,4);assert.match(category('meta[name=description]').attr('content')!,/Grand Cayman/);
    const item=await req('/equipment/rt890e');assert.equal(item.status,200);const product=load(await item.text());assert.match(product('h1').text(),/Grove RT890E rental in Grand Cayman/);assert.ok(product('a[href*="category=cranes"]').length);assert.ok(product('a[href*="#equipment-rt890e"]').length);assert.ok(product('.seo-rates dd').length);assert.equal(product('link[rel=canonical]').attr('href'),'https://www.caymancrane.com/equipment/rt890e');
    assert.equal((await req('/')).status,301);assert.equal(await prisma.booking.count(),0);assert.equal(await prisma.accountEmail.count(),0);
  });
  test('sitemap and robots expose only public visible catalog pages and private areas are noindex',async()=>{
    const {load}=await import('cheerio');await prisma.product.update({where:{id:'rt890e'},data:{hidden:true}});const response=await req('/sitemap.xml');assert.match(response.headers.get('content-type')!,/xml/);const text=await response.text(),$=load(text,{xmlMode:true}),urls=$('loc').map((_,el)=>$(el).text()).get();assert.ok(urls.includes('https://www.caymancrane.com/rentals'));assert.ok(urls.includes('https://www.caymancrane.com/rentals?category=boom-trucks'));assert.ok(!urls.some(v=>v.includes('/equipment/rt890e')||/account|admin|api|previews/.test(v)));assert.equal(urls.length,new Set(urls).size);assert.equal((await req('/equipment/rt890e')).status,404);
    const robots=await(await req('/robots.txt')).text();assert.match(robots,/Sitemap: https:\/\/www.caymancrane.com\/sitemap.xml/);assert.match(robots,/Disallow: \/account/);assert.match(robots,/Allow: \//);const account=await req('/account');assert.match(account.headers.get('x-robots-tag')!,/noindex/);
    const missing=await req('/equipment/does-not-exist');assert.equal(missing.status,404);assert.match(missing.headers.get('x-robots-tag')!,/noindex/);assert.match(missing.headers.get('content-type')!,/text\/html/);assert.match(await missing.text(),/lifted out of reach/);
    await prisma.product.update({where:{id:'rt635c'},data:{name:'<script>alert(1)</script> Crane'}});const safe=await(await req('/equipment/rt635c')).text();assert.ok(!safe.includes('<script>alert(1)</script>'));assert.ok(safe.includes('&lt;script&gt;'));
  });

  test("crane selector is read-only, enforces 50% and excludes unverified catalog charts", async () => {
    const input={loadLb:10000,liftHeightFt:50,radiusFt:25};
    const response=await req('/api/crane-selector',{json:input});assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control')??'',/no-store/);
    const data=await response.json();assert.equal(data.limitPercent,50);assert.equal(data.loadLb,10000);
    assert.equal(data.matches.length,1);assert.equal(data.matches[0].id,'rt635c');for(const m of data.matches){assert.equal(m.riggingLb,m.id.startsWith('rt')?800:500);assert.equal(m.totalLb,10000+m.riggingLb);assert.ok(m.totalLb<=m.allowedGrossLb);}
    assert.ok(data.matches[0].hourlyRate>0);assert.ok(!data.excluded.some((p:{id:string})=>p.id==='rt40'));
    const excessive=await(await req('/api/crane-selector',{json:{loadLb:500000,liftHeightFt:50,radiusFt:25}})).json();assert.equal(excessive.matches.length,0);
    assert.equal((await req('/api/crane-selector',{json:{...input,loadLb:-1}})).status,400);
    assert.equal((await req('/api/crane-selector',{json:{loadLb:1000,liftHeightFt:20}})).status,400);
    assert.equal((await req('/api/crane-selector',{json:{...input,radiusFt:126}})).status,400);
    const reach=await(await req('/api/crane-selector',{json:{...input,radiusFt:125}})).json();assert.equal(reach.matches.length,0);
    assert.equal((await req('/api/crane-selector',{json:{...input,padding:'x'.repeat(9000)}})).status,413);
    await prisma.product.update({where:{id:data.matches[0].id},data:{chart:'assets/load-charts/other.pdf'}});
    const changed=await(await req('/api/crane-selector',{json:input})).json();assert.equal(changed.matches.length,1);assert.notEqual(changed.matches[0].id,data.matches[0].id);
    assert.equal(await prisma.booking.count(),0);assert.equal(await prisma.accountEmail.count(),0);
  });

  test("selector checks all six models and chooses suitability rather than hourly price",async()=>{
    const calculate=async(loadLb:number,liftHeightFt:number)=>{const r=await req('/api/crane-selector',{json:{loadLb,liftHeightFt,radiusFt:25}});assert.equal(r.status,200);const d=await r.json();assert.equal(d.evaluatedMachineCount,6);assert.equal(d.matches.length,1);assert.equal(d.limitPercent,50);return d;};
    let d=await calculate(1000,20);assert.equal(d.matches[0].id,'altec2595');assert.equal(d.matches[0].equipmentType,'boom-truck');
    const altec=await prisma.product.findUniqueOrThrow({where:{id:'altec2595'}});const grove=await prisma.product.findUniqueOrThrow({where:{id:'rt890e'}});
    await prisma.product.update({where:{id:altec.id},data:{rates:{...(altec.rates as object),hourly:99999}}});
    await prisma.product.update({where:{id:grove.id},data:{rates:{...(grove.rates as object),hourly:1}}});
    d=await calculate(1000,20);assert.equal(d.matches[0].id,'altec2595');
    d=await calculate(1000,90);assert.equal(d.matches[0].id,'national1400');
    d=await calculate(6000,90);assert.equal(d.matches[0].equipmentType,'rt-crane');assert.match(d.recommendationReason,/rough-terrain crane/);
  });

  test("Omega 40 correction preserves prices and stock and serves the uploaded chart",async()=>{
    const before=await prisma.product.findUniqueOrThrow({where:{id:'rt40'}});
    await prisma.product.update({where:{id:'rt40'},data:{name:'Terex RT40',chart:'assets/load-charts/terex-rt40.pdf'}});
    const sql=readFileSync('prisma/migrations/20261123190000_omega_40_chart/migration.sql','utf8');
    await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);
    const after=await prisma.product.findUniqueOrThrow({where:{id:'rt40'}});
    assert.equal(after.name,'P&H Omega 40');assert.deepEqual(after.rates,before.rates);assert.equal(after.availableQuantity,before.availableQuantity);
    const old=await req('/assets/load-charts/terex-rt40.pdf');assert.equal(old.status,301);assert.equal(old.headers.get('location'),'/assets/load-charts/ph-omega-40.pdf');
    const pdf=await req('/assets/load-charts/ph-omega-40.pdf');assert.equal(pdf.status,200);assert.match(pdf.headers.get('content-type')??'',/pdf/);
    assert.equal((await pdf.arrayBuffer()).byteLength,3194775);
  });

  function enableReminderTest(t:{after:(fn:()=>void)=>void}){
    const keys=['RENTAL_REMINDERS_ENABLED','RESEND_API_KEY','EMAIL_FROM','PUBLIC_URL'] as const;const old=keys.map(k=>process.env[k]);
    t.after(()=>{keys.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];});});
    Object.assign(process.env,{RENTAL_REMINDERS_ENABLED:'true',RESEND_API_KEY:'test-reminder-no-network',EMAIL_FROM:'bookings@example.com',PUBLIC_URL:'https://www.caymancrane.com'});
  }
  async function reminderFixture(){
    const user=await prisma.user.create({data:{name:'Reminder Sample',email:'reminder@example.com',passwordHash:'test-only',emailVerifiedAt:new Date()}});
    const b=await prisma.booking.create({data:{customerName:user.name,customerEmail:user.email,userId:user.id,status:'APPROVED',requestText:'Weekly mixer',termsText:'Terms',signature:'Sample',initials:'RS',agreedToTerms:true,paymentAck:true,startDate:new Date('2026-12-01'),startTime:'08:00',scheduleStart:new Date('2026-12-01'),scheduleEnd:new Date('2026-12-04'),rentalCollection:'delivery',siteAddress:'Sample site',area:'George Town',items:[{id:'diesel-mixer-9-cu-ft',name:'Mixer',term:'weekly',qty:2,periods:1,rate:175,amount:350,operator:false}]}});
    await prisma.estimate.create({data:{number:90000+b.id,bookingId:b.id,snapshot:{rows:[{item:'Collection'}]},pdf:new Uint8Array(),emailRecipient:b.customerEmail}});return{user,b};
  }
  test('rental reminders are gated, then send the two correct emails once with current contract details',async t=>{
    const{b}=await reminderFixture();const sent:Parameters<typeof sendEmail>[0][]=[];const send=async(e:Parameters<typeof sendEmail>[0])=>{sent.push(e);return true;};
    await runRentalReminders(new Date('2026-12-03T14:00Z'),send);assert.equal(await prisma.rentalReminder.count(),0);
    enableReminderTest(t);await runRentalReminders(new Date('2026-12-03T13:59Z'),send);assert.equal(sent.length,0);assert.equal(await prisma.rentalReminder.count(),2);
    await Promise.all([runRentalReminders(new Date('2026-12-03T14:00Z'),send),runRentalReminders(new Date('2026-12-03T14:00Z'),send)]);assert.equal(sent.length,1);assert.match(sent[0].text,/by end of day/);assert.match(sent[0].html!,/KYD \$350\.00/);
    await runRentalReminders(new Date('2026-12-03T14:01Z'),send);assert.equal(sent.length,1);
    await runRentalReminders(new Date('2026-12-04T13:00Z'),send);assert.equal(sent.length,2);assert.match(sent[1].text,/arrive by 4:00 pm today/);assert.notEqual(sent[0].idempotencyKey,sent[1].idempotencyKey);
    assert.equal(await prisma.rentalReminder.count({where:{bookingId:b.id,sentAt:{not:null}}}),2);assert.equal(await prisma.booking.count(),1);assert.equal(await prisma.paymentReceipt.count(),0);
  });
  test('extensions, cancellations and revoked email verification prevent stale rental notices',async t=>{
    enableReminderTest(t);const{user,b}=await reminderFixture();const sent:Parameters<typeof sendEmail>[0][]=[];const send=async(e:Parameters<typeof sendEmail>[0])=>{sent.push(e);return true;};
    await runRentalReminders(new Date('2026-12-02T14:00Z'),send);await prisma.booking.update({where:{id:b.id},data:{scheduleEnd:new Date('2026-12-11')}});
    await runRentalReminders(new Date('2026-12-03T14:00Z'),send);assert.equal(sent.length,0);assert.equal(await prisma.rentalReminder.count({where:{bookingId:b.id,cancelledAt:{not:null}}}),2);
    await prisma.user.update({where:{id:user.id},data:{emailVerifiedAt:null}});await runRentalReminders(new Date('2026-12-10T14:00Z'),send);assert.equal(sent.length,0);
    await prisma.user.update({where:{id:user.id},data:{emailVerifiedAt:new Date()}});await runRentalReminders(new Date('2026-12-10T14:01Z'),send);assert.equal(sent.length,1);assert.match(sent[0].text,/11 December 2026/);
    await prisma.booking.update({where:{id:b.id},data:{status:'CANCELLED'}});await runRentalReminders(new Date('2026-12-11T13:00Z'),send);assert.equal(sent.length,1);
  });
  test('failed rental notices retry with the same key, leases hold, and expired reminders never backfill',async t=>{
    enableReminderTest(t);await reminderFixture();const sent:Parameters<typeof sendEmail>[0][]=[];let success=false;const send=async(e:Parameters<typeof sendEmail>[0])=>{sent.push(e);return success;};
    await runRentalReminders(new Date('2026-12-03T14:00Z'),send);assert.equal(sent.length,1);success=true;
    await runRentalReminders(new Date('2026-12-03T14:00:30Z'),send);assert.equal(sent.length,1);await runRentalReminders(new Date('2026-12-03T14:01Z'),send);assert.equal(sent.length,2);assert.equal(sent[0].idempotencyKey,sent[1].idempotencyKey);
    await runRentalReminders(new Date('2026-12-04T18:00Z'),send);assert.equal(sent.length,2);assert.equal(await prisma.rentalReminder.count({where:{kind:'final-day',cancelledAt:{not:null}}}),1);
  });
  test('a reminder that expires during queue processing is suppressed at the final send check',async t=>{
    enableReminderTest(t);await reminderFixture();let calls=0,sends=0;
    const clock=()=>new Date(calls++===0?'2026-12-04T16:59:00Z':'2026-12-04T17:01:00Z');
    await runRentalReminders(undefined,async()=>{sends++;return true;},clock);assert.equal(sends,0);assert.ok(calls>=2);
    assert.equal(await prisma.rentalReminder.count({where:{kind:'final-day',cancelledAt:{not:null}}}),1);
  });
  test('admin can mark equipment returned and stop reminders without reversing payment or points',async t=>{
    enableReminderTest(t);const{user,b}=await reminderFixture();await prisma.booking.update({where:{id:b.id},data:{status:'PAID',amountPaidCents:35000,paidAt:new Date()}});const points=(await rewardsForUser(user.id)).points;
    await runRentalReminders(new Date('2026-12-02T14:00Z'),async()=>true);const admin=await makeAdmin();const page=await(await req(`/admin/bookings/${b.id}`,{cookie:admin})).text();assert.match(page,/Mark all equipment returned/);
    assert.equal((await req(`/admin/bookings/${b.id}/rental-returned`,{cookie:admin,form:{}})).status,302);const saved=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.ok(saved.rentalReturnedAt);assert.equal(saved.status,'PAID');assert.equal(saved.amountPaidCents,35000);assert.equal((await rewardsForUser(user.id)).points,points);
    let count=0;await runRentalReminders(new Date('2026-12-03T14:00Z'),async()=>{count++;return true;});assert.equal(count,0);
    await req(`/admin/bookings/${b.id}/rental-resumed`,{cookie:admin,form:{}});await runRentalReminders(new Date('2026-12-03T14:01Z'),async()=>{count++;return true;});assert.equal(count,1);
  });

  // Each call gets its own IP unless one is given, so rate limits don't leak between tests.
  let fixtureDay=0;
  let signupPhone=100;
  test('admin revisions can save silently and both email workers keep suppressed PDFs unsent',async t=>{
    const{b,user}=await reminderFixture(),admin=await makeAdmin();const paid=await prisma.booking.update({where:{id:b.id},data:{status:'PAID',amountPaidCents:27500,paidAt:new Date()}});
    const form={userId:String(user.id),customerName:paid.customerName,customerEmail:paid.customerEmail,phone:'345 555 0100',startDate:'2035-01-01',startTime:'08:00',area:'George Town',siteAddress:'Revised site',rentalCollection:'delivery',discountChoice:'keep',reason:'Corrected actual duration',paidAmount:'275',items:JSON.stringify([{id:'diesel-mixer-9-cu-ft',term:'daily',qty:1,periods:2,rate:40}]),version:paid.updatedAt.toISOString(),emailAction:'silent'};
    const editor=await(await req(`/admin/bookings/${b.id}/edit`,{cookie:admin})).text();assert.match(editor,/Save without emailing customer/);assert.match(editor,/Save &amp; email revision/);
    enableReminderTest(t);const messages:unknown[]=[];globalThis.fetch=async(_url,init)=>{messages.push(JSON.parse(String(init!.body)));return new Response('{}',{status:200});};
    const response=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form});assert.match(response.headers.get('location')!,/booking-edited-silent/);
    const estimate=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),receipt=await prisma.paymentReceipt.findFirstOrThrow({where:{bookingId:b.id,supersededAt:null}});assert.ok(estimate.emailSuppressed);assert.ok(receipt.emailSuppressed);assert.equal(estimate.emailSentAt,null);assert.equal(receipt.emailSentAt,null);assert.ok(estimate.pdf.length);assert.ok(receipt.pdf.length);
    await deliverEstimateEmails();await deliverReceiptEmails();assert.equal(messages.length,0);assert.match((await prisma.bookingRevision.findFirstOrThrow({orderBy:{createdAt:'desc'}})).reason,/Saved without customer email/);
    const current=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(current.siteAddress,'Revised site');assert.equal(current.amountPaidCents,27500);
    const notify=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form:{...form,version:current.updatedAt.toISOString(),emailAction:'send',reason:'Customer requested updated copies'}});assert.match(notify.headers.get('location')!,/booking-edited/);assert.equal(messages.length,2);const sent=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});assert.equal(sent.emailSuppressed,false);assert.ok(sent.emailSentAt);
  });

  test('a 275 Platinum invoice and 275 payment do not retain the old 300 estimate balance',async()=>{
    const{b,user}=await reminderFixture();const paidAt=new Date();const current=await prisma.booking.update({where:{id:b.id},data:{status:'PAID',paidAt,amountPaidCents:27500,discountPercent:15,rewardTier:'Platinum',items:[{id:'diesel-mixer-9-cu-ft',name:'Mixer',term:'weekly',qty:1,periods:1,rate:175,amount:175,operator:false}]}});
    const estimate=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),now=await prisma.$transaction(tx=>estimateSnapshot(tx,current,estimate.number));assert.equal(now.totalCents,27500);
    const old={...now,discountCents:2500,totalCents:30000,pricedSubtotalCents:15000,rows:now.rows.map(r=>r.item==='Loyalty'?{...r,description:'Platinum discount (15%) — equipment only',total:'-25.00'}:r)};
    await prisma.estimate.update({where:{bookingId:b.id},data:{snapshot:JSON.parse(JSON.stringify(old)),totalCents:30000}});
    await queueFinalInvoice(b.id,current.updatedAt.toISOString());const invoice=await prisma.finalInvoice.findFirstOrThrow();await prisma.finalInvoice.update({where:{id:invoice.id},data:{amountPaidCents:0,emailSentAt:new Date()}});
    const receipt=await prisma.paymentReceipt.create({data:{bookingId:b.id,key:randomUUID(),amountPaidCents:27500,paidAt,snapshot:JSON.parse(JSON.stringify(old)),pdf:new Uint8Array(await renderEstimatePdf(old,false,{number:'R-TEST',amountPaidCents:27500,paidDate:'27 Nov 2026'})),emailRecipient:current.customerEmail,emailSentAt:new Date()}});
    const points=(await rewardsForUser(user.id)).points;assert.equal(await refreshPaidDocumentBalances(),1);assert.equal(await refreshPaidDocumentBalances(),0);
    const fixed=await prisma.paymentReceipt.findUniqueOrThrow({where:{id:receipt.id}});assert.equal((fixed.snapshot as unknown as EstimateSnapshot).totalCents,27500);assert.equal(fixed.amountPaidCents,27500);assert.deepEqual(fixed.emailSentAt,receipt.emailSentAt);
    const pdfText=execSync('pdftotext -layout - -',{input:Buffer.from(fixed.pdf)}).toString();assert.match(pdfText,/PAID IN FULL/);assert.match(pdfText,/Remaining balance KYD \$0.00/);
    const refreshed=await prisma.finalInvoice.findUniqueOrThrow({where:{id:invoice.id}});assert.equal(refreshed.totalCents,27500);assert.equal(refreshed.amountPaidCents,27500);assert.equal((await rewardsForUser(user.id)).points,points);
    const same=await prisma.$transaction(tx=>queuePaidReceipt(tx,current));assert.equal(same!.id,receipt.id);assert.equal(await prisma.paymentReceipt.count(),1);
  });

  test('invoice percentage discounts cover equipment, operators, delivery and pickup together at every tier',async()=>{
    const{b}=await reminderFixture();let last;
    for(const [percent,discount]of [[5,4000],[10,8500],[15,12500]]){
      const current=await prisma.booking.update({where:{id:b.id},data:{discountPercent:percent,rewardTier:'Silver',items:[{id:'diesel-mixer-9-cu-ft',name:'Mixer',term:'daily',qty:2,periods:1,rate:40,amount:80,operator:false},{id:'rigger-banksman',name:'Rigger',term:'daily',qty:1,periods:1,rate:315,amount:315,operator:true}]}});
      const s=await prisma.$transaction(tx=>estimateSnapshot(tx,current,999));assert.equal(s.deliveryCents,45000);assert.equal(s.discountCents,discount);assert.equal(s.totalCents,84500-discount);assert.match(s.rows.at(-1)!.description,/all items/);last={current,s};
    }
    const old={...last!.s,discountCents:500,totalCents:84000,pricedSubtotalCents:39000,rows:last!.s.rows.map(r=>r.item==='Loyalty'?{...r,description:'Silver discount (5%) — equipment only',total:'-5.00'}:r)};
    const updated=invoiceWideDiscount(old);assert.equal(updated.discountCents,4000);assert.equal(updated.totalCents,80500);
    await queueFinalInvoice(b.id,last!.current.updatedAt.toISOString());const i=await prisma.finalInvoice.findFirstOrThrow();await prisma.finalInvoice.update({where:{id:i.id},data:{snapshot:JSON.parse(JSON.stringify(old)),totalCents:84000,amountPaidCents:40000,emailSentAt:new Date()}});await backfillInvoiceWatermarks();const corrected=await prisma.finalInvoice.findFirstOrThrow();assert.equal(corrected.totalCents,80500);assert.equal(corrected.amountPaidCents,40000);assert.ok(corrected.emailSentAt);
  });

  test('final invoices are admin-only, use fresh booking totals and retain the estimate branding without its watermark',async()=>{
    const{b}=await reminderFixture(),admin=await makeAdmin();
    assert.equal((await req(`/admin/bookings/${b.id}/final-invoice`,{form:{version:b.updatedAt.toISOString()}})).status,302);assert.equal(await prisma.finalInvoice.count(),0);
    const page=await(await req(`/admin/bookings/${b.id}`,{cookie:admin})).text();assert.match(page,/Send Invoice/);assert.match(page,/Edit booking before invoicing/);
    const r=await req(`/admin/bookings/${b.id}/final-invoice`,{cookie:admin,form:{version:b.updatedAt.toISOString()}});assert.match(r.headers.get('location')!,/invoice-queued/);
    await queueFinalInvoice(b.id,b.updatedAt.toISOString());assert.equal(await prisma.finalInvoice.count(),1);
    const i=await prisma.finalInvoice.findFirstOrThrow();assert.equal(i.number,6907);assert.equal((await prisma.invoiceCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,6907);assert.equal(i.emailSentAt,null);assert.equal(i.amountPaidCents,0);assert.equal(i.totalCents,50000);
    const pdf=await PDFDocument.load(i.pdf);assert.match(pdf.getTitle()!,/Invoice #6907/);assert.ok(pdf.getKeywords()?.includes('ccc-watermark-v1-invoice'));
    const text=execSync('pdftotext -layout - -',{input:Buffer.from(i.pdf)}).toString();assert.match(text,/INVOICE/);assert.match(text,/Balance due KYD \$500.00/);assert.ok(!text.includes('PROVISIONAL ESTIMATE'));assert.match(text,/TOTAL KYD/);assert.match(text,/TOTAL USD/);
    execSync('cat > /tmp/final-invoice-sample.pdf',{input:Buffer.from(i.pdf)});
    const viewer=await(await req(`/admin/bookings/${b.id}/documents/invoice-${i.id}`,{cookie:admin})).text();assert.match(viewer,/Back to booking/);assert.equal((await req(`/account/bookings/${b.id}/invoices/${i.id}.pdf`,{cookie:admin})).status,200);
    const other=await signup('other-invoice@example.com');assert.equal((await req(`/account/bookings/${b.id}/invoices/${i.id}.pdf`,{cookie:other})).status,404);
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,'APPROVED');assert.equal(await prisma.paymentReceipt.count(),0);
  });
  test('invoice watermarks backfill saved PDFs once and J&R latest preview does not issue or email invoices',async()=>{
    const{b}=await reminderFixture(),admin=await makeAdmin();const jr=await prisma.booking.update({where:{id:b.id},data:{company:'J&R Construction'}});
    assert.equal((await req('/admin/bookings/preview/jr-latest')).status,302);
    const preview=await req('/admin/bookings/preview/jr-latest',{cookie:admin});assert.equal(preview.headers.get('location'),`/admin/bookings/${b.id}/documents/invoice-preview`);
    const response=await req(`/admin/bookings/${b.id}/documents/invoice-preview/pdf`,{cookie:admin});assert.equal(response.status,200);const bytes=new Uint8Array(await response.arrayBuffer());const text=execSync('pdftotext -layout - -',{input:Buffer.from(bytes)}).toString();assert.match(text,/INVOICE/);assert.match(text,/J&R Construction/);assert.match(text,/SAMPLE ONLY/);assert.equal(await prisma.finalInvoice.count(),0);assert.equal(await prisma.accountEmail.count(),0);
    await queueFinalInvoice(b.id,jr.updatedAt.toISOString());const saved=await prisma.finalInvoice.findFirstOrThrow();const old=await PDFDocument.create();old.setTitle(`Cayman Crane Invoice #${saved.number}`);old.addPage();old.addPage();await prisma.finalInvoice.update({where:{id:saved.id},data:{pdf:new Uint8Array(await old.save()),emailSentAt:new Date()}});
    assert.equal(await backfillInvoiceWatermarks(),1);assert.equal(await backfillInvoiceWatermarks(),0);const updated=await prisma.finalInvoice.findFirstOrThrow();assert.equal(updated.totalCents,saved.totalCents);assert.deepEqual(updated.snapshot,saved.snapshot);assert.ok(updated.emailSentAt);const marked=await PDFDocument.load(updated.pdf);assert.equal(marked.getPageCount(),2);assert.match(marked.getKeywords()!,/ccc-watermark-v1-invoice/);const extracted=execSync('pdftotext -raw - -',{input:Buffer.from(updated.pdf)}).toString();assert.equal(extracted.match(/INVOICE/g)?.length,2);
  });

  test('final invoices reflect actual edited equipment and durations; earlier unsent versions cannot email',async t=>{
    const{b}=await reminderFixture();await queueFinalInvoice(b.id,b.updatedAt.toISOString());const original=await prisma.finalInvoice.findFirstOrThrow();
    const edited=await prisma.booking.update({where:{id:b.id},data:{items:[{id:'diesel-mixer-9-cu-ft',name:'Mixer',term:'daily',qty:1,periods:2,rate:40,amount:80,operator:false}],jobDetails:'Shortened actual rental',status:'PAID',paidAt:new Date(),amountPaidCents:50000}});
    assert.equal(await queueFinalInvoice(b.id,b.updatedAt.toISOString()),'invoice-stale');await queueFinalInvoice(b.id,edited.updatedAt.toISOString());
    const invoices=await prisma.finalInvoice.findMany({orderBy:{id:'asc'}});assert.equal(invoices.length,2);assert.ok(invoices[0].supersededAt);assert.deepEqual(invoices[0].pdf,original.pdf);assert.equal(invoices[1].amountPaidCents,50000);assert.equal(invoices[1].totalCents,38000);
    enableReminderTest(t);const sent:Parameters<typeof sendEmail>[0][]=[];await deliverFinalInvoiceEmails(async e=>{sent.push(e);return true;});await deliverFinalInvoiceEmails(async()=>{throw Error('duplicate');});assert.equal(sent.length,1);assert.match(sent[0].text,/Credit: KYD \$120.00/);assert.match(sent[0].text,/#6908/);
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).amountPaidCents,50000);
  });
  test('final invoice retries keep one PDF and provider key and cancel stale or unpriced work',async t=>{
    enableReminderTest(t);const{b}=await reminderFixture();await queueFinalInvoice(b.id,b.updatedAt.toISOString());const sent:Parameters<typeof sendEmail>[0][]=[];let ok=false;const sender=async(e:Parameters<typeof sendEmail>[0])=>{sent.push(e);return ok;};
    await deliverFinalInvoiceEmails(sender);await prisma.finalInvoice.updateMany({data:{nextEmailAttemptAt:new Date(0)}});ok=true;await deliverFinalInvoiceEmails(sender);assert.equal(sent.length,2);assert.equal(sent[0].idempotencyKey,sent[1].idempotencyKey);assert.deepEqual(sent[0].attachments,sent[1].attachments);
    let edited=await prisma.booking.update({where:{id:b.id},data:{adminNote:'New booking version'}});await queueFinalInvoice(b.id,edited.updatedAt.toISOString());await prisma.booking.update({where:{id:b.id},data:{status:'CANCELLED'}});await deliverFinalInvoiceEmails(sender);assert.equal(sent.length,2);assert.ok((await prisma.finalInvoice.findFirstOrThrow({orderBy:{id:'desc'}})).supersededAt);
    edited=await prisma.booking.update({where:{id:b.id},data:{status:'APPROVED',area:null}});assert.equal(await queueFinalInvoice(b.id,edited.updatedAt.toISOString()),'invoice-unpriced');
  });

  test("en route ETAs cover requested areas and Cayman clock boundaries",()=>{
    for(const area of ['West Bay','George Town','George town','Red Bay','Prospect','Savannah'])assert.deepEqual(areaEta(area),[15,30]);
    assert.deepEqual(areaEta('Bodden Town'),[20,30]);for(const area of ['North Side','East End'])assert.deepEqual(areaEta(area),[30,40]);assert.equal(areaEta('7 Mile Beach'),null);
    const email=enRouteText({id:1,customerName:'Alex',siteAddress:'Site',area:'East End'},{operator:'Gregg',rigger:'Molo',etaStart:new Date('2026-12-02T04:50Z'),etaEnd:new Date('2026-12-02T05:10Z')});
    assert.match(email.text,/Operator: Gregg and Banksman\/Rigger: Molo are en route/);assert.match(email.text,/11:50 PM–12:10 AM/);
  });
  test("en route notification is admin-only, records crew/ETA, avoids duplicates and protects bookings",async t=>{
    enableReminderTest(t);const{b}=await reminderFixture();const admin=await makeAdmin();
    const page=await(await req(`/admin/bookings/${b.id}`,{cookie:admin})).text();assert.match(page,/En route — notify customer/);for(const n of ['Leon','Gregg','Conrad','Franklin','Joseph','Marlon','Jeorge','Silvio','Molo'])assert.ok(page.includes(n));
    assert.equal((await req(`/admin/bookings/${b.id}/en-route`,{form:{dispatchKey:randomUUID()}})).status,302);assert.equal(await prisma.enRouteNotification.count(),0);
    const now=new Date('2026-12-01T13:30Z');const sent:Parameters<typeof sendEmail>[0][]=[];const sender=async(e:Parameters<typeof sendEmail>[0])=>{sent.push(e);return true;};
    const input={key:randomUUID(),operator:'Gregg',rigger:'Molo',min:'',max:''};
    await Promise.all([notifyEnRoute(b.id,input,sender,now),notifyEnRoute(b.id,input,sender,now)]);assert.equal(sent.length,1);assert.match(sent[0].text,/8:45 AM–9:00 AM/);assert.equal(await prisma.enRouteNotification.count(),1);
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,'APPROVED');
    assert.equal(await notifyEnRoute(b.id,{...input,key:randomUUID(),operator:'Fake'},sender,now),'enroute-invalid');
    await prisma.booking.update({where:{id:b.id},data:{status:'CANCELLED'}});assert.equal(await notifyEnRoute(b.id,{...input,key:randomUUID()},sender,now),'bad-transition');assert.equal(sent.length,1);
  });
  test("en route failed sends retry same payload and key, expire old ETAs and require manual ETA for unknown areas",async t=>{
    enableReminderTest(t);const{b}=await reminderFixture();await prisma.booking.update({where:{id:b.id},data:{area:'7 Mile Beach'}});
    const now=new Date('2026-12-01T13:30Z');const input={key:randomUUID(),operator:'Leon',rigger:'',min:'',max:''};const sent:Parameters<typeof sendEmail>[0][]=[];let ok=false;const sender=async(e:Parameters<typeof sendEmail>[0])=>{sent.push(e);return ok;};
    assert.equal(await notifyEnRoute(b.id,input,sender,now),'enroute-invalid');
    input.min='10';input.max='20';assert.equal(await notifyEnRoute(b.id,input,sender,now),'enroute-failed');ok=true;
    assert.equal(await notifyEnRoute(b.id,input,sender,new Date(now.getTime()+60000)),'enroute-sent');assert.equal(sent[0].idempotencyKey,sent[1].idempotencyKey);assert.equal(sent[0].text,sent[1].text);
    ok=false;input.key=randomUUID();await notifyEnRoute(b.id,input,sender,now);ok=true;assert.equal(await notifyEnRoute(b.id,input,sender,new Date(now.getTime()+11*60000)),'enroute-stale');assert.equal(sent.length,3);
  });

  async function req(path: string, opts: { method?: string; form?: Record<string, string>; json?: unknown; cookie?: string; ip?: string; origin?: string } = {}) {
    const headers: Record<string, string> = { "x-real-ip": opts.ip ?? randomUUID() };
    let body: string | undefined;
    if (opts.form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(path === '/account/signup' ? {billingAddress:'123 Test Road, Grand Cayman', ...opts.form} : opts.form).toString();
    } else if (opts.json !== undefined) {
      headers["content-type"] = "application/json";
      let payload=opts.json;
      if(path==='/api/bookings'&&payload&&typeof payload==='object'){
        const b=payload as Record<string,unknown>,d=(b.details??{}) as Record<string,unknown>;
        payload={...b,details:{startDate:new Date(Date.UTC(2035,0,1+(fixtureDay++)*40)).toISOString().slice(0,10),startTime:'08:00',...d}};
      }
      body = JSON.stringify(payload);
    }
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.origin) headers.origin = opts.origin;
    return app.request(path, { method: opts.method ?? (body !== undefined ? "POST" : "GET"), headers, body });
  }

  function sessionCookie(res: Response): string {
    const header = res.headers.get("set-cookie") ?? "";
    const match = header.match(/ccc_session=([^;]*)/);
    assert.ok(match && match[1], `expected a session cookie, got: ${header}`);
    return `ccc_session=${match[1]}`;
  }

  async function signup(email = "kim@example.com", password = "longenough1") {
    const res = await req("/account/signup", { form: { name: "Kim Ebanks", email, phone: `345 555 ${String(signupPhone++).padStart(4,"0")}`, company: "", password } });
    assert.equal(res.status, 302);
    // Most tests use an already-verified fixture; verification flows test raw signup directly.
    await prisma.user.update({ where: { email: email.trim().toLowerCase() }, data: { emailVerifiedAt: new Date() } });
    return sessionCookie(res);
  }

  // Admins log in through the normal login, which sends them to the admin area.
  async function makeAdmin() {
    await prisma.user.create({ data: { name: "Ric Admin", email: "admin@example.com", role: "ADMIN", passwordHash: await hashPassword("adminpass123") } });
    const res = await req("/account/login", { form: { email: "admin@example.com", password: "adminpass123" } });
    assert.equal(res.headers.get("location"), "/admin");
    return sessionCookie(res);
  }

  const booking = {
    customerName: "Kim Ebanks",
    customerEmail: "kim@example.com",
    requestText: "BOOKING ITEMS:\n• Terex RT40 — Daily",
    termsText: "Rental terms",
    signature: "Kim Ebanks",
    initials: "KE",
    agreement: true,
    paymentAck: true,
  };

  test("page visits to the Railway address go to the public domain", async () => {
    process.env.PUBLIC_URL = "https://www.caymancrane.com";
    try {
      const railway = { "x-forwarded-host": "web-production-470031.up.railway.app" };
      const page = await app.request("/rentals?ref=ad", { headers: railway });
      assert.equal(page.status, 301);
      assert.equal(page.headers.get("location"), "https://www.caymancrane.com/rentals?ref=ad");
      assert.equal((await app.request("/healthz", { headers: railway })).status, 200);
      const post = await app.request("/api/bookings", { method: "POST", headers: { ...railway, "content-type": "application/json" }, body: "{}" });
      assert.equal(post.status, 401, "form posts are served, not redirected");
      const own = await app.request("/rentals", { headers: { "x-forwarded-host": "www.caymancrane.com" } });
      assert.equal(own.status, 200);
    } finally {
      delete process.env.PUBLIC_URL;
    }
  });

  test("signed-out visitors get a 401 from rewards", async () => {
    const res = await req("/api/rewards");
    assert.equal(res.status, 401);
  });

  test("sign up logs you in and returns rewards and profile", async () => {
    const cookie = await signup();
    const res = await req("/api/rewards", { cookie });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.rewards.tier, "Member");
    assert.equal(data.rewards.nextTier, "Silver");
    assert.equal(data.profile.email, "kim@example.com");
    assert.equal(data.profile.company, null);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });

  test("sign up rejects duplicates and short passwords", async () => {
    await signup("Kim@Example.com");
    const dup = await req("/account/signup", { form: { name: "Kim", email: "kim@example.com", phone: "345 555 0100", password: "longenough1" } });
    assert.equal(dup.status, 409);
    const short = await req("/account/signup", { form: { name: "Lee", email: "lee@example.com", phone: "345 555 0101", password: "short" } });
    assert.equal(short.status, 400);
  });

  test("log in, wrong password, log out", async () => {
    await signup();
    const wrong = await req("/account/login", { form: { email: "kim@example.com", password: "nope-nope" } });
    assert.equal(wrong.status, 401);
    const ok = await req("/account/login", { form: { email: "KIM@example.com ", password: "longenough1", next: "/rentals" } });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get("location"), "/rentals");
    const cookie = sessionCookie(ok);
    assert.equal((await req("/api/rewards", { cookie })).status, 200);
    await req("/account/logout", { form: {}, cookie });
    assert.equal((await req("/api/rewards", { cookie })).status, 401);
  });

  test("successful logins don't count toward the login limit", async () => {
    await signup();
    for (let i = 0; i < 12; i++) {
      const ok = await req("/account/login", { form: { email: "kim@example.com", password: "longenough1" } });
      assert.equal(ok.status, 302, `login ${i + 1}`);
    }
  });

  test("login is rate limited per email", async () => {
    // Its own email: the limiter is per process, so this must not lock out other tests.
    await signup("limited@example.com");
    let last: Response | undefined;
    for (let i = 0; i < 11; i++) last = await req("/account/login", { form: { email: "limited@example.com", password: "wrong-guess" } });
    assert.match(await last!.text(), /Too many login attempts/);
  });

  test("open redirects are refused after login", async () => {
    await signup();
    const res = await req("/account/login", { form: { email: "kim@example.com", password: "longenough1", next: "//evil.example" } });
    assert.equal(res.headers.get("location"), "/account/profile");
  });

  test("cross-site form posts are rejected", async () => {
    const res = await req("/account/login", { form: { email: "a@b.co", password: "x" }, origin: "https://evil.example" });
    assert.equal(res.status, 403);
    const same = await req("/account/login", { form: { email: "a@b.co", password: "xxxxxxxx" }, origin: "http://localhost" });
    assert.notEqual(same.status, 403);
    const nullOrigin = await app.request("/account/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "null", "sec-fetch-site": "same-origin", "x-real-ip": randomUUID() },
      body: "email=a%40b.co&password=xxxxxxxx",
    });
    assert.notEqual(nullOrigin.status, 403);
    const crossSite = await app.request("/account/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "null", "sec-fetch-site": "cross-site" },
      body: "email=a%40b.co&password=xxxxxxxx",
    });
    assert.equal(crossSite.status, 403);
  });

  test("only admins can create, edit or read archived booking estimates",async()=>{
    const customer=await signup();
    for(const path of ['/admin/bookings/new','/admin/bookings/1/edit','/admin/bookings/1/estimates/524.pdf'])assert.equal((await req(path,{cookie:customer})).status,302);
    assert.equal((await req('/admin/bookings/new',{cookie:customer,form:{customerName:'Wrong'}})).status,302);
    assert.equal((await req('/admin/bookings/1/edit',{cookie:customer,form:{customerName:'Wrong'}})).status,302);
    assert.equal(await prisma.booking.count(),0);
  });

  const quoteForm=(email='prospect@example.test')=>({estimateOnly:'yes',customerName:'New Prospect',customerEmail:email,phone:'3455550888',company:'',billingAddress:'Billing Road',startDate:'2034-07-01',startTime:'08:00',rentalCollection:'pickup',items:JSON.stringify([{id:'diesel-mixer-9-cu-ft',term:'daily',qty:1,periods:1}]),discountChoice:'earned'});

  test('admin formal estimates save prospects without accounts, use existing PDFs and can be undated',async()=>{
    const admin=await makeAdmin(),sent=captureEmails();
    const res=await req('/admin/bookings/new',{cookie:admin,form:{...quoteForm(),startDate:''}});
    assert.equal(res.status,302);assert.match(res.headers.get('location')!,/estimate-created/);
    const b=await prisma.booking.findFirstOrThrow({include:{estimate:true}});
    assert.equal(b.status,'QUOTED');assert.equal(b.userId,null);assert.equal(b.startDate,null);
    assert.equal(await prisma.user.count({where:{role:'CUSTOMER'}}),0);assert.equal(b.agreedToTerms,false);
    assert.equal((b.estimate!.snapshot as any).estimateOnly,true);assert.match((b.estimate!.snapshot as any).requestedStart,/confirmed/);
    const email=sent.find(x=>x.subject.includes('estimate #'));assert.ok(email);assert.match(email.text,/not reserved/);assert.match(email.text,/register.*same email/);
    assert.ok(b.estimate!.pdf.length>1000);
    const form=await(await req('/admin/bookings/new?estimate=1',{cookie:admin})).text();assert.match(form,/Previously quoted prospect/);assert.match(form,/prospect@example.test/);
    assert.match((await req('/admin/bookings/'+b.id+'/approve',{cookie:admin,form:{}})).headers.get('location')!,/estimate-details-required/);
  });

  test('estimates do not reserve stock, but accepting one rechecks availability and staff cannot bypass admin access',async()=>{
    const admin=await makeAdmin();
    await req('/admin/bookings/new',{cookie:admin,form:{...quoteForm('first@example.test'),estimateOnly:'',items:JSON.stringify([{id:'diesel-mixer-9-cu-ft',term:'daily',qty:2,periods:1}])}});
    const response=await req('/admin/bookings/new',{cookie:admin,form:quoteForm()});assert.equal(response.status,302);
    const b=await prisma.booking.findFirstOrThrow({where:{status:'QUOTED'}});
    await req('/admin/bookings/'+b.id+'/approve',{cookie:admin,form:{}});
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,'QUOTED');

    const customer=await signup();assert.equal((await req('/admin/bookings/new',{cookie:customer,form:quoteForm()})).status,302);
    assert.equal(await prisma.booking.count(),2);
  });

  test('verified registration claims matching paid guest rentals once and excludes unpaid estimates and other owners',async()=>{
    const admin=await makeAdmin();await req('/admin/bookings/new',{cookie:admin,form:quoteForm()});
    const b=await prisma.booking.findFirstOrThrow();
    await req('/admin/bookings/'+b.id+'/approve',{cookie:admin,form:{}});
    await req('/admin/bookings/'+b.id+'/paid',{cookie:admin,form:{amount:'5000'}});
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,'PAID');
    await req('/admin/bookings/new',{cookie:admin,form:quoteForm()});
    await prisma.booking.create({data:{customerName:'Already owned rental',customerEmail:'prospect@example.test',userId:(await prisma.user.findUniqueOrThrow({where:{email:'admin@example.com'}})).id,status:'PAID',amountPaidCents:100000,adminEditedAt:new Date(),requestText:'Historic',termsText:'Terms',signature:'Admin entry',initials:'-',agreedToTerms:false,paymentAck:false}});
    const sent=captureEmails(),registration=await req('/account/signup',{form:{name:'Registered Prospect',email:'prospect@example.test',phone:'3455550888',password:'longenough1'}});
    assert.equal(registration.status,302);
    const user=await prisma.user.findUniqueOrThrow({where:{email:'prospect@example.test'}});
    assert.equal(user.emailVerifiedAt,null);assert.equal((await rewardsForUser(user.id)).points,0);
    const verify=sent.find(m=>/account\/verify\?token=/.test(m.text));assert.ok(verify);
    const confirmation=await req(confirmPath(verify.text));assert.equal(confirmation.status,200);
    const linked=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(linked.userId,user.id);
    assert.equal((await rewardsForUser(user.id)).points,5000);assert.equal((await rewardsForUser(user.id)).tier,'Silver');
    const{claimGuestBookings}=await import('./guest-booking-claims.js');assert.equal(await prisma.$transaction(tx=>claimGuestBookings(tx,user.id)),0);
    assert.equal((await rewardsForUser(user.id)).points,5000);assert.equal(await prisma.booking.count({where:{userId:user.id}}),2);
    assert.equal((await req('/account/profile',{cookie:sessionCookie(registration)})).status,200);
  });

  test('existing verified customer estimates link by email and use earned rewards; mismatched account recipients are rejected',async()=>{
    await signup();const user=await prisma.user.update({where:{email:'kim@example.com'},data:{rewardCreditCents:600000}});
    const admin=await makeAdmin();assert.equal((await req('/admin/bookings/new',{cookie:admin,form:quoteForm('KIM@EXAMPLE.COM')})).status,302);
    const b=await prisma.booking.findFirstOrThrow();assert.equal(b.userId,user.id);assert.equal(b.discountPercent,5);assert.equal(b.status,'QUOTED');
    assert.equal((await req('/admin/bookings/new',{cookie:admin,form:{...quoteForm(),userId:String(user.id)}})).status,400);
  });


  test('admin can review a saved PDF and then send that estimate once without creating another number',async()=>{
    const admin=await makeAdmin(),sent=captureEmails();
    await req('/admin/bookings/new',{cookie:admin,form:{...quoteForm(),emailAction:'silent'}});
    const b=await prisma.booking.findFirstOrThrow({include:{estimate:true}});assert.equal(b.estimate!.emailSuppressed,true);assert.equal(sent.length,0);
    assert.equal((await req('/admin/bookings/'+b.id+'/documents/estimate',{cookie:admin})).status,200);
    const form={version:b.updatedAt.toISOString()};await req('/admin/bookings/'+b.id+'/send-estimate',{cookie:admin,form});
    await req('/admin/bookings/'+b.id+'/send-estimate',{cookie:admin,form});
    assert.equal(sent.filter(m=>m.subject.includes('estimate #')).length,1);assert.equal((await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}})).number,b.estimate!.number);
  });

  test('a verified company signup pools matching paid prospect history into that company without duplicating points',async()=>{
    const company=await prisma.company.create({data:{name:'Prospect Builders',nameKey:'prospectbuilders',domain:'prospectbuilders.ky'}});
    const admin=await makeAdmin();await req('/admin/bookings/new',{cookie:admin,form:quoteForm('staff@prospectbuilders.ky')});
    const b=await prisma.booking.findFirstOrThrow();await req('/admin/bookings/'+b.id+'/approve',{cookie:admin,form:{}});await req('/admin/bookings/'+b.id+'/paid',{cookie:admin,form:{amount:'6000'}});
    const sent=captureEmails();await req('/account/signup',{form:{name:'Company Prospect',email:'staff@prospectbuilders.ky',phone:'3455550888',password:'longenough1',company:company.name}});
    const verification=sent.find(m=>m.text.includes('/account/verify?token='));assert.ok(verification);await req(confirmPath(verification.text));
    const user=await prisma.user.findUniqueOrThrow({where:{email:'staff@prospectbuilders.ky'}});assert.equal(user.companyAccountId,company.id);
    const linked=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(linked.companyAccountId,company.id);assert.equal((await rewardsForUser(user.id)).points,6000);
    const other=await prisma.user.create({data:{name:'Other staff',email:'other@prospectbuilders.ky',passwordHash:'unused',emailVerifiedAt:new Date(),company:company.name,companyAccountId:company.id}});
    assert.equal((await rewardsForUser(other.id)).points,6000);
  });

  test("admin-created bookings price duration, reserve stock and do not forge a customer signature",async()=>{
    const customer=await signup(),admin=await makeAdmin();const user=await prisma.user.findUniqueOrThrow({where:{email:'kim@example.com'}});
    const form={userId:String(user.id),customerName:'Kim Ebanks',customerEmail:user.email,startDate:'2030-08-01',startTime:'08:00',area:'7 Mile Beach',siteAddress:'20 Work Road',rentalCollection:'pickup',jobDetails:'Extended crane service',items:JSON.stringify([{id:'rt40',term:'hourly',qty:6,periods:1,rate:145}])};
    const response=await req('/admin/bookings/new',{cookie:admin,form});assert.match(response.headers.get('location')!,/booking-created/);
    const b=await prisma.booking.findFirstOrThrow();assert.equal(b.userId,user.id);assert.equal(b.estimateCents,87000);assert.equal(b.rentalCollection,'delivery');assert.equal(b.agreedToTerms,false);assert.equal(b.paymentAck,false);assert.match(b.signature,/Not signed/);assert.equal(await prisma.bookingRevision.count(),1);assert.equal(await prisma.adminBookingNotice.count(),1);
    assert.match(await (await req('/account/profile',{cookie:customer})).text(),/Download estimate/);
    const blocked=await req('/api/bookings',{cookie:customer,json:{...booking,details:{startDate:'2030-08-01',startTime:'12:00',area:'7 Mile Beach',siteAddress:'Other job',items:[{id:'rt40',term:'hourly',qty:4},{id:'rt40',term:'hourly',qty:4}]}}});assert.equal(blocked.status,409);
  });
  test("admin edits reprice actual hours and confirmed payment, archive the original PDF and reject stale edits",async()=>{
    const customer=await signup(),admin=await makeAdmin();await req('/api/bookings',{cookie:customer,json:{...booking,details:{startDate:'2030-09-01',startTime:'08:00',area:'George Town',siteAddress:'Old address',items:[{id:'rt40',term:'daily',qty:1}]}}});
    let b=await prisma.booking.findFirstOrThrow();await prisma.booking.update({where:{id:b.id},data:{status:'PAID',amountPaidCents:150000,paidAt:new Date()}});b=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});
    const old=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});
    const form={version:b.updatedAt.toISOString(),userId:String(b.userId),customerName:b.customerName,customerEmail:b.customerEmail,startDate:'2030-09-01',startTime:'08:00',area:'George Town',siteAddress:'Corrected job site',rentalCollection:'delivery',paidAmount:'1020',reason:'Six actual hours worked, not a full day',items:JSON.stringify([{id:'rt40',term:'hourly',qty:6,periods:1,rate:145}])};
    const edited=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form});assert.match(edited.headers.get('location')!,/booking-edited/);
    const changed=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(changed.estimateCents,87000);assert.equal(changed.amountPaidCents,102000);assert.equal(changed.siteAddress,'Corrected job site');assert.equal(changed.signature,b.signature);assert.equal(changed.agreedToTerms,true);
    const archived=await prisma.estimateArchive.findUniqueOrThrow({where:{number:old.number}});assert.deepEqual(Buffer.from(archived.pdf),Buffer.from(old.pdf));const revised=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});assert.equal(revised.number,old.number+1);assert.equal((revised.snapshot as unknown as EstimateSnapshot).revisionOf,old.number);assert.equal(await prisma.bookingRevision.count(),1);
    assert.equal((await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form})).status,409);assert.equal(await prisma.estimateArchive.count(),1);
    assert.equal((await req(`/admin/bookings/${b.id}/estimates/${old.number}.pdf`,{cookie:admin})).status,200);assert.equal((await req(`/admin/bookings/${b.id}/estimates/${old.number}.pdf`,{cookie:customer})).status,302);
    assert.match(await (await req('/account/profile',{cookie:customer})).text(),/1,020/);
  });
  test("admins grant booking-only tier discounts without changing earned points or future eligibility",async()=>{
    const cookie=await signup(),admin=await makeAdmin();const user=await prisma.user.findUniqueOrThrow({where:{email:'kim@example.com'}});
    const form={userId:String(user.id),customerName:user.name,customerEmail:user.email,startDate:'2034-04-01',startTime:'08:00',area:'George Town',siteAddress:'Courtesy discount job',discountChoice:'Silver',tierDiscountReason:'Goodwill discount authorized by admin',items:JSON.stringify([{id:'rt40',term:'daily',qty:1,periods:1,rate:985},{id:'telehandler-operator',term:'hourly',qty:2,periods:1,rate:35}])};
    assert.match((await req('/admin/bookings/new',{cookie:admin,form})).headers.get('location')!,/booking-created/);let b=await prisma.booking.findFirstOrThrow();assert.equal(b.discountPercent,5);assert.equal(b.rewardTier,'Silver');assert.equal(b.estimateCents,100000);
    let e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),s=e.snapshot as unknown as EstimateSnapshot;assert.equal(s.discountCents,6000);assert.equal(s.totalCents,114500);assert.match((await prisma.bookingRevision.findFirstOrThrow()).reason,/Booking-only Silver tier \(5%\).*Goodwill/);
    assert.equal((await rewardsForUser(user.id)).tier,'Member');assert.equal((await rewardsForUser(user.id)).points,0);assert.equal((await prisma.user.findUniqueOrThrow({where:{id:user.id}})).rewardCreditCents,0);
    const edit={...form,version:b.updatedAt.toISOString(),reason:'Additional goodwill discount',discountChoice:'Platinum',tierDiscountReason:'Manager approved Platinum for this booking'};assert.match((await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form:edit})).headers.get('location')!,/booking-edited/);b=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(b.discountPercent,15);assert.equal(b.rewardTier,'Platinum');e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});s=e.snapshot as unknown as EstimateSnapshot;assert.equal(s.discountCents,18000);assert.equal(e.totalCents,102500);assert.equal(s.rows.at(-1)!.item,'Loyalty');assert.ok(await prisma.estimateArchive.findFirst({where:{bookingId:b.id}}));
    const earned={...form,version:b.updatedAt.toISOString(),reason:'Return to earned account tier',discountChoice:'earned',tierDiscountReason:''};assert.match((await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form:earned})).headers.get('location')!,/booking-edited/);b=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(b.discountPercent,0);assert.equal(b.rewardTier,'Member');assert.equal((await rewardsForUser(user.id)).points,0);
    await req('/api/bookings',{cookie,json:{...booking,discountChoice:'Platinum',discountPercent:15,rewardTier:'Platinum'}});const later=await prisma.booking.findFirstOrThrow({where:{id:{not:b.id}}});assert.equal(later.discountPercent,0);assert.equal(later.rewardTier,'Member');
  });

  test("adding a tier discount alone preserves a confirmed multi-day booking schedule",async()=>{
    const cookie=await signup(),admin=await makeAdmin();await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2034-08-01',startTime:'08:00',area:'George Town',items:[{id:'rt40',term:'daily',qty:1}]}}});let b=await prisma.booking.findFirstOrThrow();b=await prisma.booking.update({where:{id:b.id},data:{scheduleStart:new Date('2034-08-01T00:00:00Z'),scheduleEnd:new Date('2034-08-03T00:00:00Z')}});
    const form={version:b.updatedAt.toISOString(),userId:String(b.userId),customerName:b.customerName,customerEmail:b.customerEmail,startDate:'2034-08-01',startTime:'08:00',area:'George Town',siteAddress:'Same scheduled job',reason:'Booking goodwill discount only',discountChoice:'Gold',tierDiscountReason:'Gold for this job only',items:JSON.stringify((b.items as any[]).map(l=>({id:l.id,term:l.term,qty:l.qty,periods:l.periods??1,rate:l.rate})))};
    assert.match((await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form})).headers.get('location')!,/booking-edited/);const changed=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(changed.discountPercent,10);assert.equal(changed.scheduleStart!.toISOString(),b.scheduleStart!.toISOString());assert.equal(changed.scheduleEnd!.toISOString(),b.scheduleEnd!.toISOString());
  });

  test("booking tier overrides require admin access, a valid tier and an audit reason",async()=>{
    const cookie=await signup(),admin=await makeAdmin();const form={customerName:'Guest',customerEmail:'guest@example.com',startDate:'2034-06-01',startTime:'08:00',area:'George Town',siteAddress:'Discount validation',items:JSON.stringify([{id:'rt40',term:'daily',qty:1,periods:1,rate:985}]),discountChoice:'Platinum',tierDiscountReason:''};
    assert.equal((await req('/admin/bookings/new',{cookie,form:{...form,tierDiscountReason:'Unauthorized'}})).status,302);assert.equal(await prisma.booking.count(),0);
    assert.equal((await req('/admin/bookings/new',{cookie:admin,form})).status,400);assert.equal((await req('/admin/bookings/new',{cookie:admin,form:{...form,discountChoice:'100%',tierDiscountReason:'Invalid tier'}})).status,400);assert.equal((await req('/admin/bookings/new',{cookie:admin,form:{...form,discountChoice:'keep'}})).status,400);assert.equal(await prisma.booking.count(),0);
  });

  test("admin splits a rain-shortened boom truck job into dated hourly and daily sessions with actual prices",async()=>{
    const cookie=await signup(),other=await signup('other@sessions.ky'),admin=await makeAdmin();
    await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2032-12-01',startTime:'08:00',area:'George Town',siteAddress:'Original site',items:[{id:'national1400',term:'daily',qty:1}]}}});let b=await prisma.booking.findFirstOrThrow();
    await prisma.booking.update({where:{id:b.id},data:{status:'PAID',amountPaidCents:150000,paidAt:new Date()}});b=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});const old=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});
    const items=[{id:'national1400',term:'hourly',qty:7.5,periods:1,rate:150,amount:1050,sessionStart:'2032-12-01T08:00',sessionEnd:'2032-12-01T15:30'},{id:'national1400',term:'daily',qty:1,periods:1,rate:1200,sessionStart:'2032-12-02T07:00',sessionEnd:'2032-12-02T17:00'}];
    const form={version:b.updatedAt.toISOString(),userId:String(b.userId),customerName:b.customerName,customerEmail:b.customerEmail,startDate:'2032-12-01',startTime:'08:00',area:'George Town',siteAddress:'Rain affected job',paidAmount:'1500',reason:'Rain stopped first day at 15:30; returned next day at daily rate',items:JSON.stringify(items)};
    const response=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form});assert.match(response.headers.get('location')!,/booking-edited/);
    const changed=await prisma.booking.findUniqueOrThrow({where:{id:b.id}}),lines=changed.items as any[];assert.equal(lines[0].qty,7.5);assert.equal(lines[0].amount,1050);assert.equal(lines[0].rate,150);assert.equal(lines[0].amountOverride,true);assert.equal(lines[1].amount,1200);assert.equal(lines[0].sessionEnd,'2032-12-01T15:30');assert.equal(lines[1].sessionStart,'2032-12-02T07:00');assert.equal(changed.estimateCents,225000);assert.equal(changed.amountPaidCents,150000);
    const revised=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),snapshot=revised.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.totalCents,240000);assert.equal(snapshot.deliveryCents,15000);assert.equal(snapshot.rows.filter(r=>r.item==='Delivery').length,1);assert.match(snapshot.rows[0].description,/2032-12-01 08:00 to 2032-12-01 15:30/);assert.equal(snapshot.rows[0].rate,'150.00');assert.equal(snapshot.rows[0].total,'1,050.00');assert.ok(await prisma.estimateArchive.findUnique({where:{number:old.number}}));assert.equal((await rewardsForUser(b.userId!)).points,1500);assert.equal(await prisma.paymentReceipt.count(),1);
    const payload=(startDate:string,startTime:string)=>({...booking,details:{startDate,startTime,items:[{id:'national1400',term:'hourly',qty:4}]}});
    assert.equal((await req('/api/bookings',{cookie:other,json:payload('2032-12-01','14:00')})).status,409);
    await req('/api/bookings',{cookie:other,json:payload('2032-12-01','16:00')});assert.equal(await prisma.booking.count(),2);
    assert.equal((await req('/api/bookings',{cookie:other,json:payload('2032-12-02','16:00')})).status,409);
    await req('/api/bookings',{cookie:other,json:payload('2032-12-02','18:00')});assert.equal(await prisma.booking.count(),3);
    const bad=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form:{...form,version:changed.updatedAt.toISOString(),items:JSON.stringify([{...items[0],sessionEnd:'2032-12-01T07:00'}])}});assert.equal(bad.status,400);assert.equal(await prisma.bookingRevision.count(),1);
    assert.match((await req(`/admin/bookings/${b.id}/schedule`,{cookie:admin,form:{scheduleStart:'2032-12-03'}})).headers.get('location')!,/edit-sessions/);
  });

  test("session overlaps are rejected atomically and customers cannot post admin session or price overrides",async()=>{
    const cookie=await signup(),admin=await makeAdmin();await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2032-10-01',startTime:'08:00',items:[{id:'national1400',term:'hourly',qty:4,rate:1,amount:1,sessionStart:'2032-09-01T08:00',sessionEnd:'2032-09-01T09:00'}]}}});const b=await prisma.booking.findFirstOrThrow();const l=(b.items as any[])[0];assert.equal(l.sessionStart,undefined);assert.equal(l.amountOverride,undefined);assert.notEqual(l.amount,1);
    const form={version:b.updatedAt.toISOString(),userId:String(b.userId),customerName:b.customerName,customerEmail:b.customerEmail,startDate:'2032-10-01',startTime:'08:00',area:'George Town',siteAddress:'Session site',reason:'Invalid overlap test',items:JSON.stringify([{id:'national1400',term:'hourly',qty:4,periods:1,rate:150,sessionStart:'2032-10-01T08:00',sessionEnd:'2032-10-01T12:00'},{id:'national1400',term:'daily',qty:1,periods:1,rate:1200,sessionStart:'2032-10-01T11:00',sessionEnd:'2032-10-01T17:00'}])};
    assert.equal((await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form})).status,409);assert.equal(await prisma.bookingRevision.count(),0);assert.equal(await prisma.estimateArchive.count(),0);assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).adminEditedAt,null);
  });

  test("admin multi-day quantities use stock units rather than days and conflicts roll back revisions",async()=>{
    await prisma.product.update({where:{id:'plumwall'},data:{availableQuantity:300}}); // Explicit capacity fixture.

    const admin=await makeAdmin();const form={customerName:'Manual customer',customerEmail:'manual@example.com',startDate:'2030-10-01',startTime:'08:00',area:'George Town',siteAddress:'Brace job',items:JSON.stringify([{id:'plumwall',term:'daily',qty:100,periods:3,rate:2}])};
    assert.match((await req('/admin/bookings/new',{cookie:admin,form})).headers.get('location')!,/booking-created/);const b=await prisma.booking.findFirstOrThrow();assert.equal(b.estimateCents,60000);
    const second={...form,items:JSON.stringify([{id:'plumwall',term:'daily',qty:200,periods:1,rate:2}])};assert.match((await req('/admin/bookings/new',{cookie:admin,form:second})).headers.get('location')!,/booking-created/);
    const blocked=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form:{...form,version:b.updatedAt.toISOString(),reason:'More braces',items:JSON.stringify([{id:'plumwall',term:'daily',qty:101,periods:3,rate:2}])}});assert.equal(blocked.status,409);assert.equal(await prisma.estimateArchive.count(),0);assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).estimateCents,60000);
    const later={...form,startDate:'2030-10-04',items:JSON.stringify([{id:'plumwall',term:'daily',qty:300,periods:1,rate:2}])};assert.match((await req('/admin/bookings/new',{cookie:admin,form:later})).headers.get('location')!,/booking-created/);
  });
  test("admin push subscriptions are admin-only, endpoint-validated and private keys never leave the server",async()=>{
    const customer=await signup(),admin=await makeAdmin();assert.equal((await req('/admin/push/state',{cookie:customer})).status,403);assert.equal((await req('/admin/push/state')).status,401);
    const keys=webPush.generateVAPIDKeys();process.env.WEB_PUSH_PUBLIC_KEY=keys.publicKey;process.env.WEB_PUSH_PRIVATE_KEY=keys.privateKey;
    const state=await (await req('/admin/push/state',{cookie:admin})).text();assert.match(state,/configured/);assert.ok(!state.includes(keys.privateKey));
    const sub={endpoint:'https://web.push.apple.com/test-ccc-admin',keys:{p256dh:keys.publicKey,auth:Buffer.alloc(16,1).toString('base64url')}};
    assert.equal((await req('/admin/push/subscribe',{cookie:admin,json:{...sub,endpoint:'https://127.0.0.1/private'}})).status,400);
    assert.equal((await req('/admin/push/subscribe',{cookie:admin,json:sub})).status,200);assert.equal(await prisma.adminPushSubscription.count(),1);
    assert.equal((await req('/admin/push/unsubscribe',{cookie:customer,json:{endpoint:sub.endpoint}})).status,403);assert.equal(await prisma.adminPushSubscription.count(),1);
    await req('/admin/push/unsubscribe',{cookie:admin,json:{endpoint:sub.endpoint}});assert.equal(await prisma.adminPushSubscription.count(),0);
  });
  test("verified signups queue one private admin push and share badge counts with bookings",async()=>{
    const admin=await makeAdmin(),a=await prisma.user.findFirstOrThrow({where:{role:'ADMIN'}}),keys=webPush.generateVAPIDKeys();
    await prisma.adminPushSubscription.create({data:{adminId:a.id,endpoint:'https://web.push.apple.com/signup-test',p256dh:keys.publicKey,auth:Buffer.alloc(16).toString('base64url')}});
    const emails=captureEmails();
    const registration=await req('/account/signup',{form:{name:'Private Customer',email:'private-push@example.com',phone:'3455550193',password:'longenough1'}});
    const customer=await prisma.user.findUniqueOrThrow({where:{email:'private-push@example.com'}});
    await prisma.$transaction(tx=>queueAdminSignupNotices(tx,customer.id));
    assert.equal(await prisma.adminBookingNotice.count(),0,'no signup push before email verification');
    const link=confirmPath(emails[0].text);await req(link);
    assert.equal(await prisma.adminBookingNotice.count(),1);assert.equal(await prisma.adminPushDelivery.count(),1);
    await prisma.$transaction(tx=>queueAdminSignupNotices(tx,customer.id));
    assert.equal((await req(link)).status,400);assert.equal(await prisma.adminBookingNotice.count(),1);assert.equal(await prisma.adminPushDelivery.count(),1);
    process.env.WEB_PUSH_PUBLIC_KEY=keys.publicKey;process.env.WEB_PUSH_PRIVATE_KEY=keys.privateKey;
    const bodies:string[]=[];const sender=(async(_sub:unknown,body:unknown)=>{bodies.push(String(body));return{statusCode:201,body:'',headers:{}};})as unknown as typeof webPush.sendNotification;
    await deliverAdminPushNotifications(sender);
    assert.equal(bodies.length,1);const payload=JSON.parse(bodies[0]);assert.equal(payload.kind,'customer-signup');assert.equal(payload.url,`/admin/customers/${customer.id}`);assert.equal(payload.unreadCount,1);assert.ok(!bodies[0].includes(customer.email));assert.ok(!bodies[0].includes(customer.name));
    delete process.env.WEB_PUSH_PUBLIC_KEY;delete process.env.WEB_PUSH_PRIVATE_KEY;
    await req('/api/bookings',{cookie:sessionCookie(registration),json:booking});
    assert.equal((await(await req('/admin/push/state',{cookie:admin})).json()).unreadCount,2);
    assert.match(await(await req(`/admin/customers/${customer.id}`,{cookie:admin})).text(),new RegExp(`data-read-customers="${customer.id}"`));
    await req('/admin/push/seen',{cookie:admin,json:{customerIds:[customer.id]}});
    assert.equal((await(await req('/admin/push/state',{cookie:admin})).json()).unreadCount,1);
    assert.equal((await prisma.adminBookingNotice.findFirstOrThrow({where:{bookingId:{not:null}}})).readAt,null);
  });

  test("new bookings queue durable admin push, retry without duplicate jobs, and viewing clears only that admin's unread badge",async()=>{
    const customer=await signup(),admin=await makeAdmin();const a=await prisma.user.findFirstOrThrow({where:{role:'ADMIN'}}),keys=webPush.generateVAPIDKeys();
    await prisma.adminPushSubscription.create({data:{adminId:a.id,endpoint:'https://web.push.apple.com/test-device',p256dh:keys.publicKey,auth:Buffer.alloc(16).toString('base64url')}});
    await req('/api/bookings',{cookie:customer,json:booking});assert.equal(await prisma.adminBookingNotice.count(),1);assert.equal(await prisma.adminPushDelivery.count(),1);
    process.env.WEB_PUSH_PUBLIC_KEY=keys.publicKey;process.env.WEB_PUSH_PRIVATE_KEY=keys.privateKey;
    const bodies:string[]=[];const failSender=(async(_sub:unknown,body:unknown)=>{bodies.push(String(body));throw {statusCode:503};}) as unknown as typeof webPush.sendNotification;
    await deliverAdminPushNotifications(failSender);assert.equal((await prisma.adminPushDelivery.findFirstOrThrow()).attempts,1);
    await prisma.adminPushDelivery.updateMany({data:{nextAttemptAt:new Date(0)}});
    const sender=(async(_sub:unknown,body:unknown)=>{bodies.push(String(body));return {statusCode:201,body:'',headers:{}};}) as unknown as typeof webPush.sendNotification;
    await deliverAdminPushNotifications(sender);assert.ok((await prisma.adminPushDelivery.findFirstOrThrow()).sentAt);assert.equal(JSON.parse(bodies[1]).unreadCount,1);assert.ok(!bodies[1].includes('kim@example.com'));
    await deliverAdminPushNotifications(sender);assert.equal(bodies.length,2);
    assert.equal((await (await req('/admin/push/state',{cookie:admin})).json()).unreadCount,1);
    await req('/admin/push/seen',{cookie:admin,json:{bookingIds:[1]}});assert.equal((await (await req('/admin/push/state',{cookie:admin})).json()).unreadCount,0);
  });

  test("registered company loyalty accounts show saved logos above company and department names",async()=>{
    const admin=await makeAdmin();const co=await prisma.company.create({data:{name:'Logo Builders',nameKey:'logobuilders',domain:'logo-builders.ky'}});
    const sub=await prisma.subCompany.create({data:{companyId:co.id,name:'Logo Department',nameKey:'logodepartment',group:'Departments'}});
    await prisma.companyLogo.createMany({data:[{key:`company:${co.id}`,data:new Uint8Array([1,2,3]),manual:true},{key:`subcompany:${sub.id}`,data:new Uint8Array([4,5,6]),manual:true}]});
    const page=await(await req('/admin/companies',{cookie:admin})).text();
    assert.match(page,/alt="Logo Builders logo"[^>]*>[\s\S]*?<h3>Logo Builders<\/h3>/);assert.match(page,/alt="Logo Department logo"[^>]*>[\s\S]*?<h4>Logo Department<\/h4>/);
    assert.ok(page.includes(`company%3A${co.id}`));assert.ok(page.includes(`subcompany%3A${sub.id}`));
    assert.equal((await req('/admin/companies')).status,302);
  });
  test("rental rewards API supplies verified company badge, membership date and real tier progress",async()=>{
    const cookie=await signup('member@badge-test.ky');
    const company=await prisma.company.create({data:{name:'Badge Builders',nameKey:'badgebuilders',domain:'badge-test.ky',rewardCreditCents:1600000}});
    await prisma.user.update({where:{email:'member@badge-test.ky'},data:{company:company.name,companyAccountId:company.id,createdAt:new Date('2026-09-05T17:00:00Z')}});
    await prisma.companyLogo.create({data:{key:`company:${company.id}`,data:new Uint8Array([1,2,3]),manual:true}});
    const response=await req('/api/rewards',{cookie}),data=await response.json();assert.equal(response.status,200);assert.match(response.headers.get('cache-control')||'',/no-store/);
    assert.equal(data.profile.memberSince,'5th September 2026');assert.equal(data.profile.companyDisplayName,'Badge Builders');assert.equal(data.brand.name,'Badge Builders');assert.match(data.brand.logoUrl,/company%3A/);
    assert.equal(data.rewards.points,16000);assert.equal(data.rewards.tier,'Gold');assert.equal(data.rewards.progressPercent,10);assert.equal(data.rewards.nextTier,'Platinum');assert.equal(data.rewards.amountToNextCents,900000);assert.equal(data.rewards.pendingPoints,0);
  });
  test("admin customer list and profiles display company logos and the actual member since date",async()=>{
    const cookie=await signup('ric@paragon-brand-test.ky');
    const co=await prisma.company.create({data:{name:'Paragon Builders',nameKey:'paragonbuilders',domain:'paragon-brand-test.ky'}});
    const u=await prisma.user.update({where:{email:'ric@paragon-brand-test.ky'},data:{name:'Ric Hurlstone',company:co.name,companyAccountId:co.id,createdAt:new Date('2026-09-05T17:00:00Z')}});
    await prisma.companyLogo.create({data:{key:`company:${co.id}`,data:new Uint8Array([1,2,3]),manual:true}});
    const admin=await makeAdmin();
    for(const path of ['/admin/customers',`/admin/customers/${u.id}`]){const page=await(await req(path,{cookie:admin})).text();assert.match(page,/Paragon Builders logo/);assert.match(page,/company%3A/);assert.match(page,/Member since 5th September 2026/);assert.match(page,/Ric Hurlstone/);}
    const profile=await(await req('/account/profile',{cookie})).text();assert.match(profile,/Ric Hurlstone \(Paragon Builders\)/);assert.match(profile,/Member since 5th September 2026/);
    await prisma.companyLogo.deleteMany();const noLogo=await(await req('/admin/customers',{cookie:admin})).text();assert.match(noLogo,/admin-company-initials/);assert.doesNotMatch(noLogo,/Paragon Builders logo/);
  });
  test("verified staff see their own company logo on the rewards badge without changing points",async()=>{
    const cookie=await signup('kim@brand-example.ky');
    const co=await prisma.company.create({data:{name:'Brand Example Ltd',nameKey:'brandexample',domain:'brand-example.ky',rewardCreditCents:500000}});
    await prisma.user.update({where:{email:'kim@brand-example.ky'},data:{company:co.name,companyAccountId:co.id}});
    await prisma.companyLogo.create({data:{key:`company:${co.id}`,data:new Uint8Array([1,2,3]),manual:true}});
    const profile=await (await req('/account/profile',{cookie})).text();assert.match(profile,/Brand Example Ltd logo/);assert.match(profile,/company-rewards-brand/);assert.match(profile,/company%3A/);assert.equal((await prisma.company.findUniqueOrThrow({where:{id:co.id}})).rewardCreditCents,500000);
    const other=await signup('staff@brand-example.ky');await prisma.user.update({where:{email:'staff@brand-example.ky'},data:{company:co.name,companyAccountId:co.id}});assert.match(await (await req('/account/profile',{cookie:other})).text(),/Brand Example Ltd logo/);
    const outsider=await signup('wrong@other-domain.ky');await prisma.user.update({where:{email:'wrong@other-domain.ky'},data:{company:co.name,companyAccountId:co.id}});assert.doesNotMatch(await (await req('/account/profile',{cookie:outsider})).text(),/class="company-rewards-brand"/);
    await prisma.user.update({where:{email:'kim@brand-example.ky'},data:{emailVerifiedAt:null}});assert.doesNotMatch(await (await req('/account/profile',{cookie})).text(),/class="company-rewards-brand"/);
  });
  test("missing logos show company initials and department logo overrides leave separate rewards unchanged",async()=>{
    const cookie=await signup('kim@brand-example.ky');const co=await prisma.company.create({data:{name:'Brand Example',nameKey:'brandexample',domain:'brand-example.ky',poolSubcompanyRewards:false}});
    const sub=await prisma.subCompany.create({data:{companyId:co.id,name:'Engineering Department',nameKey:'engineeringdepartment',group:'Departments',rewardCreditCents:80000}});
    await prisma.user.update({where:{email:'kim@brand-example.ky'},data:{company:co.name,companyAccountId:co.id,subCompanyId:sub.id}});
    let page=await (await req('/account/profile',{cookie})).text();assert.match(page,/company-rewards-initials/);assert.match(page,/Engineering Department/);assert.doesNotMatch(page,/Engineering Department logo/);
    await prisma.companyLogo.create({data:{key:`subcompany:${sub.id}`,data:new Uint8Array([1,2,3]),manual:true}});
    page=await (await req('/account/profile',{cookie})).text();assert.match(page,/Engineering Department logo/);assert.match(page,/subcompany%3A/);assert.equal((await prisma.subCompany.findUniqueOrThrow({where:{id:sub.id}})).rewardCreditCents,80000);
  });
  test("only admins can upload company logo artwork and uploads are rasterized before being served",async()=>{
    const customer=await signup();const admin=await makeAdmin();const co=await prisma.company.create({data:{name:'Private Brand',nameKey:'privatebrand',ownerEmail:'owner@example.com'}});
    const upload=async(cookie:string,data:string)=>{const form=new FormData();form.set('logo',new File([data],'logo.svg',{type:'image/svg+xml'}));return app.request(`/admin/companies/${co.id}/logo`,{method:'POST',headers:{cookie},body:form});};
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>';
    const denied=await upload(customer,svg);assert.equal(denied.status,302);assert.match(denied.headers.get('location')!,/not-admin/);assert.equal(await prisma.companyLogo.count(),0);
    assert.match((await upload(admin,'not an image')).headers.get('location')!,/logo=invalid/);
    assert.match((await upload(admin,svg)).headers.get('location')!,/logo=saved/);
    const image=await req(`/company-logos/${encodeURIComponent(`company:${co.id}`)}`);assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/webp');const bytes=Buffer.from(await image.arrayBuffer());assert.equal(bytes.subarray(8,12).toString(),'WEBP');assert.doesNotMatch(bytes.toString(),/<svg/);
    const logo=await prisma.companyLogo.findUniqueOrThrow({where:{key:`company:${co.id}`}});assert.equal(logo.manual,true);
  });

  test("unavailable boom trucks recommend the other truck only when the full requested window fits",async()=>{
    const cookie=await signup();const payload=(id:string)=>({...booking,details:{startDate:'2030-06-10',startTime:'08:00',items:[{id,term:'hourly',qty:4}]}});
    assert.equal((await req('/api/bookings',{cookie,json:payload('altec2595')})).status,503);
    const conflict=await req('/api/bookings',{cookie,json:payload('altec2595')});assert.equal(conflict.status,409);
    const result=await conflict.json();assert.match(result.error,/Already booked/);assert.equal(result.alternatives.length,1);assert.equal(result.alternatives[0].id,'national1400');assert.equal(result.alternatives[0].replaceId,'altec2595');assert.match(result.alternatives[0].spec,/33 ton/);
    assert.equal((await req('/api/bookings',{cookie,json:payload('national1400')})).status,503);
    const both=await (await req('/api/bookings',{cookie,json:payload('altec2595')})).json();assert.deepEqual(both.alternatives,[]);assert.equal(both.nextAvailable.time,'12:00');
  });
  test("recommendations exclude equipment busy later in the period, unsupported terms and incompatible attachments",async()=>{
    const cookie=await signup();const payload=(id:string,time:string)=>({...booking,details:{startDate:'2030-06-20',startTime:time,items:[{id,term:'hourly',qty:4}]}});
    await req('/api/bookings',{cookie,json:payload('altec2595','08:00')});await req('/api/bookings',{cookie,json:payload('national1400','10:00')});
    assert.deepEqual((await (await req('/api/bookings',{cookie,json:payload('altec2595','08:00')})).json()).alternatives,[]);
    await prisma.booking.updateMany({data:{status:'CANCELLED'}});
    await req('/api/bookings',{cookie,json:payload('national1400','08:00')});
    const basket=payload('national1400','08:00');basket.details.items.push({id:'national-manbasket',term:'daily',qty:1});
    assert.deepEqual((await (await req('/api/bookings',{cookie,json:basket})).json()).alternatives,[]);
    await prisma.product.update({where:{id:'altec2595'},data:{rates:{daily:100}}});
    assert.deepEqual((await (await req('/api/bookings',{cookie,json:payload('national1400','08:00')})).json()).alternatives,[]);
  });
  test("tool recommendations stay within the same equipment function",async()=>{
    const cookie=await signup();const payload=(id:string,qty:number)=>({...booking,details:{startDate:'2030-06-22',startTime:'08:00',items:[{id,term:'daily',qty}]}});
    await req('/api/bookings',{cookie,json:payload('fs600',3)});
    const choices=(await (await req('/api/bookings',{cookie,json:payload('fs600',1)})).json()).alternatives;assert.deepEqual(choices.map((a:{id:string})=>a.id),['fr800c']);
    await req('/api/bookings',{cookie,json:payload('palletjacks',2)});
    assert.deepEqual((await (await req('/api/bookings',{cookie,json:payload('palletjacks',1)})).json()).alternatives,[]);
  });
  test("inventory restores automatically exactly at rental end without changing stock, payment or loyalty history",async()=>{
    const cookie=await signup();const payload={...booking,details:{startDate:'2030-06-25',startTime:'08:00',items:[{id:'national1400',term:'hourly',qty:4}]}};
    await req('/api/bookings',{cookie,json:payload});await prisma.booking.updateMany({data:{status:'PAID',amountPaidCents:10000,paidAt:new Date('2030-06-25T12:00:00Z')}});
    const before=await inventoryNow(prisma,Date.parse('2030-06-25T16:59:59Z'));assert.deepEqual(before.national1400,{total:1,available:0});
    const after=await inventoryNow(prisma,Date.parse('2030-06-25T17:00:00Z'));assert.deepEqual(after.national1400,{total:1,available:1});
    assert.equal((await prisma.booking.findFirstOrThrow()).status,'PAID');assert.equal((await prisma.booking.findFirstOrThrow()).amountPaidCents,10000);
    assert.equal((await prisma.product.findUniqueOrThrow({where:{id:'national1400'}})).availableQuantity,1);
    const inventory=await req('/api/inventory');assert.equal(inventory.status,200);assert.match(inventory.headers.get('cache-control')!,/no-store/);assert.equal((await inventory.json()).inventory.plumwall.total,350);
  });

  test('ICF stock correction releases confirmed brace returns without changing other rentals or money',async()=>{
    const fields={customerName:'Brace customer',customerEmail:'braces@example.test',requestText:'',termsText:'Terms',signature:'B',initials:'B',agreedToTerms:true,paymentAck:true,status:'PAID' as const,amountPaidCents:33000,paidAt:new Date('2026-12-01T12:00Z'),startDate:new Date('2026-12-01'),startTime:'08:00',createdAt:new Date('2026-12-01T12:00Z')};
    const b=await prisma.booking.create({data:{...fields,items:[{id:'plumwall',term:'monthly',qty:165,rate:2,amount:330},{id:'palletjacks',term:'monthly',qty:1,rate:20,amount:20}]}});
    const future=await prisma.booking.create({data:{...fields,startDate:new Date('2027-01-10'),items:[{id:'plumwall',term:'daily',qty:100}]}});
    const sql=readFileSync('prisma/migrations/20261208010500_icf_stock_and_confirmed_returns/migration.sql','utf8').replace(/--[^\n]*/g,'');
    await prisma.$transaction(async tx=>{for(const q of sql.split(';').map(s=>s.trim()).filter(s=>s.startsWith('UPDATE')))await tx.$executeRawUnsafe(q);});
    const saved=await prisma.booking.findUniqueOrThrow({where:{id:b.id}}),items=saved.items as any[];assert.equal(saved.status,'PAID');assert.equal(saved.amountPaidCents,33000);assert.equal(items[0].qty,165);assert.equal(items[0].amount,330);assert.equal(items[0].inventoryReturnedAt,'2026-12-08T01:03:54.000Z');assert.equal(items[1].inventoryReturnedAt,undefined);assert.equal(((await prisma.booking.findUniqueOrThrow({where:{id:future.id}})).items as any[])[0].inventoryReturnedAt,undefined);
    const now=await inventoryNow(prisma,Date.parse('2026-12-08T01:04Z'));assert.deepEqual(now.plumwall,{total:350,available:350});assert.equal(now.palletjacks.available,now.palletjacks.total-1);
  });
  test("inventory prevents simultaneous boom truck bookings and offers the next whole-hour start",async()=>{
    const a=await signup(),b=await signup('second@example.com');
    const payload={...booking,details:{startDate:'2030-06-01',startTime:'08:00',items:[{id:'national1400',term:'hourly',qty:4}]}};
    const responses=await Promise.all([req('/api/bookings',{cookie:a,json:payload}),req('/api/bookings',{cookie:b,json:payload})]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[409,503]);
    const blocked=await responses.find(r=>r.status===409)!.json();assert.equal(blocked.nextAvailable.time,'12:00');assert.equal(blocked.nextAvailable.date,'2030-06-01');
    assert.equal(await prisma.booking.count(),1);
    assert.equal((await req('/api/bookings',{cookie:b,json:{...payload,details:{...payload.details,startTime:'12:00'}}})).status,503);
  });
  test("pooled inventory allows three hundred ICF braces but rejects excess and duplicate cart lines",async()=>{
    await prisma.product.update({where:{id:'plumwall'},data:{availableQuantity:300}}); // Explicit capacity fixture.

    const cookie=await signup();
    const payload=(qty:number)=>({...booking,details:{startDate:'2030-07-01',startTime:'08:00',items:[{id:'plumwall',term:'daily',qty}]}});
    assert.equal((await req('/api/bookings',{cookie,json:payload(100)})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload(100)})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload(101)})).status,409);
    assert.equal((await req('/api/bookings',{cookie,json:payload(100)})).status,503);
    const full=await req('/api/bookings',{cookie,json:payload(1)});assert.equal(full.status,409);assert.equal((await full.json()).nextAvailable.date,'2030-07-02');
    const excessive=await req('/api/bookings',{cookie,json:payload(301)});assert.equal(excessive.status,409);assert.equal((await excessive.json()).nextAvailable,null);
    const duplicate=payload(200);duplicate.details.startDate='2030-07-10';duplicate.details.items.push({id:'plumwall',term:'daily',qty:101});
    assert.equal((await req('/api/bookings',{cookie,json:duplicate})).status,409);
    await prisma.booking.updateMany({data:{status:'CANCELLED'}});
    assert.equal((await req('/api/bookings',{cookie,json:payload(300)})).status,503);
  });
  test("weekly and monthly rentals, unknown stock, unavailable items and missing dates are guarded",async()=>{
    const cookie=await signup();const payload={...booking,details:{startDate:'2030-08-01',startTime:'08:00',items:[{id:'altec2595',term:'weekly',qty:1}]}};
    assert.equal((await req('/api/bookings',{cookie,json:payload})).status,503);
    const blocked=await req('/api/bookings',{cookie,json:{...payload,details:{...payload.details,startDate:'2030-08-03'}}});assert.equal(blocked.status,409);assert.equal((await blocked.json()).nextAvailable.date,'2030-08-08');
    assert.equal((await req('/api/bookings',{cookie,json:{...payload,details:{...payload.details,startDate:null}}})).status,400);
    assert.equal((await req('/api/bookings',{cookie,json:{...payload,details:{...payload.details,items:[{id:'missing-item',term:'daily',qty:1}]}}})).status,400);
    const monthly={...payload,details:{...payload.details,startDate:'2030-09-01',items:[{id:'g25',term:'monthly',qty:1}]}};
    assert.equal((await req('/api/bookings',{cookie,json:monthly})).status,503);
    const monthBlocked=await req('/api/bookings',{cookie,json:{...monthly,details:{...monthly.details,startDate:'2030-09-29'}}});assert.equal(monthBlocked.status,409);assert.equal((await monthBlocked.json()).nextAvailable.date,'2030-10-01');
    const unknown={...payload,details:{...payload.details,items:[{id:'lowboy',term:'daily',qty:2}]}};assert.equal((await req('/api/bookings',{cookie,json:unknown})).status,409);
    await prisma.product.update({where:{id:'altec2595'},data:{availableQuantity:0}});
    assert.equal((await req('/api/bookings',{cookie,json:{...payload,details:{...payload.details,startDate:'2030-10-01'}}})).status,409);
  });

  test("checkout saves a numbered private PDF with customer details, delivery and the rounded discount", async () => {
    const customer=await signup();await prisma.user.update({where:{email:"kim@example.com"},data:{rewardCreditCents:500000}});
    await prisma.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:523},update:{lastNumber:523}});
    await prisma.product.update({where:{id:"rt40"},data:{rates:{daily:985}}});
    const response=await req("/api/bookings",{cookie:customer,json:{...booking,customerEmail:"wrong@example.com",details:{billingAddress:"123 Customer Road, George Town",jobDetails:"Lift roof materials",phone:"345 555 0100",company:"Customer Company",startDate:"2030-05-15",startTime:"08:00",area:"7 Mile Beach",siteAddress:"50 Job Site Road",items:[{id:"rt40",term:"daily",qty:1}]}}});
    const body=await response.json();assert.equal(body.estimateNumber,524);assert.equal(body.estimateUrl,"/account/bookings/1/estimate.pdf");
    const estimate=await prisma.estimate.findUniqueOrThrow({where:{number:524}});const snapshot=estimate.snapshot as unknown as EstimateSnapshot;
    assert.equal(estimate.emailRecipient,"kim@example.com");assert.equal(snapshot.rows.at(-1)?.item,"Loyalty");assert.equal(snapshot.discountCents,6000);assert.equal(snapshot.deliveryCents,20000);assert.equal(estimate.totalCents,112500);
    assert.equal(snapshot.billingAddress,"123 Customer Road, George Town");assert.equal(snapshot.requestedStart,"15 May 2030 at 08:00 (Cayman time)");assert.equal(snapshot.location,"50 Job Site Road, 7 Mile Beach");assert.equal(snapshot.jobDetails,"Lift roof materials");
    assert.equal(snapshot.date,estimate.createdAt.toLocaleDateString("en-GB",{timeZone:"America/Cayman",day:"numeric",month:"short",year:"numeric"}));
    const pdf=await PDFDocument.load(estimate.pdf);assert.equal(pdf.getTitle(),"Cayman Crane Estimate 524");assert.ok(pdf.getPageCount()>=1);
    const download=await req(body.estimateUrl,{cookie:customer});assert.equal(download.status,200);assert.equal(download.headers.get("content-type"),"application/pdf");assert.match(download.headers.get("cache-control")!,/private, no-store/);assert.deepEqual(Buffer.from(await download.arrayBuffer()),Buffer.from(estimate.pdf));
    await prisma.product.update({where:{id:"rt40"},data:{rates:{daily:9999}}});assert.deepEqual(Buffer.from(await (await req(body.estimateUrl,{cookie:customer})).arrayBuffer()),Buffer.from(estimate.pdf));
    const other=await signup("other@example.com");assert.equal((await req(body.estimateUrl,{cookie:other})).status,404);assert.equal((await req(body.estimateUrl)).status,302);
    const admin=await makeAdmin();assert.equal((await req(body.estimateUrl,{cookie:admin})).status,200);
    assert.match(await (await req("/account/profile",{cookie:customer})).text(),/Download estimate #524/);
  });

  test("admin PDF viewers keep a booking back link and protect estimates, receipts and archives",async()=>{
    const customer=await signup(),admin=await makeAdmin();
    await req('/api/bookings',{cookie:customer,json:{...booking,details:{rentalCollection:'pickup',items:[{id:'diesel-mixer-9-cu-ft',term:'daily',qty:1,price:0}]}}});let b=await prisma.booking.findFirstOrThrow();
    b=await prisma.booking.update({where:{id:b.id},data:{status:'PAID',amountPaidCents:10000,paidAt:new Date()}});await prisma.$transaction(tx=>queuePaidReceipt(tx,b));
    const e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});
    await prisma.estimateArchive.create({data:{number:e.number,bookingId:b.id,snapshot:e.snapshot as any,totalCents:e.totalCents,pdf:e.pdf,emailRecipient:e.emailRecipient,originalCreatedAt:e.createdAt}});
    await queueFinalInvoice(b.id,b.updatedAt.toISOString());const invoice=await prisma.finalInvoice.findFirstOrThrow({where:{bookingId:b.id}});
    for(const kind of ['estimate','receipt',`invoice-${invoice.id}`,`estimate-${e.number}`]){
      const path=`/admin/bookings/${b.id}/documents/${kind}`;
      for(const suffix of ['', '/pdf']){assert.equal((await req(path+suffix)).status,302);assert.equal((await req(path+suffix,{cookie:customer})).status,302);}
      const page=await req(path,{cookie:admin});assert.equal(page.status,200);const html=await page.text();assert.match(html,/Back to booking/);assert.ok(html.includes(`href="/admin/bookings/${b.id}"`));assert.match(html,/admin-document-viewer.js/);assert.doesNotMatch(html,/<iframe|<embed/);assert.match(html,/document-download.js/);assert.match(html,/Save \/ Share PDF/);assert.ok(html.includes(path+'/pdf?download=1'));assert.doesNotMatch(html,/target="_blank"/);
      const saved=await req(path+'/pdf?download=1',{cookie:admin});assert.equal(saved.status,200);assert.match(saved.headers.get('content-disposition')||'',/attachment; filename="Cayman-Crane-.+\.pdf"/);
      const pdf=await req(path+'/pdf',{cookie:admin});assert.equal(pdf.status,200);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.match(pdf.headers.get('cache-control')||'',/private, no-store/);assert.ok((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount());
    }
    assert.equal((await req(`/admin/bookings/${b.id}/documents/estimate-999999`,{cookie:admin})).status,404);
    assert.match(await(await req(`/admin/bookings/${b.id}`,{cookie:admin})).text(),new RegExp(`/admin/bookings/${b.id}/documents/receipt`));
  });

  test("concurrent checkouts allocate consecutive estimate numbers and never reuse deleted numbers", async () => {
    const customer=await signup();await prisma.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:523},update:{lastNumber:523}});
    const responses=await Promise.all([req("/api/bookings",{cookie:customer,json:booking}),req("/api/bookings",{cookie:customer,json:booking})]);
    const numbers=await Promise.all(responses.map(async r=>(await r.json()).estimateNumber));assert.deepEqual(numbers.sort(),[524,525]);
    const first=await prisma.estimate.findUniqueOrThrow({where:{number:524}});await prisma.booking.delete({where:{id:first.bookingId}});
    const next=await (await req("/api/bookings",{cookie:customer,json:booking})).json();assert.equal(next.estimateNumber,526);
    assert.equal((await prisma.estimateCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,526);
  });

  test("estimate email attaches the saved PDF and failed delivery retries without changing its number", async () => {
    const customer=await signup();const response=await (await req("/api/bookings",{cookie:customer,json:booking})).json();
    process.env.RESEND_API_KEY="re_test";process.env.EMAIL_FROM="Cayman Crane <bookings@example.com>";
    const sent: {to:string[];subject:string;text:string;attachments:{filename:string;content:string}[]}[]=[];
    globalThis.fetch=(async(_url:string,init:RequestInit)=>{sent.push(JSON.parse(String(init.body)));return new Response("unavailable",{status:503})}) as typeof fetch;
    await deliverEstimateEmails(response.estimateNumber);
    let estimate=await prisma.estimate.findUniqueOrThrow({where:{number:response.estimateNumber}});assert.equal(estimate.emailSentAt,null);assert.equal(estimate.emailAttempts,1);
    await prisma.estimate.update({where:{number:estimate.number},data:{nextEmailAttemptAt:new Date(0)}});
    globalThis.fetch=(async(_url:string,init:RequestInit)=>{sent.push(JSON.parse(String(init.body)));return new Response("{}",{status:200})}) as typeof fetch;
    await deliverEstimateEmails(estimate.number);estimate=await prisma.estimate.findUniqueOrThrow({where:{number:estimate.number}});assert.ok(estimate.emailSentAt);assert.equal(estimate.emailAttempts,2);
    assert.equal(sent.at(-1)!.to[0],"kim@example.com");assert.match(sent.at(-1)!.text,/proof of payment is required to confirm your booking/);assert.match(sent.at(-1)!.text,/loyalty points will be credited once your payment has been received and confirmed/);assert.match(sent.at(-1)!.text,/https:\/\/www\.caymancrane\.com\/account\/profile/);assert.deepEqual(Buffer.from(sent.at(-1)!.attachments[0].content,"base64"),Buffer.from(estimate.pdf));assert.match(sent.at(-1)!.attachments[0].filename,new RegExp(String(estimate.number)));
    await deliverEstimateEmails(estimate.number);assert.equal(sent.length,2);assert.equal(await prisma.estimate.count(),1);
  });

  test("machine delivery includes attachments, preserves rental prices and forces delivery even if pickup is posted",async()=>{
    const cookie=await signup();
    for(const machine of ['rt40','altec2595','gth636']){
      const response=await (await req('/api/bookings',{cookie,json:{...booking,details:{area:'7 Mile Beach',rentalCollection:'pickup',items:[{id:machine,term:'daily',qty:1},{id:'bucket',term:'daily',qty:1},{id:'concrete-bottom',term:'daily',qty:1}]}}})).json();
      const estimate=await prisma.estimate.findUniqueOrThrow({where:{number:response.estimateNumber},include:{booking:true}});const snapshot=estimate.snapshot as unknown as EstimateSnapshot;
      assert.equal(estimate.booking.rentalCollection,'delivery');assert.equal(snapshot.deliveryCents,20000);assert.equal(snapshot.rows.filter(r=>r.description.includes('no additional delivery or pickup fee')).length,2);
      assert.ok((estimate.booking.items as unknown as {id:string;amount:number}[]).find(l=>l.id==='bucket')!.amount>0);
    }
    const standalone=await (await req('/api/bookings',{cookie,json:{...booking,details:{area:'7 Mile Beach',rentalCollection:'delivery',items:[{id:'bucket',term:'daily',qty:1}]}}})).json();
    assert.equal((await prisma.estimate.findUniqueOrThrow({where:{number:standalone.estimateNumber}})).totalCents!==null,true);
    const s=(await prisma.estimate.findUniqueOrThrow({where:{number:standalone.estimateNumber}})).snapshot as unknown as EstimateSnapshot;assert.equal(s.deliveryCents,40000);
  });
  test("authorized J&R document correction preserves payment, document numbers, original files and email history",async()=>{
    const cookie=await signup();await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'rt40',term:'daily',qty:1}]}}});
    let b=await prisma.booking.findFirstOrThrow();const paidAt=new Date('2030-05-16T12:00:00Z'),sentAt=new Date('2030-05-16T12:05:00Z');
    b=await prisma.booking.update({where:{id:b.id},data:{company:'J&R Construction',area:'West Bay',rentalCollection:'delivery',status:'PAID',discountPercent:5,rewardTier:'Silver',amountPaidCents:221500,paidAt,estimateCents:197600,items:[{id:'rt40',name:'Terex RT40',term:'daily',qty:1,periods:1,rate:2080,amount:2080,operator:false}]}});
    const e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),fresh=await prisma.$transaction(tx=>estimateSnapshot(tx,b,e.number));
    const old:EstimateSnapshot={...fresh,discountCents:10400,pricedSubtotalCents:197600,totalCents:222600,rows:fresh.rows.filter(r=>r.item!=='Loyalty').concat({item:'Loyalty',description:'Silver 5%',qty:'',rate:'',total:'-104.00'})};
    const oldPdf=await renderEstimatePdf(old),oldReceipt=await renderEstimatePdf(old,false,{number:'R-000001',amountPaidCents:221500,paidDate:'16 May 2030'});
    await prisma.estimate.update({where:{number:e.number},data:{snapshot:old as any,totalCents:222600,pdf:new Uint8Array(oldPdf),emailSentAt:sentAt}});
    const r=await prisma.paymentReceipt.create({data:{bookingId:b.id,key:randomUUID(),amountPaidCents:221500,paidAt,snapshot:old as any,pdf:new Uint8Array(oldReceipt),emailRecipient:b.customerEmail,emailSentAt:sentAt}});
    const target={bookingId:b.id,estimateNumber:e.number,receiptId:r.id,expectedDiscountCents:10400,expectedTotalCents:222600};
    await assert.rejects(correctJRDocuments({...target,expectedTotalCents:222500}));
    assert.equal((await correctJRDocuments(target)).status,'corrected');assert.equal((await correctJRDocuments(target)).status,'already-correct');
    const changed=await prisma.booking.findUniqueOrThrow({where:{id:b.id}}),estimate=await prisma.estimate.findUniqueOrThrow({where:{number:e.number}}),receipt=await prisma.paymentReceipt.findUniqueOrThrow({where:{id:r.id}});
    for(const document of [estimate,receipt]){const snapshot=document.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.discountCents,11500);assert.equal(snapshot.totalCents,221500);assert.equal(snapshot.rows.at(-1)?.total,'-115.00');assert.equal(document.emailSentAt?.getTime(),sentAt.getTime());assert.ok((await PDFDocument.load(document.pdf)).getPageCount());}
    assert.equal(changed.amountPaidCents,221500);assert.equal(changed.paidAt?.getTime(),paidAt.getTime());assert.equal(changed.loyaltyDiscountOverrideCents,11500);assert.equal(changed.estimateCents,196500);
    assert.equal((await prisma.$transaction(tx=>estimateSnapshot(tx,changed,e.number))).totalCents,221500);
    assert.deepEqual(Buffer.from((await prisma.estimateArchive.findUniqueOrThrow({where:{number:e.number}})).pdf),Buffer.from(oldPdf));
    const revision=await prisma.bookingRevision.findFirstOrThrow();assert.equal((revision.before as any).receipt.pdfBase64,Buffer.from(oldReceipt).toString('base64'));assert.equal(await prisma.bookingRevision.count(),1);
  });
  test("admin-authorized repair inspects and corrects the exact Ric/Paragon booking without changing payments or prices",async()=>{
    const cookie=await signup();await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2036-03-01',startTime:'08:00',area:'7 Mile Beach',siteAddress:'Repair fixture',items:[{id:'rt40',term:'daily',qty:1},{id:'bucket',term:'daily',qty:1}]}}});
    let b=await prisma.booking.findFirstOrThrow();b=await prisma.booking.update({where:{id:b.id},data:{customerName:'Ric Hurlstone',company:'Paragon Builders',status:'PAID',paidAt:new Date(),amountPaidCents:180000}});
    let e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});const old=e.snapshot as unknown as EstimateSnapshot,broken={...old,deliveryCents:old.deliveryCents!+20000,totalCents:old.totalCents!+20000};const oldPdf=await renderEstimatePdf(broken);await prisma.estimate.update({where:{number:e.number},data:{snapshot:broken as any,totalCents:broken.totalCents,pdf:new Uint8Array(oldPdf)}});
    const target={mode:'inspect' as const,name:'Ric Hurlstone',company:'Paragon Builders',createdBefore:new Date(Date.now()+60000).toISOString()};const inspected=await runBookingTransportRepair(target);assert.equal(inspected.status,'inspected');assert.equal((inspected as any).bookingId,b.id);assert.equal((inspected as any).oldTransportCents,40000);assert.equal((inspected as any).newTransportCents,20000);assert.equal(await prisma.estimateArchive.count(),0);
    assert.equal((await runBookingTransportRepair({...target,mode:'apply',bookingId:b.id,estimateNumber:e.number+1})).status,'stale-target');
    const repaired=await runBookingTransportRepair({...target,mode:'apply',bookingId:b.id,estimateNumber:e.number});assert.equal(repaired.status,'corrected');const after=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(after.amountPaidCents,b.amountPaidCents);assert.equal(after.paidAt!.getTime(),b.paidAt!.getTime());assert.deepEqual(after.items,b.items);assert.equal(after.adminEditedAt,b.adminEditedAt);assert.equal(after.signature,b.signature);
    const revised=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});assert.equal(revised.totalCents,old.totalCents);assert.equal((revised.snapshot as unknown as EstimateSnapshot).deliveryCents,20000);assert.equal((revised.snapshot as unknown as EstimateSnapshot).rows.filter(r=>r.item==='Collection').length,0);assert.deepEqual(Buffer.from((await prisma.estimateArchive.findUniqueOrThrow({where:{number:e.number}})).pdf),Buffer.from(oldPdf));assert.equal(await prisma.bookingRevision.count(),1);assert.equal(await prisma.paymentReceipt.count(),1);assert.equal((await rewardsForUser(b.userId!)).points,1800);
    assert.equal((await runBookingTransportRepair({...target,mode:'apply',bookingId:b.id,estimateNumber:e.number})).status,'stale-target');assert.equal(await prisma.bookingRevision.count(),1);
  });

  test("rigging size add-ons share machine delivery and two main machines keep two delivery fees",async()=>{
    const cookie=await signup();
    const response=await (await req('/api/bookings',{cookie,json:{...booking,details:{area:'George Town',items:[{id:'rt40',term:'hourly',qty:4},{id:'national1400',term:'hourly',qty:4},{id:'lifting-10',term:'daily',qty:1}]}}})).json();
    const estimate=await prisma.estimate.findUniqueOrThrow({where:{number:response.estimateNumber}});const s=estimate.snapshot as unknown as EstimateSnapshot;assert.equal(s.deliveryCents,30000);assert.ok(s.rows.some(r=>r.description.includes('Lifting Beams')&&r.description.includes('no additional delivery or pickup fee')));
  });

  test("estimate delivery handles per-item fees, pickup and waivers, and uncertain pricing stays unconfirmed", async () => {
    const customer=await signup();
    for(const [rentalCollection,term,expected] of [["delivery","daily",60000],["pickup","daily",60000],["delivery","weekly",15000]] as const){
      await req("/api/bookings",{cookie:customer,json:{...booking,details:{rentalCollection,area:"George Town",items:[{id:"rt40",term,qty:1},{id:"diesel-mixer-9-cu-ft",term,qty:2}]}}});
      const estimate=await prisma.estimate.findFirstOrThrow({orderBy:{number:"desc"}});assert.equal((estimate.snapshot as unknown as EstimateSnapshot).deliveryCents,expected);
    }
    await req("/api/bookings",{cookie:customer,json:{...booking,details:{area:"George Town",items:[{id:"lifting-30",term:"quote",qty:1}]}}});
    const quote=await prisma.estimate.findFirstOrThrow({orderBy:{number:"desc"}});assert.equal(quote.totalCents,null);
    const saved=await prisma.booking.findFirstOrThrow();await prisma.booking.update({where:{id:saved.id},data:{createdAt:new Date("2026-11-15T00:30:00Z")}});
    const snapshot=await prisma.$transaction(tx=>estimateSnapshot(tx,{...saved,createdAt:new Date("2026-11-15T00:30:00Z")},999));assert.equal(snapshot.date,"14 Nov 2026");
  });

  test("long estimate descriptions flow to additional template pages", async () => {
    const snapshot:EstimateSnapshot={number:524,bookingRef:"CCC-00001",date:"14 Nov 2026",customerName:"José Customer",company:"Example Company",billingAddress:"123 Example Road",email:"customer@example.com",phone:"345 555 0100",location:"George Town",requestedStart:"20 Nov 2026 at 08:00",jobDetails:"Roof lifting ".repeat(300),rows:Array.from({length:30},(_,i)=>({item:`Item ${i+1}`,description:`Equipment rental ${i+1} — Daily`,qty:"1",rate:"40",total:"40"})),discountCents:0,deliveryCents:0,pricedSubtotalCents:120000,totalCents:120000};
    const bytes=await renderEstimatePdf(snapshot,true);const doc=await PDFDocument.load(bytes);assert.ok(doc.getPageCount()>1);assert.ok(doc.getPages().every(p=>p.getWidth()===612&&p.getHeight()===792));
  });

  async function uploadProof(id: number, cookie: string, file: File | null, origin?: string) {
    const form=new FormData();if(file)form.set("proof",file);
    return app.request(`/account/bookings/${id}/payment-proofs`,{method:"POST",headers:{cookie,"x-real-ip":randomUUID(),...(origin?{origin}:{})},body:form});
  }
  const receiptFile=()=>new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJ1kAAAAASUVORK5CYII=","base64")],"Transfer receipt.png",{type:"image/png"});

  test("customers upload private proof to their own booking and admins review without automatic payment or points", async () => {
    const owner=await signup();await req("/api/bookings",{cookie:owner,json:booking});
    const saved=await prisma.booking.findFirstOrThrow();
    let response=await uploadProof(saved.id,owner,receiptFile());assert.equal(response.status,302);assert.match(response.headers.get("location")!,/proof-uploaded/);
    const proof=await prisma.paymentProof.findFirstOrThrow();assert.equal(proof.bookingId,saved.id);assert.equal(proof.fileName,"Transfer receipt.png");assert.equal(proof.contentType,"image/png");
    const path=`/account/bookings/${saved.id}/payment-proofs/${proof.id}`;
    response=await req(path,{cookie:owner});assert.equal(response.status,200);assert.match(response.headers.get("cache-control")!,/private, no-store/);assert.match(response.headers.get("content-disposition")!,/attachment/);assert.equal(response.headers.get("x-content-type-options"),"nosniff");assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(await receiptFile().arrayBuffer()));
    const profile=await (await req("/account/profile",{cookie:owner})).text();assert.match(profile,/Proof of payment · 1 file/);assert.match(profile,/Transfer receipt.png/);
    const admin=await makeAdmin();assert.equal((await req(path,{cookie:admin})).status,200);
    const adminPage=await (await req(`/admin/bookings/${saved.id}`,{cookie:admin})).text();assert.match(adminPage,/Proof of payment/);assert.match(adminPage,/Transfer receipt.png/);
    assert.match(await (await req("/admin/bookings",{cookie:admin})).text(),/Payment proof received/);
    const unchanged=await prisma.booking.findUniqueOrThrow({where:{id:saved.id}});assert.equal(unchanged.status,"PENDING");assert.equal(unchanged.amountPaidCents,null);
    const rewards=await (await req("/api/rewards",{cookie:owner})).json();assert.equal(rewards.rewards.points,0);
    assert.equal((await req(`/uploads/${proof.id}`)).status,404);
    await prisma.booking.delete({where:{id:saved.id}});assert.equal(await prisma.paymentProof.count(),0);
  });

  test("payment proof access is limited to the booking owner or admin, even within one company", async () => {
    const owner=await signup();const other=await signup("other@example.com");
    await req("/api/bookings",{cookie:owner,json:booking});const saved=await prisma.booking.findFirstOrThrow();
    await uploadProof(saved.id,owner,receiptFile());const proof=await prisma.paymentProof.findFirstOrThrow();const path=`/account/bookings/${saved.id}/payment-proofs/${proof.id}`;
    const company=await prisma.company.create({data:{name:"Shared Company",nameKey:"shared",domain:"example.com"}});await prisma.user.updateMany({where:{role:"CUSTOMER"},data:{companyAccountId:company.id,company:company.name}});
    assert.equal((await req(path)).status,302);assert.equal((await req(path,{cookie:other})).status,404);
    assert.equal((await uploadProof(saved.id,other,receiptFile())).status,404);
    assert.equal((await req(`/account/bookings/${saved.id+1}/payment-proofs/${proof.id}`,{cookie:owner})).status,404);
    assert.equal((await uploadProof(saved.id,owner,receiptFile(),"https://attacker.example")).status,403);
    await prisma.user.updateMany({where:{email:"kim@example.com"},data:{emailVerifiedAt:null}});
    assert.equal((await req(path,{cookie:owner})).status,302);
    assert.match((await uploadProof(saved.id,owner,receiptFile())).headers.get("location")!,/account\?next=/);
  });

  test("pickup is charged once for every CCC-collected rental order except pure cranes, boom trucks and telehandlers", async () => {
    const cookie=await signup();const cases:{items:{id:string;term:string;qty:number}[];collection:string;total:number;pickup:boolean}[]=[
      ...['rt40','altec2595','gth636'].map(id=>({items:[{id,term:'daily',qty:1}],collection:'delivery',total:15000,pickup:false})),
      {items:[{id:'diesel-mixer-9-cu-ft',term:'daily',qty:2},{id:'g25',term:'daily',qty:1}],collection:'delivery',total:60000,pickup:true},
      {items:[{id:'diesel-mixer-9-cu-ft',term:'weekly',qty:2}],collection:'delivery',total:15000,pickup:true},
      {items:[{id:'diesel-mixer-9-cu-ft',term:'daily',qty:2}],collection:'pickup',total:0,pickup:false},
      {items:[{id:'rt40',term:'daily',qty:1},{id:'bucket',term:'daily',qty:1}],collection:'delivery',total:15000,pickup:false}
    ];
    for(const entry of cases){await req('/api/bookings',{cookie,json:{...booking,details:{area:'George Town',siteAddress:'Pickup fee site',rentalCollection:entry.collection,items:entry.items}}});const e=await prisma.estimate.findFirstOrThrow({orderBy:{number:'desc'}});const snapshot=e.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.deliveryCents,entry.total);assert.equal(snapshot.rows.filter(r=>r.item==='Collection').length,entry.pickup?1:0);}
  });

  test("post shores, mats and Ellis braces use quantity times duration with one delivery and one pickup fee", async () => {
    const cookie=await signup();await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2033-11-01',startTime:'08:00',area:'West Bay',siteAddress:'Grouped rental site',rentalCollection:'delivery',items:[{id:'props',term:'weekly',qty:100,periods:3},{id:'mats',term:'daily',qty:20,periods:4},{id:'ellis',term:'daily',qty:50,periods:7}]}}});
    const b=await prisma.booking.findFirstOrThrow();assert.deepEqual((b.items as any[]).map(l=>[l.qty,l.periods,l.amount]),[[100,3,600],[20,4,400],[50,7,350]]);
    const e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),snapshot=e.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.deliveryCents,50000);assert.equal(e.totalCents,185000);assert.equal(snapshot.rows.filter(r=>r.item==='Delivery').length,1);assert.equal(snapshot.rows.filter(r=>r.item==='Collection').length,1);
    const payload=(startDate:string,qty:number)=>({...booking,details:{startDate,startTime:'08:00',rentalCollection:'pickup',items:[{id:'mats',term:'daily',qty,periods:1}]}});
    assert.equal((await req('/api/bookings',{cookie,json:payload('2033-11-04',41)})).status,409);
    await req('/api/bookings',{cookie,json:payload('2033-11-05',60)});assert.equal(await prisma.booking.count(),2);
  });

  test("fifty Ellis braces incur only one delivery and combining all five rentals adds only the existing ICF collection fee", async () => {
    const cookie=await signup();await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2034-01-01',startTime:'08:00',area:'George Town',siteAddress:'Wall braces',rentalCollection:'delivery',items:[{id:'ellis',term:'daily',qty:50,periods:2}]}}});
    const e=await prisma.estimate.findFirstOrThrow();assert.equal(e.totalCents,40000);assert.equal((e.snapshot as unknown as EstimateSnapshot).deliveryCents,30000);
    await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2034-02-01',startTime:'08:00',area:'7 Mile Beach',siteAddress:'All grouped items',rentalCollection:'delivery',items:['props','mats','ellis','plumwall','scaffold'].map(id=>({id,term:['props','scaffold'].includes(id)?'weekly':'daily',qty:10,periods:2}))}}});
    const last=await prisma.estimate.findFirstOrThrow({orderBy:{number:'desc'}});const snapshot=last.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.deliveryCents,40000);assert.equal(snapshot.rows.filter(r=>r.item==='Delivery').length,1);assert.equal(snapshot.rows.filter(r=>r.item==='Collection').length,1);
  });

  test("ICF customer quantity and days price separately, reserve units for the full duration and charge one transport pair", async () => {
    await prisma.product.update({where:{id:'plumwall'},data:{availableQuantity:300}}); // Explicit capacity fixture.

    const cookie=await signup();const payload=(qty:number,periods:number,startDate='2033-06-01')=>({...booking,details:{startDate,startTime:'08:00',area:'George Town',siteAddress:'ICF job',rentalCollection:'delivery',items:[{id:'plumwall',term:'daily',qty,periods}]}});
    await req('/api/bookings',{cookie,json:payload(75,7)});const b=await prisma.booking.findFirstOrThrow();const line=(b.items as any[])[0];assert.equal(line.qty,75);assert.equal(line.periods,7);assert.equal(line.rate,2);assert.equal(line.amount,1050);
    const estimate=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),snapshot=estimate.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.deliveryCents,30000);assert.equal(snapshot.totalCents,135000);assert.equal(snapshot.rows.filter(r=>r.item==='Delivery').length,1);assert.equal(snapshot.rows.filter(r=>r.item==='Collection').length,1);assert.equal(snapshot.rows.find(r=>r.item==='plumwall')!.rate,'2.00');
    assert.equal((await req('/api/bookings',{cookie,json:payload(226,1,'2033-06-07')})).status,409);
    await req('/api/bookings',{cookie,json:payload(225,1,'2033-06-07')});assert.equal(await prisma.booking.count(),2);
    const after=await req('/api/bookings',{cookie,json:payload(300,1,'2033-06-08')});assert.notEqual(after.status,409);assert.equal(await prisma.booking.count(),3);
  });

  test("scaffolding customer duration preserves weekly/monthly rates and shares one ICF transport pair", async () => {
    const cookie=await signup();await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2033-07-01',startTime:'08:00',area:'7 Mile Beach',siteAddress:'Combined job',rentalCollection:'delivery',items:[{id:'scaffold',term:'weekly',qty:20,periods:3},{id:'plumwall',term:'daily',qty:75,periods:14}]}}});
    const b=await prisma.booking.findFirstOrThrow();const lines=b.items as any[];assert.equal(lines[0].amount,300);assert.equal(lines[1].amount,2100);const e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}});assert.equal((e.snapshot as unknown as EstimateSnapshot).deliveryCents,40000);assert.equal(e.totalCents,280000);
    const clash=await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2033-07-21',startTime:'08:00',items:[{id:'scaffold',term:'weekly',qty:481,periods:1}]}}});assert.equal(clash.status,409);
    for(const periods of [0,-1,1.5,367,'7'])assert.equal((await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'plumwall',term:'daily',qty:1,periods}]}}})).status,400);
    assert.equal((await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'scaffold',term:'monthly',qty:1,periods:13}]}}})).status,400);
  });

  test("admin payment confirmation creates one immutable PDF receipt, emails it with hook branding and restricts downloads", async () => {
    const cookie=await signup(),other=await signup('other@receipt.ky'),admin=await makeAdmin();
    await req('/api/bookings',{cookie,json:{...booking,details:{startDate:'2032-04-01',startTime:'08:00',area:'George Town',siteAddress:'Receipt job',items:[{id:'rt40',term:'hourly',qty:4}]}}});
    const b=await prisma.booking.findFirstOrThrow();await uploadProof(b.id,cookie,receiptFile());assert.equal(await prisma.paymentReceipt.count(),0);
    const calls:{headers:Record<string,string>;body:any}[]=[];process.env.RESEND_API_KEY='test-key';process.env.EMAIL_FROM='CCC <bookings@caymancrane.com>';
    globalThis.fetch=async(_url,init)=>{calls.push({headers:init!.headers as Record<string,string>,body:JSON.parse(String(init!.body))});return new Response('{}',{status:200});};
    await req(`/admin/bookings/${b.id}/approve`,{cookie:admin,form:{}});assert.equal(await prisma.paymentReceipt.count(),0);
    await req(`/admin/bookings/${b.id}/paid`,{cookie:admin,form:{amount:'730'}});
    const receipt=await prisma.paymentReceipt.findFirstOrThrow();assert.equal(receipt.amountPaidCents,73000);assert.ok(receipt.emailSentAt);assert.ok(receipt.pdf.length>1000);
    const sent=calls.filter(c=>c.body.subject.startsWith('Paid receipt'));assert.equal(sent.length,1);assert.match(sent[0].body.html,/ccc-icon-192.png/);assert.match(sent[0].body.text,/confirmed your payment/);assert.equal(sent[0].body.to[0],'kim@example.com');assert.deepEqual(Buffer.from(sent[0].body.attachments[0].content,'base64'),Buffer.from(receipt.pdf));assert.match((await PDFDocument.load(receipt.pdf)).getTitle()!,/Receipt R-/);
    await req(`/admin/bookings/${b.id}/paid`,{cookie:admin,form:{amount:'730'}});assert.equal(await prisma.paymentReceipt.count(),1);assert.equal(calls.filter(c=>c.body.subject.startsWith('Paid receipt')).length,1);
    const url=`/account/bookings/${b.id}/receipt.pdf`;const own=await req(url,{cookie});assert.equal(own.status,200);assert.match(own.headers.get('cache-control')!,/no-store/);assert.equal((await req(url,{cookie:other})).status,404);assert.equal((await req(url,{cookie:admin})).status,200);assert.equal((await req(url)).status,302);
    await req(`/admin/bookings/${b.id}/paid`,{cookie:admin,form:{amount:'100'}});await req(`/admin/bookings/${b.id}/paid`,{cookie:admin,form:{amount:'730'}});assert.equal(await prisma.paymentReceipt.count(),3);assert.equal(await prisma.paymentReceipt.count({where:{supersededAt:null}}),1);
    await req(`/admin/bookings/${b.id}/reopen`,{cookie:admin,form:{}});assert.equal((await req(url,{cookie})).status,404);
  });

  test("failed paid receipt delivery retries the same PDF with one idempotency key and correct partial balance", async () => {
    const cookie=await signup(),admin=await makeAdmin();await req('/api/bookings',{cookie,json:booking});const b=await prisma.booking.findFirstOrThrow();await prisma.estimate.update({where:{bookingId:b.id},data:{snapshot:{...(await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}})).snapshot as object,totalCents:80000}}});
    await req(`/admin/bookings/${b.id}/approve`,{cookie:admin,form:{}});
    process.env.RESEND_API_KEY='test-key';process.env.EMAIL_FROM='CCC <bookings@caymancrane.com>';const calls:any[]=[];
    globalThis.fetch=async(_url,init)=>{calls.push({headers:init!.headers,body:JSON.parse(String(init!.body))});return new Response('{}',{status:calls.length===1?503:200});};
    await req(`/admin/bookings/${b.id}/paid`,{cookie:admin,form:{amount:'100'}});let receipt=await prisma.paymentReceipt.findFirstOrThrow();assert.equal(receipt.emailSentAt,null);assert.equal(receipt.emailAttempts,1);assert.match(calls[0].body.text,/Remaining balance: KYD \$700.00/);assert.doesNotMatch(calls[0].body.text,/Paid in full/);
    await prisma.paymentReceipt.update({where:{id:receipt.id},data:{nextEmailAttemptAt:new Date(0)}});await deliverReceiptEmails();receipt=await prisma.paymentReceipt.findFirstOrThrow();assert.ok(receipt.emailSentAt);assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);await deliverReceiptEmails();assert.equal(calls.length,2);
    const html=brandedEmailHtml('<script>unsafe</script> https://www.caymancrane.com/account');assert.doesNotMatch(html,/<script>/);assert.match(html,/href="https:\/\/www.caymancrane.com\/account"/);assert.match(html,/hook logo/);
  });

  test("registration saves billing details for prefilled checkout and profile edits update future estimates", async () => {
    const missing=await req('/account/signup',{form:{name:'No Address',email:'missing@billing.ky',phone:'3455550100',password:'longenough1',billingAddress:''}});assert.equal(missing.status,400);assert.equal(await prisma.user.count(),0);
    const cookie=await signup();let data=await (await req('/api/rewards',{cookie})).json();assert.equal(data.profile.billingAddress,'123 Test Road, Grand Cayman');
    let html=await (await req('/account/profile',{cookie})).text();assert.match(html,/123 Test Road, Grand Cayman/);
    await req('/account/profile',{cookie,form:{name:'Kim Ebanks',email:'kim@example.com',phone:'3455550100',company:'',billingAddress:'Suite 12, New Billing Road, Grand Cayman'}});
    data=await (await req('/api/rewards',{cookie})).json();assert.equal(data.profile.billingAddress,'Suite 12, New Billing Road, Grand Cayman');
    await req('/api/bookings',{cookie,json:booking});const saved=await prisma.booking.findFirstOrThrow();assert.equal(saved.billingAddress,'Suite 12, New Billing Road, Grand Cayman');
    const estimate=await prisma.estimate.findUniqueOrThrow({where:{bookingId:saved.id}});assert.equal((estimate.snapshot as unknown as EstimateSnapshot).billingAddress,saved.billingAddress);
  });

  test("existing customer billing migration reuses only their latest booking and preserves saved addresses", async () => {
    const cookie=await signup(),other=await signup('other@billing.ky');
    await req('/api/bookings',{cookie,json:{...booking,details:{billingAddress:'Old address'}}});
    await req('/api/bookings',{cookie,json:{...booking,details:{billingAddress:'Latest personal billing address'}}});
    await prisma.user.update({where:{email:'kim@example.com'},data:{billingAddress:null}});
    await prisma.$executeRawUnsafe(readFileSync('prisma/migrations/20261115021000_reuse_existing_customer_billing/migration.sql','utf8'));
    assert.equal((await prisma.user.findUniqueOrThrow({where:{email:'kim@example.com'}})).billingAddress,'Latest personal billing address');
    assert.equal((await prisma.user.findUniqueOrThrow({where:{email:'other@billing.ky'}})).billingAddress,'123 Test Road, Grand Cayman');
  });

  test("checkout has one agreement checkbox with estimate acknowledgement inside the terms", async () => {
    const html=await (await req('/rentals')).text();assert.equal((html.slice(html.indexOf('<form id="checkoutForm"')).match(/type="checkbox"/g)||[]).length,1);assert.match(html,/name="agreement" required/);assert.doesNotMatch(html,/name="payment_ack"/);assert.match(html,/By accepting these terms, I understand that the displayed total is an estimate/);
  });

  test("drawn checkout signatures are validated, saved privately and shown on admin agreements", async () => {
    const cookie=await signup(),admin=await makeAdmin();
    const signatureDrawing=JSON.stringify([[[40,120],[100,50],[150,190],[210,80],[280,120]]]);
    for(const invalid of ['', '[]', '<svg onload=alert(1)>', JSON.stringify([[[0,0],[1001,1]]]),JSON.stringify([[[2,2],[2,2]]])]){
      const response=await req('/api/bookings',{cookie,json:{...booking,initials:undefined,signatureDrawing:invalid}});assert.equal(response.status,400);
    }
    assert.equal(await prisma.booking.count(),0);
    const response=await req('/api/bookings',{cookie,json:{...booking,initials:undefined,signatureDrawing}});assert.equal((await response.json()).saved,true);
    const saved=await prisma.booking.findFirstOrThrow();assert.equal(saved.signatureDrawing,signatureDrawing);assert.equal(saved.initials,'');assert.equal(saved.signature,booking.signature);
    const html=await (await req(`/admin/bookings/${saved.id}`,{cookie:admin})).text();assert.match(html,/Handwritten signature/);assert.match(html,/40,120 100,50/);
    assert.equal((await req(`/admin/bookings/${saved.id}`,{cookie})).status,302);
    assert.equal((await req('/api/bookings',{cookie,json:{...booking,initials:undefined}})).status,400);
  });

  test("pending rewards stay locked through proof upload and release only after admin payment confirmation", async () => {
    const cookie=await signup(); const admin=await makeAdmin();
    await req('/api/bookings',{cookie,json:booking});const b=await prisma.booking.findFirstOrThrow();
    await prisma.estimate.update({where:{bookingId:b.id},data:{totalCents:600025}});
    assert.deepEqual(await pendingRewardsForUser(b.userId!),{points:6000,unpricedCount:0});
    assert.equal((await rewardsForUser(b.userId!)).tier,'Member');
    let html=await (await req('/account/profile',{cookie})).text();assert.match(html,/6,000 pending points/);
    await uploadProof(b.id,cookie,receiptFile());
    assert.equal((await rewardsForUser(b.userId!)).points,0);assert.equal((await pendingRewardsForUser(b.userId!)).points,6000);
    html=await (await req('/account/profile',{cookie})).text();assert.match(html,/Proof received — awaiting admin payment confirmation/);
    await req(`/admin/bookings/${b.id}/approve`,{cookie:admin,form:{}});
    await req(`/admin/bookings/${b.id}/paid`,{cookie:admin,form:{amount:'5500'}});
    assert.equal((await pendingRewardsForUser(b.userId!)).points,0);
    assert.equal((await rewardsForUser(b.userId!)).points,5500);assert.equal((await rewardsForUser(b.userId!)).tier,'Silver');
    assert.equal(pendingBookingPoints({status:'CANCELLED',estimate:{totalCents:600025}}),0);
    assert.equal(pendingBookingPoints({status:'APPROVED',estimate:{totalCents:null}}),null);
  });

  test("pending company points pool staff bookings but respect separate department rewards", async () => {
    const a=await signup('a@pending.ky'),other=await signup('b@pending.ky');
    const company=await prisma.company.create({data:{name:'Pending Company',nameKey:'pending',domain:'pending.ky',poolSubcompanyRewards:false}});
    const sub=await prisma.subCompany.create({data:{companyId:company.id,name:'Works',nameKey:'works',group:'Departments'}});
    const sub2=await prisma.subCompany.create({data:{companyId:company.id,name:'Other',nameKey:'other',group:'Departments'}});
    await prisma.user.updateMany({where:{role:'CUSTOMER'},data:{company:company.name,companyAccountId:company.id,subCompanyId:sub.id}});
    await req('/api/bookings',{cookie:a,json:{...booking,customerEmail:'a@pending.ky'}});
    await req('/api/bookings',{cookie:other,json:{...booking,customerEmail:'b@pending.ky'}});
    const users=await prisma.user.findMany({where:{role:'CUSTOMER'},orderBy:{id:'asc'}});
    await prisma.estimate.updateMany({data:{totalCents:100000}});
    assert.equal((await pendingRewardsForUser(users[0].id)).points,2000);
    const second=await prisma.booking.findFirstOrThrow({where:{userId:users[1].id}});
    await prisma.booking.update({where:{id:second.id},data:{subCompanyId:sub2.id}});
    assert.equal((await pendingRewardsForUser(users[0].id)).points,1000);
    await prisma.company.update({where:{id:company.id},data:{poolSubcompanyRewards:true}});
    assert.equal((await pendingRewardsForUser(users[0].id)).points,2000);
    await prisma.booking.update({where:{id:second.id},data:{status:'DECLINED'}});
    assert.equal((await pendingRewardsForUser(users[0].id)).points,1000);
    assert.equal((await rewardsForUser(users[0].id)).discountPercent,0);
  });

  test("payment proof uploads validate file bytes, enforce size and serialize the five-file limit", async () => {
    const owner=await signup();await req("/api/bookings",{cookie:owner,json:booking});const saved=await prisma.booking.findFirstOrThrow();
    for(const file of [null,new File([],"empty.png"),new File(["<script>alert(1)</script>"],"fake.png",{type:"image/png"})]) assert.match((await uploadProof(saved.id,owner,file)).headers.get("location")!,/proof-invalid/);
    for(const size of [5*1024*1024+1,6*1024*1024])assert.match((await uploadProof(saved.id,owner,new File([new Uint8Array(size)],"large.pdf",{type:"application/pdf"}))).headers.get("location")!,/proof-too-large/);
    for(let i=0;i<4;i++)assert.match((await uploadProof(saved.id,owner,new File(["%PDF-1.4\nreceipt"],`transfer-${i}.pdf`,{type:"application/pdf"}))).headers.get("location")!,/proof-uploaded/);
    const parallel=await Promise.all([uploadProof(saved.id,owner,receiptFile()),uploadProof(saved.id,owner,receiptFile())]);
    assert.equal(parallel.filter(r=>r.headers.get("location")?.includes("proof-uploaded")).length,1);
    assert.equal(parallel.filter(r=>r.headers.get("location")?.includes("proof-limit")).length,1);
    assert.equal(await prisma.paymentProof.count({where:{bookingId:saved.id}}),5);
    const page=await (await req("/account/profile",{cookie:owner})).text();assert.match(page,/reached the 5-file limit/);
  });

  test("account keeps the greeting and shows rewards once in the tier card", async () => {
    const cookie=await signup();
    const user=await prisma.user.findUniqueOrThrow({where:{email:"kim@example.com"}});
    await prisma.user.update({where:{id:user.id},data:{name:"Ric Hurlstone",rewardCreditCents:990000}});
    let page=await (await req("/account/profile",{cookie})).text();
    let welcome=page.match(/<section[^>]*account-welcome[\s\S]*?<\/section>/)![0];
    assert.match(welcome,/Welcome back, Ric/);assert.doesNotMatch(welcome,/at a glance|welcome-rewards|9,900/);
    assert.equal((page.match(/class="card rewards-card"/g)||[]).length,1);assert.match(page,/9,900/);assert.match(page,/Silver/);assert.match(page,/5,100 points until Gold/);
    await prisma.user.update({where:{id:user.id},data:{rewardCreditCents:2500000}});
    page=await (await req("/account/profile",{cookie})).text();welcome=page.match(/<section[^>]*account-welcome[\s\S]*?<\/section>/)![0];
    assert.match(welcome,/Welcome back, Ric/);assert.doesNotMatch(welcome,/at a glance|welcome-rewards|25,000/);
    assert.match(page,/25,000/);assert.match(page,/Platinum/);assert.match(page,/highest tier/);
  });

  test("profile page needs a session", async () => {
    const res = await req("/account/profile");
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/account?next=%2Faccount%2Fprofile");
  });

  test("booking needs an account, and uses the account's email", async () => {
    const guest = await req("/api/bookings", { json: booking });
    assert.equal(guest.status, 401);
    assert.equal((await guest.json()).signIn, true);
    assert.equal(await prisma.booking.count(), 0);

    const cookie = await signup();
    const res = await req("/api/bookings", { json: { ...booking, customerEmail: "someone-else@example.com" }, cookie });
    // No Resend key in tests, so the alert can't send and the page falls back to email.
    assert.equal(res.status, 503);
    const saved = await prisma.booking.findFirstOrThrow();
    assert.equal(saved.userId, 1);
    assert.equal(saved.customerEmail, "kim@example.com");
    assert.equal(saved.rewardTier, "Member");
  });

  test("sign up needs a phone number, and older accounts get theirs from checkout", async () => {
    const noPhone = await req("/account/signup", { form: { name: "Lee Bodden", email: "lee@example.com", password: "longenough1" } });
    assert.equal(noPhone.status, 400);
    assert.match(await noPhone.text(), /Enter your phone number/);

    await prisma.user.create({ data: { name: "Old Account", email: "old@example.com", emailVerifiedAt: new Date(), passwordHash: await hashPassword("longenough1") } });
    const login = await req("/account/login", { form: { email: "old@example.com", password: "longenough1" } });
    await req("/api/bookings", { json: { ...booking, details: { phone: "345 555 0199", company: "Old Co", items: [] } }, cookie: sessionCookie(login) });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "old@example.com" } });
    assert.equal(user.phone, "345 555 0199");
    assert.equal(user.company, null, "checkout company text must not establish company membership");
  });

  // Turns customer emails on and records what would have been sent.
  function captureEmails() {
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM = "Cayman Crane <bookings@example.com>";
    const sent: { to: string[]; subject: string; text: string; html?: string }[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    return sent;
  }
  const confirmPath = (text: string) => {
    const link = text.match(/https?:\/\/\S+\/account\/verify\?token=\S+/)?.[0];
    assert.ok(link, "expected a confirmation link");
    const url = new URL(link);
    return url.pathname + url.search;
  };

  test("phone uniqueness covers formatting, concurrent signup and customer profile changes", async () => {
    const cookie=await signup();
    for(const phone of ['345-555-0100','+1 (345) 555-0100','5550100','0013455550100']) {
      const response=await req('/account/signup',{form:{name:'Duplicate',email:`duplicate${phone.replace(/\D/g,'')}@example.com`,phone,password:'longenough1'}});
      assert.equal(response.status,409);assert.match(await response.text(),/phone number is already registered/);
    }
    const responses=await Promise.all(['race1@example.com','race2@example.com'].map(email=>req('/account/signup',{form:{name:'Race',email,phone:'+1 345 555 0199',password:'longenough1'}})));
    assert.deepEqual(responses.map(r=>r.status).sort(),[302,409]);
    const other=await signup('other@example.com');
    assert.equal((await req('/account/profile',{cookie:other,form:{name:'Other',email:'other@example.com',phone:'+1 345 555 0100'}})).status,409);
    assert.equal((await prisma.user.findUniqueOrThrow({where:{email:'kim@example.com'}})).phone,'345 555 0100');
    await assert.rejects(prisma.user.create({data:{name:'Direct',email:'direct@example.com',phone:'555-0100',passwordHash:'unused'}}));
    assert.equal((await req('/account/profile',{cookie})).status,200);
  });
  test("pending registrations have no account access or admin signup acknowledgement", async () => {
    const sent=captureEmails();
    const response=await req('/account/signup',{form:{name:'Pending Person',email:'pending@example.com',phone:'3455550198',password:'longenough1'}});
    const cookie=sessionCookie(response);
    for(const path of ['/api/rewards','/account/profile','/account/bookings']) {
      const blocked=await req(path,{cookie});assert.notEqual(blocked.status,200,path);
    }
    assert.equal(await prisma.accountEmail.count(),0);
    const admin=await makeAdmin();
    assert.doesNotMatch(await(await req('/admin/customers',{cookie:admin})).text(),/pending@example.com/);
    const login=await req('/account/login',{form:{email:'pending@example.com',password:'longenough1'}});
    assert.equal(login.headers.get('location'),'/account/verify');
    const loginCookie=sessionCookie(login);assert.equal((await req('/api/rewards',{cookie:loginCookie})).status,401);
    await req(confirmPath(sent[0].text),{cookie});
    assert.equal((await req('/api/rewards',{cookie})).status,200);
    assert.equal(sent.filter(m=>m.subject.startsWith('New customer signup')).length,1);
  });
  test("new customers confirm their email before booking", async () => {
    const sent = captureEmails();
    const res = await req("/account/signup", {
      form: { name: "Kim Ebanks", email: "kim@example.com", phone: "345 555 0100", password: "longenough1", next: "/rentals?checkout=1" },
    });
    assert.equal(res.headers.get("location"), "/account/verify?next=%2Frentals%3Fcheckout%3D1");
    const cookie = sessionCookie(res);
    assert.equal(sent[0].to[0], "kim@example.com");
    assert.match(sent[0].subject, /Confirm your email/);
    const link = confirmPath(sent[0].text);
    assert.match(link, /next=%2Frentals%3Fcheckout%3D1/);

    assert.equal((await req("/api/rewards", { cookie })).status, 401);
    assert.equal((await (await req("/api/rewards", { cookie })).json()).profile, undefined);
    assert.equal((await req("/account/profile", {cookie})).status,302);
    assert.equal(await prisma.accountEmail.count(),0);
    const blocked = await req("/api/bookings", { json: booking, cookie });
    assert.equal(blocked.status, 401);
    assert.match(await (await req("/account/verify?next=%2Frentals%3Fcheckout%3D1", { cookie })).text(), /Check the inbox for <b>kim@example.com<\/b>/);

    const confirmed = await req(link, { cookie });
    assert.equal(confirmed.headers.get("location"), "/rentals?checkout=1");
    assert.equal((await (await req("/api/rewards", { cookie })).json()).profile.emailConfirmed, true);
    assert.equal((await req("/api/bookings", { json: booking, cookie })).status, 201);
    assert.equal((await req(link)).status, 400, "links work once");
  });

  test("a new email address has to be confirmed again", async () => {
    const sent = captureEmails();
    const signupRes = await req("/account/signup", { form: { name: "Kim Ebanks", email: "kim@example.com", phone: "345 555 0100", password: "longenough1" } });
    assert.equal(signupRes.headers.get("location"), "/account/verify");
    const cookie = sessionCookie(signupRes);
    const oldLink = confirmPath(sent[0].text);
    await req(oldLink,{cookie});
    const changed = await req("/account/profile", { form: { name: "Kim Ebanks", email: "kim.new@example.com", phone: "345 555 0100" }, cookie });
    assert.equal(changed.headers.get("location"), "/account/profile?notice=email-changed");
    assert.equal(sent.at(-1)!.to[0], "kim.new@example.com");
    // The first link was for the old address, so it no longer confirms anything.
    assert.equal((await req(oldLink)).status, 400);
    const opened = await req(confirmPath(sent.at(-1)!.text));
    assert.equal(opened.status, 200, "opened without being logged in");
    assert.match(await opened.text(), /Email confirmed/);
    assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: 1 } })).emailVerifiedAt);
  });

  test("signup includes marketing by default, and customers and admins can stop it", async () => {
    const signupPage=await (await req('/account')).text();
    assert.doesNotMatch(signupPage,/name="marketing"/);
    assert.match(signupPage,/Your free account includes Cayman Crane offers and news/);
    const kimCookie = await signup();
    const lee = await req("/account/signup", { form: { name: "Lee Bodden", email: "lee@example.com", phone: "345 555 0101", password: "longenough1" } });
    const leeCookie = sessionCookie(lee);
    await prisma.user.update({where:{email:"lee@example.com"},data:{emailVerifiedAt:new Date()}});
    const leeUser = await prisma.user.findUniqueOrThrow({ where: { email: "lee@example.com" } });
    assert.equal(leeUser.marketingOptIn, true);
    assert.ok(leeUser.marketingOptInAt);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "kim@example.com" } })).marketingOptIn, true);
    await req("/account/profile",{cookie:kimCookie,form:{name:"Kim Ebanks",email:"kim@example.com",phone:"345 555 0100"}});
    assert.equal((await prisma.user.findUniqueOrThrow({where:{email:"kim@example.com"}})).marketingOptIn,false,"existing customers can still unsubscribe");
    assert.equal((await req("/admin/customers/marketing.csv", { cookie: leeCookie })).status, 302, "customers can't download it");

    const admin = await makeAdmin();
    const csv = await (await req("/admin/customers/marketing.csv", { cookie: admin })).text();
    assert.match(csv, /"Lee Bodden","lee@example.com","'?345 555 0101"/);
    assert.doesNotMatch(csv, /kim@example.com/);
    const exported = await prisma.user.findUniqueOrThrow({ where: { id: leeUser.id } });
    assert.ok(exported.marketingUnsubscribeToken);
    const unsubscribeUrl = `/account/unsubscribe?token=${exported.marketingUnsubscribeToken}`;
    assert.match(csv, /Unsubscribe URL/);
    assert.ok(csv.includes(unsubscribeUrl));
    assert.equal((await req(unsubscribeUrl)).status, 200);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: leeUser.id } })).marketingOptIn, true, "link scanners cannot opt out");
    assert.equal((await req("/account/unsubscribe", { form: { token: "invalid" } })).status, 400);
    const unsubscribe = await req("/account/unsubscribe", { form: { token: exported.marketingUnsubscribeToken } });
    assert.equal(unsubscribe.status, 200);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: leeUser.id } })).marketingOptIn, false);
    assert.doesNotMatch(await (await req("/admin/customers/marketing.csv", { cookie: admin })).text(), /lee@example.com/);


    // Unticking on the profile opts out.
    await req("/account/profile", { form: { name: "Lee Bodden", email: "lee@example.com", phone: "345 555 0101" }, cookie: leeCookie });
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: leeUser.id } })).marketingOptIn, false);
    await req("/account/profile", { form: { name: "Lee Bodden", email: "lee@example.com", phone: "345 555 0101", marketing: "on" }, cookie: leeCookie });
    const stop = await req(`/admin/customers/${leeUser.id}/marketing-off`, { form: {}, cookie: admin });
    assert.equal(stop.headers.get("location"), `/admin/customers/${leeUser.id}?notice=marketing-off`);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: leeUser.id } });
    assert.equal(after.marketingOptIn, false);
    assert.equal(after.marketingOptInAt, null);
  });

  test("customers must confirm their own email and admins cannot bypass it", async () => {
    captureEmails();
    const res = await req("/account/signup", { form: { name: "Kim Ebanks", email: "kim@example.com", phone: "345 555 0100", password: "longenough1" } });
    const cookie = sessionCookie(res);
    assert.equal((await req("/api/bookings", { json: booking, cookie })).status, 401);
    const admin = await makeAdmin();
    const page = await (await req("/admin/customers/1", { cookie: admin })).text();
    assert.doesNotMatch(page, /action="[^"]*confirm-email/);
    assert.equal((await req("/admin/customers/1/confirm-email", { form: {}, cookie: admin })).status, 403);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: 1 } })).emailVerifiedAt, null);
  });

  test("the login page explains why when sent from checkout", async () => {
    const page = await (await req("/account?next=%2Frentals%3Fcheckout%3D1")).text();
    assert.match(page, /Log in or create an account to send your booking request/);
    assert.match(page, /name="next" value="\/rentals\?checkout=1"/);
    assert.doesNotMatch(await (await req("/account")).text(), /send your booking request/);
  });

  test("customers can't reach admin pages", async () => {
    const cookie = await signup();
    const res = await req("/admin/bookings", { cookie });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/account/profile?notice=not-admin");
    assert.equal((await req("/admin/bookings")).headers.get("location"), "/account?next=%2Fadmin%2Fbookings");
    assert.equal((await (await req("/api/rewards", { cookie })).json()).admin, false);
  });

  test("admins log in through the normal login; there's no setup page", async () => {
    assert.equal((await req("/admin/login")).headers.get("location"), "/account?next=%2Fadmin");
    const cookie = await makeAdmin();
    assert.equal((await req("/admin/setup", { cookie })).status, 404);
    assert.equal((await req("/admin/bookings", { cookie })).status, 200);
    assert.equal((await req("/account", { cookie })).headers.get("location"), "/admin");
    assert.equal((await (await req("/api/rewards", { cookie })).json()).admin, true);
    // A page asked for before logging in still wins.
    const deep = await req("/account/login", { form: { email: "admin@example.com", password: "adminpass123", next: "/admin/catalog" } });
    assert.equal(deep.headers.get("location"), "/admin/catalog");
  });

  test("customer promotion is hidden and refused, while admin removal remains available", async () => {
    const kim = await signup();
    const admin = await makeAdmin();
    const page = await (await req("/admin/customers/1", { cookie: admin })).text();
    assert.doesNotMatch(page, /Give admin access|name="role" value="ADMIN"/);
    const made = await req("/admin/customers/1/role", { form: { role: "ADMIN" }, cookie: admin });
    assert.equal(made.status, 403);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: 1 } })).role, "CUSTOMER");
    assert.equal((await req("/admin/bookings", { cookie: kim })).headers.get("location"), "/account/profile?notice=not-admin");
    const self = await req("/admin/customers/2/role", { form: { role: "CUSTOMER" }, cookie: admin });
    assert.equal(self.headers.get("location"), "/admin/customers/2?notice=cant-change-self");
    const other = await prisma.user.create({ data: { name: "Other Admin", email: "other-admin@example.com", role: "ADMIN", passwordHash: await hashPassword("adminpass123") } });
    const removed = await req(`/admin/customers/${other.id}/role`, { form: { role: "CUSTOMER" }, cookie: admin });
    assert.equal(removed.headers.get("location"), `/admin/customers/${other.id}?notice=removed-admin`);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).role, "CUSTOMER");
  });

  test("approve, mark paid, and rewards follow", async () => {
    const customer = await signup();
    await req("/api/bookings", { json: booking, cookie: customer });
    const admin = await makeAdmin();

    const approve = await req("/admin/bookings/1/approve", { form: {}, cookie: admin });
    assert.equal(approve.headers.get("location"), "/admin/bookings/1?notice=approved-manual");
    const page = await (await req("/admin/bookings/1", { cookie: admin })).text();
    assert.match(page, /Email from your inbox/);

    assert.equal(parseAmount("CI$6,000"), 6_000_00);
    const paid = await req("/admin/bookings/1/paid", { form: { amount: "6,000" }, cookie: admin });
    assert.equal(paid.headers.get("location"), "/admin/bookings/1?notice=paid");
    let rewards = (await (await req("/api/rewards", { cookie: customer })).json()).rewards;
    assert.equal(rewards.tier, "Silver");
    assert.equal(rewards.discountPercent, 5);
    assert.equal(rewards.points, 6000);

    // Next booking records the Silver tier server-side.
    await req("/api/bookings", { json: booking, cookie: customer });
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: 2 } })).discountPercent, 5);

    // Undoing the payment takes the points back.
    await req("/admin/bookings/1/reopen", { form: {}, cookie: admin });
    rewards = (await (await req("/api/rewards", { cookie: customer })).json()).rewards;
    assert.equal(rewards.tier, "Member");

    // Admin credit counts toward the tier.
    await req("/admin/customers/1/credit", { form: { credit: "15000" }, cookie: admin });
    rewards = (await (await req("/api/rewards", { cookie: customer })).json()).rewards;
    assert.equal(rewards.tier, "Gold");
  });

  test("invalid status changes are refused", async () => {
    await req("/api/bookings", { json: booking, cookie: await signup() });
    const admin = await makeAdmin();
    const res = await req("/admin/bookings/1/paid", { form: { amount: "100" }, cookie: admin });
    assert.equal(res.headers.get("location"), "/admin/bookings/1?notice=bad-transition");
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: 1 } })).status, "PENDING");
  });

  test("customer recovery emails their username and one-use reset link, revokes sessions and blocks admin links", async () => {
    const oldCookie = await signup();
    const sent = captureEmails();
    const admin = await makeAdmin();
    assert.equal((await req("/admin/customers/1/reset-link", { form: {}, cookie: admin })).status, 403);
    const forgot = await req("/account/forgot", { form: { email: "kim@example.com" } });
    assert.equal(forgot.status, 200);
    const message = sent.find(m => m.to.includes("kim@example.com"))!;
    assert.match(message.text, /Your username \(login email\): kim@example.com/);
    const token = message.text.match(/\/account\/reset\?token=([\w-]+)/)?.[1];assert.ok(token);
    assert.equal((await req(`/account/reset?token=${token}`)).status, 200);
    const reset = await req("/account/reset", { form: { token: token!, password: "brand-new-pass" } });
    assert.equal(reset.status, 302);
    assert.equal((await req("/api/rewards", { cookie: oldCookie })).status, 401);
    assert.equal((await req("/account/reset", { form: { token: token!, password: "another-new-pass" } })).status, 400);
    const login = await req("/account/login", { form: { email: "kim@example.com", password: "brand-new-pass" } });
    assert.equal(login.status, 302);
    const unknown = await req("/account/forgot", { form: { email: "nobody@example.com" } });
    assert.equal(await unknown.text(), await forgot.text(), "recovery must not disclose registered accounts");
  });

  test("with email set up, approval emails the contract and bookings alert the company", async () => {
    const kim = await signup();
    await prisma.user.update({ where: { id: 1 }, data: { emailVerifiedAt: new Date() } });
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM = "Cayman Crane <bookings@example.com>";
    const sent: { to: string[]; subject: string; text: string; html?: string }[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const created = await req("/api/bookings", { json: booking, cookie: kim });
    assert.equal(created.status, 201);
    assert.equal(sent.find(m => m.subject.startsWith("Booking request "))!.to[0], "caymancrane@gmail.com");

    const admin = await makeAdmin();
    await req("/admin/bookings/1/schedule", { form: { scheduleStart: "2026-11-02", scheduleEnd: "2026-11-04" }, cookie: admin });
    const approve = await req("/admin/bookings/1/approve", { form: {}, cookie: admin });
    assert.equal(approve.headers.get("location"), "/admin/bookings/1?notice=approved-sent");
    const contract = sent.at(-1)!;
    assert.equal(contract.to[0], "kim@example.com");
    assert.match(contract.subject, /CCC-00001 is confirmed/);
    assert.match(contract.text, /Rental dates: Nov 2, 2026 to Nov 4, 2026/);
    assert.match(contract.text, /Rental terms/);
    assert.ok((await prisma.booking.findUniqueOrThrow({ where: { id: 1 } })).contractSentAt);
  });

  test("admins can delete a customer, keeping or removing their bookings", async () => {
    const kim = await signup();
    await req("/api/bookings", { json: booking, cookie: kim });
    const lee = await signup("lee@example.com");
    await req("/api/bookings", { json: { ...booking, customerEmail: "lee@example.com" }, cookie: lee });
    const admin = await makeAdmin();

    // Default keeps the booking as a guest booking.
    const kept = await req("/admin/customers/1/delete", { form: {}, cookie: admin });
    assert.equal(kept.headers.get("location"), "/admin/customers?notice=customer-deleted");
    assert.equal(await prisma.user.count({ where: { id: 1 } }), 0);
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: 1 } })).userId, null);
    assert.equal((await req("/api/rewards", { cookie: kim })).status, 401);

    // Ticking the box removes their bookings too.
    await req("/admin/customers/2/delete", { form: { deleteBookings: "1" }, cookie: admin });
    assert.equal(await prisma.booking.count({ where: { id: 2 } }), 0);

    // An admin can't delete themselves.
    const self = await req("/admin/customers/3/delete", { form: {}, cookie: admin });
    assert.equal(self.headers.get("location"), "/admin/customers/3?notice=cant-delete-self");
    assert.equal(await prisma.user.count(), 1);
  });

  test("the database catalog matches the one the site launched with", async () => {
    const seed = JSON.parse(readFileSync("prisma/catalog-seed.json", "utf8"));
    const catalog = await buildCatalog();
    assert.equal(catalog.products.length, seed.products.length);
    for (const original of seed.products) {
      const served = catalog.products.find(p => p.id === original.id);
      assert.deepStrictEqual(served, original, original.id);
      assert.deepEqual(Object.keys(served!.rates as object), Object.keys(original.rates), `${original.id} rate order`);
    }
    assert.deepStrictEqual(catalog.riggingSizes, seed.riggingSizes);
    // Seeding again changes nothing.
    await ensureCatalogSeeded();
    assert.equal(await prisma.product.count(), seed.products.length);
  });

  test("mixer migration leaves an empty database ready for the complete catalog seed", async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Product" CASCADE');
    const sql=readFileSync("prisma/migrations/20261112140000_diesel_towable_cement_mixer/migration.sql","utf8");
    await prisma.$executeRawUnsafe(sql);assert.equal(await prisma.product.count(),0);
    await ensureCatalogSeeded();
    const seed=JSON.parse(readFileSync("prisma/catalog-seed.json","utf8"));assert.equal(await prisma.product.count(),seed.products.length);
    assert.ok(await prisma.product.findUnique({where:{id:"rt40"}}));
    assert.equal((await prisma.product.findUniqueOrThrow({where:{id:"diesel-mixer-9-cu-ft"}})).availableQuantity,2);
  });
  test("diesel mixer reaches existing catalogs and server bookings use all three approved rates", async () => {
    const id="diesel-mixer-9-cu-ft",sql=readFileSync("prisma/migrations/20261112140000_diesel_towable_cement_mixer/migration.sql","utf8");
    await prisma.product.delete({where:{id}});const before=await prisma.product.count();
    await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);assert.equal(await prisma.product.count(),before+1);
    const product=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(product.category,"Tools");assert.equal(product.availableQuantity,2);assert.equal(product.needsPower,false);assert.match(product.spec,/Pintle hitch/);
    assert.deepEqual(product.rates,{daily:40,weekly:175,monthly:600});
    const cookie=await signup();
    for(const[term,rate]of Object.entries({daily:40,weekly:175,monthly:600})){
      await req("/api/bookings",{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});
      const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:"desc"}});assert.equal(saved.estimateCents,rate*100,term);
    }
    await prisma.product.update({where:{id},data:{availableQuantity:1,rates:{daily:41,weekly:175,monthly:600}}});
    await prisma.$executeRawUnsafe(sql);const edited=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(edited.availableQuantity,1);assert.equal((edited.rates as {daily:number}).daily,41);
  });

  test("pallet jack rates migrate existing catalogs and price all three terms at checkout", async () => {
    const sql=readFileSync('prisma/migrations/20261118030000_pallet_jack_rental_rates/migration.sql','utf8');
    await prisma.product.update({where:{id:'palletjacks'},data:{rates:{daily:20}}});
    await prisma.$executeRawUnsafe(sql);
    const product=await prisma.product.findUniqueOrThrow({where:{id:'palletjacks'}});
    assert.deepEqual(product.rates,{daily:25,weekly:100,monthly:350});assert.equal(product.availableQuantity,2);
    const cookie=await signup();
    for(const [term,rate] of Object.entries({daily:25,weekly:100,monthly:350})){
      await req('/api/bookings',{cookie,json:{...booking,details:{rentalCollection:'pickup',items:[{id:'palletjacks',term,qty:1,price:0}]}}});
      const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});
      assert.equal(saved.estimateCents,rate*100,term);
      await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
    }
  });

  test("concrete finishing tools seed safely, preserve admin edits and price all rental terms", async () => {
    const ids=['concrete-jitter-bug','concrete-bull-float'];
    const sql=readFileSync('prisma/migrations/20261118023000_concrete_finishing_tools/migration.sql','utf8');
    await prisma.$executeRawUnsafe('TRUNCATE "Product" CASCADE');
    await prisma.$executeRawUnsafe(sql);assert.equal(await prisma.product.count(),0);
    await ensureCatalogSeeded();
    const seed=JSON.parse(readFileSync('prisma/catalog-seed.json','utf8'));
    assert.equal(await prisma.product.count(),seed.products.length);
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();
    await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);
    assert.equal(await prisma.product.count(),before+2);
    const customer=await signup();
    for(const [id,rates] of [[ids[0],{daily:20,weekly:80,monthly:350}],[ids[1],{daily:25,weekly:100,monthly:350}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});
      assert.equal(p.category,'Tools');assert.equal(p.delivery,true);assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.deepEqual(p.rates,rates);
      for(const [term,rate] of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie:customer,json:{...booking,details:{rentalCollection:'pickup',items:[{id,term,qty:1,price:0}]}}});
        assert.equal(response.status,503,await response.clone().text()); // Saved; no alert email provider in this test.
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});
        assert.equal(saved.estimateCents,rate*100);
        await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{rates:{daily:99},availableQuantity:3}});
      await prisma.$executeRawUnsafe(sql);
      const edited=await prisma.product.findUniqueOrThrow({where:{id}});assert.deepEqual(edited.rates,{daily:99});assert.equal(edited.availableQuantity,3);
    }
  });

  test("fiberglass ladders migrate safely and checkout uses all nine rental rates", async () => {
    const ids=['fiberglass-step-ladder-12ft','fiberglass-step-ladder-8ft','fiberglass-step-ladder-6ft'];
    const sql=readFileSync('prisma/migrations/20261118053000_fiberglass_step_ladders/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+3);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:25,weekly:100,monthly:375}],[ids[1],{daily:20,weekly:80,monthly:300}],[ids[2],{daily:15,weekly:65,monthly:275}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("individual impact sockets migrate idempotently and preserve all twenty-two server prices", async () => {
    const axle=['3','3-1-8','3-1-4','3-3-8','3-1-2','3-3-4','4'].map((size,i)=>({id:'socket-axle-'+size,rate:5+i}));
    const metric=[17,19,21,22,24,27,30,32,34,36,38,41,46,50,55].map((size,i)=>({id:'socket-deep-'+size+'mm',rate:2+i*0.5}));
    const sockets=[...axle,...metric],ids=sockets.map(p=>p.id);
    const sql=readFileSync('prisma/migrations/20261118055000_impact_socket_rentals/migration.sql','utf8');
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});await prisma.product.update({where:{id:'impactgun'},data:{addOns:['compressor']}});
    const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+22);
    assert.deepEqual((await prisma.product.findUniqueOrThrow({where:{id:'impactgun'}})).addOns,['compressor',...ids]);
    const cookie=await signup();
    for(const {id,rate}of sockets){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.deepEqual(p.rates,{daily:rate});assert.equal(p.availableQuantity,1);assert.equal(p.hidden,false);assert.ok(['shallow','deep'].includes((p.extra as any).socketProfile));
      const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term:'daily',qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
      const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
    }
    const startDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10),payload={...booking,details:{startDate,startTime:'09:00',items:ids.map(id=>({id,term:'daily',qty:1}))}};
    assert.equal((await req('/api/bookings',{cookie,json:payload})).status,503);
    assert.equal((await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}})).estimateCents,13850);
    assert.equal((await req('/api/bookings',{cookie,json:{...booking,details:{startDate,startTime:'09:00',items:[{id:ids[0],term:'daily',qty:1}]}}})).status,409);
    await prisma.product.update({where:{id:ids[0]},data:{rates:{daily:99},availableQuantity:2}});await apply();const edited=await prisma.product.findUniqueOrThrow({where:{id:ids[0]}});assert.deepEqual(edited.rates,{daily:99});assert.equal(edited.availableQuantity,2);
  });
  test("pressure washer attachments migrate safely with requested daily rates and preserved add-ons", async () => {
    const ids=['washer-undercarriage','washer-short-gun'];
    const sql=readFileSync('prisma/migrations/20261118060000_pressure_washer_attachments/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+2);
    for(const id of ['simpson-alh3425','simpson-cm61083']){const machine=await prisma.product.findUniqueOrThrow({where:{id}});assert.ok(ids.every(item=>machine.addOns.includes(item)));assert.equal(new Set(machine.addOns).size,machine.addOns.length);}
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:10}],[ids[1],{daily:5}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.equal((p.extra as any).washerAttachment,true);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("plate clamps migrate safely and charge daily and weekly rates per piece", async () => {
    const ids=['karryton-vertical-plate-clamp'];
    const sql=readFileSync('prisma/migrations/20261118062000_rigging_plate_clamps/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:10,weekly:40}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,2);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:2,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*2*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:3}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}} )).availableQuantity,3);
    }
  });
  test("two plate clamps may overlap but a third cannot be double booked", async () => {
    const cookie=await signup(),startDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    const payload={...booking,details:{startDate,startTime:'09:00',items:[{id:'karryton-vertical-plate-clamp',term:'daily',qty:1}]}};
    assert.equal((await req('/api/bookings',{cookie,json:payload})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload})).status,409);
    assert.equal(await prisma.booking.count(),2);
  });
  test("selected stone clamp migrates safely and checkout uses approved daily and weekly rates", async () => {
    const ids=['gryvoze-stone-lifting-clamp'];
    const sql=readFileSync('prisma/migrations/20261118063000_stone_lifting_clamp/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:15,weekly:60}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("chain drum lifter migrates safely and prices the complete assembly for daily and weekly rental", async () => {
    const ids=['ironwalls-chain-drum-lifter'];
    const sql=readFileSync('prisma/migrations/20261118064000_chain_drum_lifter/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:5,weekly:20}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("17-inch sweeper migrates safely and 36-inch stock changes without changing rates", async () => {
    const ids=['magnetic-sweeper-17'];
    const sql=readFileSync('prisma/migrations/20261118065000_magnetic_sweeper_stock_and_17inch/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.update({where:{id:'magnetic-sweeper-36'},data:{availableQuantity:1,rates:{daily:19,weekly:80}}});
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const existing=await prisma.product.findUniqueOrThrow({where:{id:'magnetic-sweeper-36'}});assert.equal(existing.availableQuantity,2);assert.deepEqual(existing.rates,{daily:19,weekly:80});
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:6,weekly:20}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("two 36-inch sweepers can overlap and the 17-inch sweeper reserves separate stock", async () => {
    const cookie=await signup(),startDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    const payload=(id:string)=>({...booking,details:{startDate,startTime:'09:00',items:[{id,term:'daily',qty:1}]}});
    assert.equal((await req('/api/bookings',{cookie,json:payload('magnetic-sweeper-36')})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload('magnetic-sweeper-36')})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload('magnetic-sweeper-36')})).status,409);
    assert.equal((await req('/api/bookings',{cookie,json:payload('magnetic-sweeper-17')})).status,503);
    assert.equal((await req('/api/bookings',{cookie,json:payload('magnetic-sweeper-17')})).status,409);
  });
  test("100 ft extension cord preserves existing cords and charges approved rates", async () => {
    const ids=['lifesupply-100ft-10-3-cord'];
    const sql=readFileSync('prisma/migrations/20261118071000_lifesupply_extension_cord/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:6,weekly:18}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.category,'Power Generation');assert.match(p.spec,/100 ft.*10\/3/);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("portable generator migrates safely with approved rates and gasoline return requirement", async () => {
    const ids=['togopower-gg8000'];
    const sql=readFileSync('prisma/migrations/20261118070000_togopower_generator/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:50,weekly:225}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,'gasoline');assert.equal(p.category,'Power Generation');assert.match(p.spec,/6,500W running.*8,000W peak/);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("magnetic sweeper migrates safely and checkout uses daily and weekly rental rates", async () => {
    const ids=['magnetic-sweeper-36'];
    const sql=readFileSync('prisma/migrations/20261118061000_magnetic_sweeper/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+1);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:10,weekly:40}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,false);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("pump and discharge hose migrate safely and checkout uses all six rental rates", async () => {
    const ids=['multiquip-st2047','discharge-hose-2in'];
    const sql=readFileSync('prisma/migrations/20261118054000_submersible_pump_and_hose/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+2);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:40,weekly:185,monthly:650}],[ids[1],{daily:5,weekly:20,monthly:75}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,null);assert.equal(p.needsPower,id===ids[0]);if(id===ids[0])assert.deepEqual(p.addOns,[ids[1]]);assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("pressure washers migrate safely and checkout uses all six rental rates", async () => {
    const ids=['simpson-alh3425','simpson-cm61083'];
    const sql=readFileSync('prisma/migrations/20261118052000_pressure_washers_and_flatbed_rate/migration.sql','utf8');
    // Execute statements separately because PostgreSQL prepared queries reject multiple commands.
    const apply=async()=>{for(const statement of sql.replace(/--[^\n]*/g,'').split(';').filter(s=>s.trim()))await prisma.$executeRawUnsafe(statement)};
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await apply();await apply();assert.equal(await prisma.product.count(),before+2);
    assert.deepEqual((await prisma.product.findUniqueOrThrow({where:{id:'flatbed'}})).rates,{hourly:125,daily:900});
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{daily:55,weekly:275,monthly:875}],[ids[1],{daily:45,weekly:200,monthly:750}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.fuelType,'gasoline');assert.equal(p.delivery,true);assert.equal(p.availableQuantity,1);assert.deepEqual(p.rates,rates);
      for(const [term,rate]of Object.entries(rates)){
        const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty:1,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{availableQuantity:2}});await apply();assert.equal((await prisma.product.findUniqueOrThrow({where:{id}})).availableQuantity,2);
    }
  });
  test("new heavy hauling trucks seed safely, preserve admin edits and use approved checkout rates", async () => {
    const ids=['mack-trailer-head','ford-f450-dump-flatbed','ford-f550-dump-flatbed'];
    const sql=readFileSync('prisma/migrations/20261118050000_heavy_hauling_trucks/migration.sql','utf8');
    await prisma.$executeRawUnsafe('TRUNCATE "Product" CASCADE');await prisma.$executeRawUnsafe(sql);assert.equal(await prisma.product.count(),0);await ensureCatalogSeeded();
    const seed=JSON.parse(readFileSync('prisma/catalog-seed.json','utf8'));assert.equal(await prisma.product.count(),seed.products.length);
    await prisma.product.deleteMany({where:{id:{in:ids}}});const before=await prisma.product.count();await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);assert.equal(await prisma.product.count(),before+3);
    const cookie=await signup();
    for(const [id,rates]of [[ids[0],{hourly:90,daily:750}],[ids[1],{hourly:60,daily:495}],[ids[2],{hourly:60,daily:495}]] as const){
      const p=await prisma.product.findUniqueOrThrow({where:{id}});assert.equal(p.category,'Heavy Hauling');assert.equal(p.availableQuantity,1);assert.equal(p.delivery,false);assert.deepEqual(p.rates,rates);assert.match(p.image,/-cutout\.png$/);
      for(const [term,rate]of Object.entries(rates)){
        const qty=term==='hourly'?4:1;const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id,term,qty,price:0}]}}});assert.equal(response.status,503,await response.clone().text());
        const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*qty*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
      }
      await prisma.product.update({where:{id},data:{rates:{hourly:99},availableQuantity:2}});await prisma.$executeRawUnsafe(sql);const edited=await prisma.product.findUniqueOrThrow({where:{id}});assert.deepEqual(edited.rates,{hourly:99});assert.equal(edited.availableQuantity,2);
    }
  });
  test("each heavy hauling truck reserves its own single unit for overlapping bookings", async () => {
    const cookie=await signup(),startDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    const payload=(id:string)=>({...booking,details:{startDate,startTime:'09:00',items:[{id,term:'hourly',qty:4}]}});
    for(const id of ['mack-trailer-head','ford-f450-dump-flatbed','ford-f550-dump-flatbed']){
      assert.equal((await req('/api/bookings',{cookie,json:payload(id)})).status,503);
      const conflict=await req('/api/bookings',{cookie,json:payload(id)});assert.equal(conflict.status,409);assert.match((await conflict.json()).error,/available|booked|stock|unit/i);
    }
    assert.equal(await prisma.booking.count(),3);
  });

  test("catalog.js is served for the rentals page", async () => {
    const res = await req("/catalog.js");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /javascript/);
    const body = await res.text();
    assert.match(body, /^window\.CCC_CATALOG=\{"products":\[/);
    assert.ok(!body.includes("</"), "angle brackets are escaped");
  });

  test("all admin loyalty tiers round a KYD 2330 rental discount to the nearest five dollars",async()=>{
    await signup();const admin=await makeAdmin();
    const u=await prisma.user.findUniqueOrThrow({where:{email:'kim@example.com'}});
    for(const [tier,percent,discount,total,date] of [['Silver',5,115,2215,'2034-06-01'],['Gold',10,235,2095,'2034-06-04'],['Platinum',15,350,1980,'2034-06-07']] as const){
      const form={userId:String(u.id),customerName:u.name,customerEmail:u.email,startDate:date,startTime:'08:00',rentalCollection:'pickup',discountChoice:tier,tierDiscountReason:`Approved ${tier} tier`,items:JSON.stringify([{id:'palletjacks',term:'daily',qty:1,periods:1,rate:2330}])};
      const result=await req('/admin/bookings/new',{cookie:admin,form});assert.match(result.headers.get('location')||'',/booking-created/);
      const e=await prisma.estimate.findFirstOrThrow({orderBy:{number:'desc'}}),snapshot=e.snapshot as unknown as EstimateSnapshot;
      assert.equal(snapshot.discountCents,discount*100);assert.equal(e.totalCents,total*100);assert.equal(snapshot.rows.at(-1)?.total,`-${discount.toFixed(2)}`);
      const b=await prisma.booking.findUniqueOrThrow({where:{id:e.bookingId}});assert.equal(b.discountPercent,percent);assert.equal(b.estimateCents,total*100);
    }
  });

  test('cranes and boom trucks offer optional crew without replacing attachments or changing prices',async()=>{
    const machines=await prisma.product.findMany({where:{category:{in:['Rough Terrain Cranes','Boom Trucks']}}});assert.equal(machines.length,6);
    assert.ok(machines.every(p=>p.addOns.includes('rigger-banksman')));
    const before=machines.map(p=>({id:p.id,rates:p.rates,quantity:p.availableQuantity,addOns:p.addOns.filter(id=>id!=='rigger-banksman')}));
    for(const old of before)await prisma.product.update({where:{id:old.id},data:{addOns:old.addOns}});
    const sql=readFileSync('prisma/migrations/20261202120000_crane_crew_addons/migration.sql','utf8');await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);
    for(const old of before){const p=await prisma.product.findUniqueOrThrow({where:{id:old.id}});assert.equal(p.addOns.filter(id=>id==='rigger-banksman').length,1);assert.deepEqual(p.addOns.filter(id=>id!=='rigger-banksman'),old.addOns);assert.deepEqual(p.rates,old.rates);assert.equal(p.availableQuantity,old.quantity);}
    const cookie=await signup();
    for(const[crewTerm,periods,crewTotal]of[['hourly',6,420],['daily',2,1260]] as const){
      await req('/api/bookings',{cookie,json:{...booking,details:{area:'George Town',siteAddress:'Crew add-on test',rentalCollection:'delivery',items:[{id:'altec2595',term:'daily',qty:1},{id:'rigger-banksman',term:crewTerm,qty:2,periods}]}}});
      const b=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'},include:{estimate:true}}),lines=b.items as any[];
      assert.equal(lines.find(l=>l.id==='rigger-banksman').amount,crewTotal);const snapshot=b.estimate!.snapshot as any;assert.equal(snapshot.deliveryCents,15000);assert.equal(snapshot.totalCents,(1035+crewTotal+150)*100);assert.ok(!snapshot.rows.some((r:any)=>/Delivery|Collection/.test(r.item)&&/rigger|banksman/i.test(r.description)));
    }
  });


  test('rigger hourly rate migration preserves daily pricing and saved rental charges',async()=>{
    await prisma.product.update({where:{id:'rigger-banksman'},data:{rates:{hourly:50,daily:315,weekly:1200}}});
    const cookie=await signup();await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'rigger-banksman',term:'hourly',qty:2,periods:4}]}}});
    const old=await prisma.booking.findFirstOrThrow({include:{estimate:true}});assert.equal(old.estimateCents,40000);
    const sql=readFileSync('prisma/migrations/20261202140000_rigger_hourly_rate/migration.sql','utf8');await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);
    assert.deepEqual((await prisma.product.findUniqueOrThrow({where:{id:'rigger-banksman'}})).rates,{hourly:35,daily:315,weekly:1200});
    const saved=await prisma.booking.findUniqueOrThrow({where:{id:old.id},include:{estimate:true}});assert.equal(saved.estimateCents,40000);assert.deepEqual(saved.items,old.items);assert.deepEqual(saved.estimate!.pdf,old.estimate!.pdf);
    await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'rigger-banksman',term:'hourly',qty:2,periods:4}]}}});
    assert.equal((await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}})).estimateCents,28000);
  });

  test("rigger headcount and hourly or daily duration price consistently through checkout, PDFs and admin edits",async()=>{
    const cookie=await signup(),admin=await makeAdmin();
    const crew=await prisma.product.findUniqueOrThrow({where:{id:'rigger-banksman'}});assert.deepEqual(crew.rates,{hourly:35,daily:315});assert.equal(crew.operatorService,true);
    for(const [term,periods,total]of [['daily',1,630],['daily',3,1890],['hourly',4,280]] as const){
      const response=await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'rigger-banksman',term,qty:2,periods}]}}});assert.equal(response.status,503,await response.clone().text());
      let b=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(b.estimateCents,total*100);const line=(b.items as any)[0];assert.equal(line.qty,2);assert.equal(line.periods??1,periods);assert.equal(line.amount,total);assert.equal(line.operator,true);
      const e=await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}}),snapshot=e.snapshot as unknown as EstimateSnapshot;assert.equal(snapshot.totalCents,total*100);assert.match(snapshot.rows[0].description,new RegExp(`2 riggers × ${periods} ${term==='hourly'?'hour':'day'}${periods===1?'':'s'}`));
      if(term==='hourly'){
        const form={version:b.updatedAt.toISOString(),userId:String(b.userId),customerName:b.customerName,customerEmail:b.customerEmail,startDate:'2035-12-01',startTime:'08:00',area:'George Town',siteAddress:'Rigger job',rentalCollection:'delivery',reason:'Extend crew work to six hours',items:JSON.stringify([{id:'rigger-banksman',term:'hourly',qty:2,periods:6}])};
        const edit=await req(`/admin/bookings/${b.id}/edit`,{cookie:admin,form});assert.match(edit.headers.get('location')||'',/booking-edited/);b=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(b.estimateCents,42000);
      }
    }
    for(const periods of [0,1.5,8785])assert.equal((await req('/api/bookings',{cookie,json:{...booking,details:{items:[{id:'rigger-banksman',term:'hourly',qty:2,periods}]}}})).status,400);
  });
  test("new bookings round the total equipment discount to the nearest $5 and keep earlier estimates unchanged", async () => {
    const customer=await signup();await prisma.user.update({where:{email:"kim@example.com"},data:{rewardCreditCents:500000}});
    await prisma.product.update({where:{id:"rt40"},data:{rates:{daily:985}}});
    await req("/api/bookings",{cookie:customer,json:{...booking,details:{items:[{id:"rt40",term:"daily",qty:1}]}}});
    const first=await prisma.booking.findFirstOrThrow();assert.equal(first.discountPercent,5);assert.equal(first.estimateCents,93500);
    await prisma.product.update({where:{id:"rt40"},data:{rates:{daily:990}}});
    await req("/api/bookings",{cookie:customer,json:{...booking,details:{items:[{id:"rt40",term:"daily",qty:1}]}}});
    const second=await prisma.booking.findFirstOrThrow({orderBy:{id:"desc"}});assert.equal(second.estimateCents,94000);
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:first.id}})).estimateCents,93500);
  });

  test("bookings are priced on the server, with the tier discount on all priced items", async () => {
    const customer = await signup();
    const admin = await makeAdmin();
    await prisma.user.update({ where: { id: 1 }, data: { rewardCreditCents: 5_000_00 } }); // Silver, 5%
    const items = [
      { id: "rt40", term: "hourly", qty: 4 }, // 145 × 4 = 580
      { id: "telehandler-operator", term: "hourly", qty: 4 }, // operator, 35 × 4 = 140, eligible for discount
      { id: "lifting-10", term: "daily", qty: 1 }, // size option, 50
      { id: "spreaderbar-9", term: "quote", qty: 1 }, // known inventory, unpriced
    ];
    const pricedResponse=await req("/api/bookings", { json: { ...booking, details: { phone: "345 555 0100", startDate: "2030-05-15", startTime: "08:00", area: "George Town", siteAddress: "1 Test Rd", items } }, cookie: customer });
    assert.equal(pricedResponse.status,503,await pricedResponse.clone().text());
    const saved = await prisma.booking.findFirstOrThrow({ where: { userId: 1 } });
    const lines = saved.items as { id: string; amount: number | null; operator: boolean; name: string }[];
    assert.deepEqual(lines.map(l => l.amount), [580, 140, 50, null]);
    assert.equal(lines[2].name, "Lifting Beams — 10′ × 8″");
    assert.equal(saved.estimateCents, (580 + 50 + 140 - 40) * 100);
    assert.equal(saved.startDate?.toISOString().slice(0, 10), "2030-05-15");
    assert.equal(saved.area, "George Town");
    const page = await (await req(`/admin/bookings/${saved.id}`, { cookie: admin })).text();
    assert.match(page, /Job details/);
    assert.match(page, /To be quoted/);
  });

  test("fuel-return conditions come from catalog engines and remain in the signed booking", async () => {
    const cookie=await signup();
    await req("/api/bookings",{cookie,json:{...booking,details:{rentalCollection:"pickup",items:[{id:"compressor",term:"daily",qty:1,fuelType:"diesel"},{id:"diesel-mixer-9-cu-ft",term:"daily",qty:2},{id:"g25",term:"weekly",qty:1},{id:"palletjacks",term:"daily",qty:1},{id:"rt40",term:"daily",qty:1},{id:"national1400",term:"daily",qty:1}]}}});
    const saved=await prisma.booking.findFirstOrThrow();assert.equal(saved.rentalCollection,"delivery");
    assert.match(saved.termsText,/40 Gal Gas Air Compressor: Return with a full tank of gasoline/);
    assert.match(saved.termsText,/9 cu ft Towable Cement Mixer.*Return with a full tank of diesel fuel/);
    assert.match(saved.termsText,/Wacker Neuson G25: Return with a full tank of diesel fuel/);
    assert.doesNotMatch(saved.termsText.split("FUEL RETURN REQUIREMENTS")[1],/Pallet Jacks|Terex|National/);
    for(const id of ["rt40","national1400"]) assert.equal((saved.items as {id:string;fuelType?:string}[]).find(i=>i.id===id)?.fuelType,undefined);
    const lines=saved.items as {id:string;fuelType?:string}[];assert.equal(lines.find(i=>i.id==="compressor")?.fuelType,"gasoline");assert.equal(lines.find(i=>i.id==="diesel-mixer-9-cu-ft")?.fuelType,"diesel");
    await req("/api/bookings",{cookie,json:{...booking,details:{items:[{id:"mini-welder",term:"daily",qty:1},{id:"cord100",term:"daily",qty:1}]}}});
    const electric=await prisma.booking.findFirstOrThrow({orderBy:{id:"desc"}});assert.equal(electric.termsText,booking.termsText);assert.equal(electric.rentalCollection,null);
  });
  test("admins maintain engine fuel without losing it on unrelated edits", async () => {
    const admin=await makeAdmin();const form={name:"40 Gal Gas Air Compressor",spec:"Gasoline compressor",description:"Jobsite compressor",rate_daily:"75",sortOrder:"20",listed:"on",delivery:"on"};
    assert.equal((await req("/admin/catalog/compressor",{cookie:admin,form})).status,302);
    assert.equal((await prisma.product.findUniqueOrThrow({where:{id:"compressor"}})).fuelType,"gasoline");
    const bad=await req("/admin/catalog/compressor",{cookie:admin,form:{...form,fuelType:"kerosene"}});assert.equal(bad.status,400);
    assert.equal((await req("/admin/catalog/compressor",{cookie:admin,form:{...form,fuelType:"diesel"}})).status,302);
    assert.equal((await prisma.product.findUniqueOrThrow({where:{id:"compressor"}})).fuelType,"diesel");
    const changed=(await buildCatalog()).products.find(p=>p.id==="compressor")!;assert.equal(changed.fuelType,"diesel");assert.equal(changed.delivery,true);
  });

  test("admin price changes reach the site and new bookings, not old ones", async () => {
    const admin = await makeAdmin();
    const items = [{ id: "rt40", term: "hourly", qty: 4 }];
    await req("/api/bookings", { json: { ...booking, details: { items } }, cookie: admin });
    const form = { name: "Terex RT40", spec: "40 ton", description: "Compact crane.", rate_hourly: "150", rate_daily: "1,215", sortOrder: "30", listed: "on" };
    const saved = await req("/admin/catalog/rt40", { form, cookie: admin });
    assert.equal(saved.headers.get("location"), "/admin/catalog/rt40?notice=saved");
    assert.match(await (await req("/catalog.js")).text(), /"id":"rt40"[^}]*"rates":\{"hourly":150,"daily":1215\}/);
    await req("/api/bookings", { json: { ...booking, details: { items } }, cookie: admin });
    const [first, second] = await prisma.booking.findMany({ orderBy: { id: "asc" } });
    assert.equal(first.estimateCents, 580_00);
    assert.equal(second.estimateCents, 600_00);
  });

  test("complete vibrator rate migration includes every shaft/head, monthly checkout and preserves earlier estimates", async () => {
    const cookie=await signup(),ids=['wyco-995','wyco-8914','wyco-8920','wyco-750d','wyco-750eh'];
    for(const [id,rates]of [['wyco-995',{daily:35,weekly:125}],['wyco-8914',{daily:15,weekly:50}],['wyco-8920',{daily:20,weekly:75}],['wyco-750d',{daily:5,weekly:20}],['wyco-750eh',{daily:5,weekly:20}]] as const)await prisma.product.update({where:{id},data:{rates}});
    const lines=(term:string,shaft='wyco-8920',head='wyco-750d',qty=1)=>['wyco-995',shaft,head].map(id=>({id,term,qty}));
    await req('/api/bookings',{cookie,json:{...booking,details:{rentalCollection:'pickup',items:lines('daily')}}});
    const old=await prisma.booking.findFirstOrThrow(),oldEstimate=await prisma.estimate.findFirstOrThrow({where:{bookingId:old.id}});assert.equal(old.estimateCents,6000);
    await prisma.booking.update({where:{id:old.id},data:{status:'CANCELLED'}});
    const before=await prisma.product.findMany({where:{id:{in:ids}}});
    await prisma.$executeRawUnsafe(readFileSync('prisma/migrations/20261118040000_complete_vibrator_rental_rates/migration.sql','utf8'));
    for(const p of before){const updated=await prisma.product.findUniqueOrThrow({where:{id:p.id}});assert.equal(updated.availableQuantity,p.availableQuantity);assert.equal(updated.setPart,p.setPart);}
    for(const [term,rate]of Object.entries({daily:35,weekly:150,monthly:500})){
      for(const shaft of ['wyco-8914','wyco-8920'])for(const head of ['wyco-750d','wyco-750eh'])assert.equal((await priceItems(lines(term,shaft,head,2),0)).estimateCents,rate*200);
      const response=await req('/api/bookings',{cookie,json:{...booking,details:{rentalCollection:'pickup',items:lines(term).map(i=>({...i,price:0}))}}});assert.equal(response.status,503,await response.clone().text());
      const saved=await prisma.booking.findFirstOrThrow({orderBy:{id:'desc'}});assert.equal(saved.estimateCents,rate*100);await prisma.booking.update({where:{id:saved.id},data:{status:'CANCELLED'}});
    }
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:old.id}})).estimateCents,6000);
    assert.deepEqual(Buffer.from((await prisma.estimate.findUniqueOrThrow({where:{number:oldEstimate.number}})).pdf),Buffer.from(oldEstimate.pdf));
  });

  test("bookings refuse an incomplete vibrator set, and set parts are edited in the catalog", async () => {
    const cookie = await signup();
    const motorOnly = await req("/api/bookings", { json: { ...booking, details: { items: [{ id: "wyco-995", term: "daily", qty: 1 }] } }, cookie });
    assert.equal(motorOnly.status, 400);
    assert.match((await motorOnly.json()).error, /Wyco Concrete Vibrator — Complete Rental has to be rented as a set, with one shaft and one head/);
    assert.equal(await prisma.booking.count(), 0);
    const set = [
      { id: "wyco-995", term: "daily", qty: 1 },
      { id: "wyco-8920", term: "daily", qty: 1 },
      { id: "wyco-750d", term: "daily", qty: 1 },
    ];
    assert.equal((await req("/api/bookings", { json: { ...booking, details: { items: set } }, cookie })).status, 503, "saved (the alert can't send in tests)");
    assert.equal((await buildCatalog()).products.find(p => p.id === "wyco-8920")?.setPart, "Shaft");

    // Clearing a head's set part in the editor makes it an ordinary item again.
    const admin = await makeAdmin();
    const form = { name: "Wyco 750-D Pencil Square Head", spec: "13/16″ square head", description: "Square head.", rate_daily: "5", rate_weekly: "20", sortOrder: "500", listed: "on", setPart: "" };
    const saved = await req("/admin/catalog/wyco-750d", { form, cookie: admin });
    assert.equal(saved.headers.get("location"), "/admin/catalog/wyco-750d?notice=saved");
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: "wyco-750d" } })).setPart, null);
    assert.equal((await req("/api/bookings", { json: { ...booking, details: { items: [{ id: "wyco-750d", term: "daily", qty: 1 }] } }, cookie })).status, 503);
  });

  test("add-ons and generator suggestions come from the catalog", async () => {
    const catalog = await buildCatalog();
    const byId = new Map(catalog.products.map(p => [p.id as string, p]));
    assert.deepEqual(byId.get("rt40")!.addOns, ["rigger-banksman", "bin", "liftingbeams", "spreaderbars", "spreaderbeams", "concrete-bottom", "concrete-side", "blockforks"]);
    assert.deepEqual(byId.get("gth844")!.addOns, ["jib", "bucket", "manbasket", "telehandler-blockfork"]);
    assert.equal(byId.get("rt40")!.needsPower, undefined);
    assert.equal(byId.get("mini-welder")!.needsPower, true);
    assert.equal(byId.get("compressor")!.needsPower, undefined); // petrol
  });

  test("admins choose which add-ons go with each item", async () => {
    const admin = await makeAdmin();
    const base = { name: "Terex RT40", spec: "40 ton", description: "Compact crane.", rate_hourly: "145", sortOrder: "30", listed: "on" };
    const post = (extra: string) =>
      app.request("/admin/catalog/rt40", {
        method: "POST",
        headers: { cookie: admin, "content-type": "application/x-www-form-urlencoded", "x-real-ip": randomUUID() },
        body: `${new URLSearchParams(base)}&${extra}`,
      });
    // Keep three of the seven, tick the power box.
    const saved = await post("addOns=blockforks&addOns=bin&addOns=liftingbeams&needsPower=on");
    assert.equal(saved.headers.get("location"), "/admin/catalog/rt40?notice=saved");
    let rt40 = await prisma.product.findUniqueOrThrow({ where: { id: "rt40" } });
    assert.deepEqual(rt40.addOns, ["bin", "liftingbeams", "blockforks"], "existing order is kept");
    assert.equal(rt40.needsPower, true);
    // The man basket only fits the National 1400H, and unknown ids are refused.
    assert.equal((await post("addOns=national-manbasket")).status, 400);
    assert.equal((await post("addOns=not-a-product")).status, 400);
    // Unticking everything means no prompt.
    await post("");
    rt40 = await prisma.product.findUniqueOrThrow({ where: { id: "rt40" } });
    assert.deepEqual(rt40.addOns, []);
    const page = await (await req("/admin/catalog/national1400", { cookie: admin })).text();
    assert.match(page, /National 1400H Man Basket/);
  });

  test("catalog form validation", async () => {
    const admin = await makeAdmin();
    const base = { name: "Terex RT40", spec: "40 ton", description: "Compact crane.", rate_hourly: "150", sortOrder: "30" };
    for (const form of [
      { ...base, name: "<script>" },
      { ...base, rate_hourly: "" },
      { ...base, rate_hourly: "abc" },
      { ...base, sortOrder: "x" },
    ]) {
      assert.equal((await req("/admin/catalog/rt40", { form, cookie: admin })).status, 400, JSON.stringify(form));
    }
  });

  test("admins can add equipment with a photo, and delete it", async () => {
    const admin = await makeAdmin();
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082", "hex");
    const make = async (file: Blob) => {
      const fd = new FormData();
      Object.entries({ name: "Mini Excavator", category: "Construction Plant / Equipment", spec: "1.7 ton", description: "Compact digger.", rate_daily: "250", sortOrder: "999", listed: "on" }).forEach(([k, v]) => fd.append(k, v));
      fd.append("image", file, "digger.png");
      return app.request("/admin/catalog/new", { method: "POST", body: fd, headers: { cookie: admin, "x-real-ip": randomUUID() } });
    };
    const fake = await make(new Blob(["<html>not an image</html>"], { type: "image/png" }));
    assert.equal(fake.status, 400);
    const res = await make(new Blob([png], { type: "image/png" }));
    assert.equal(res.status, 302);
    const product = await prisma.product.findFirstOrThrow({ where: { isCustom: true } });
    assert.match(product.id, /^mini-excavator-[0-9a-f]{4}$/);
    assert.match(product.image, /^\/uploads\/[a-z0-9]+$/);
    const image = await req(product.image);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.equal(image.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.match(await (await req("/catalog.js")).text(), /"category":"Construction Plant \/ Equipment"/);

    // Original items can't be deleted; custom ones can, with their upload.
    await req("/admin/catalog/rt40/delete", { form: {}, cookie: admin });
    assert.equal(await prisma.product.count({ where: { id: "rt40" } }), 1);
    const del = await req(`/admin/catalog/${product.id}/delete`, { form: {}, cookie: admin });
    assert.equal(del.headers.get("location"), "/admin/catalog?notice=deleted");
    assert.equal(await prisma.upload.count(), 0);
  });

  test("size prices can be edited or set to priced on request", async () => {
    const admin = await makeAdmin();
    const options = await prisma.riggingOption.findMany({ where: { productId: "liftingbeams" }, orderBy: { sortOrder: "asc" } });
    const form: Record<string, string> = {};
    for (const o of options) {
      form[`size_${o.id}`] = o.size;
      form[`price_${o.id}`] = o.id === "lifting-10" ? "60" : o.id === "lifting-30" ? "" : String(o.price);
    }
    const res = await req("/admin/catalog/liftingbeams/sizes", { form, cookie: admin });
    assert.equal(res.headers.get("location"), "/admin/catalog/liftingbeams?notice=sizes-saved");
    const sizes = (await buildCatalog()).riggingSizes.liftingbeams;
    assert.equal(sizes.find(o => o.id === "lifting-10")?.price, 60);
    assert.equal("price" in sizes.find(o => o.id === "lifting-30")!, false);
  });

  test("calendar shows bookings on their dates and flags clashes", async () => {
    const admin = await makeAdmin();
    const crane = { items: [{ id: "rt890e", term: "daily", qty: 1 }] }; // one unit available
    await req("/api/bookings", { json: { ...booking, details: { ...crane, startDate: "2030-05-15" } }, cookie: admin });
    await req("/api/bookings", { json: { ...booking, customerName: "Lee Bodden", details: { ...crane, startDate: "2030-05-14" } }, cookie: admin });
    let page = await (await req("/admin/calendar?month=2030-05", { cookie: admin })).text();
    assert.match(page, /May 2030/);
    assert.match(page, /00001/);
    assert.doesNotMatch(page, /Possible clashes/);

    // Admin schedule changes must also respect inventory.
    const bad = await req("/admin/bookings/2/schedule", { form: { scheduleStart: "2030-05-16", scheduleEnd: "2030-05-14" }, cookie: admin });
    assert.equal(bad.headers.get("location"), "/admin/bookings/2?notice=bad-schedule");
    const conflict=await req("/admin/bookings/2/schedule", { form: { scheduleStart: "2030-05-14", scheduleEnd: "2030-05-16" }, cookie: admin });
    assert.match(conflict.headers.get('location')!,/inventory-conflict/);
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:2}})).scheduleStart,null);
    page = await (await req("/admin/calendar?month=2030-05", { cookie: admin })).text();
    assert.doesNotMatch(page, /Possible clashes/);

    // Declined bookings drop off the calendar.
    await req("/admin/bookings/1/decline", { form: {}, cookie: admin });
    page = await (await req("/admin/calendar?month=2030-05", { cookie: admin })).text();
    assert.doesNotMatch(page, /Possible clashes/);
  });

  test("bookings export as CSV for admins only", async () => {
    const customer = await signup();
    await req("/api/bookings", { json: { ...booking, customerName: "=HYPERLINK(\"x\")", details: { phone: "+1 345 555 0100", items: [{ id: "rt40", term: "hourly", qty: 4 }] } }, cookie: customer });
    assert.equal((await req("/admin/bookings/export.csv", { cookie: customer })).status, 302);
    const admin = await makeAdmin();
    await req("/admin/bookings/1/approve", { form: {}, cookie: admin });
    await req("/admin/bookings/1/paid", { form: { amount: "551" }, cookie: admin });
    const res = await req("/admin/bookings/export.csv?status=paid", { cookie: admin });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="ccc-bookings-paid-\d{4}-\d{2}-\d{2}\.csv"/);
    const csv = await res.text();
    const [header, row] = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.match(header, /^"Reference","Received \(Cayman time\)","Status"/);
    assert.match(row, /^"CCC-00001",/);
    assert.match(row, /"'=HYPERLINK\(""x""\)"/);
    assert.match(row, /"'\+1 345 555 0100"/);
    assert.match(row, /"P&H Omega 40 \(Hourly × 4\)",580,551,/);
    const none = await (await req("/admin/bookings/export.csv?status=declined", { cookie: admin })).text();
    assert.equal(none.replace(/^\uFEFF/, "").trim().split("\r\n").length, 1);
  });

  test("forgot password without customer email shows how to get help", async () => {
    const page = await (await req("/account/forgot")).text();
    assert.match(page, /Account recovery email is temporarily unavailable/);
  });

  test("pages render", async () => {
    for (const path of ["/account", "/account/forgot", "/privacy"]) {
      const res = await req(path);
      assert.equal(res.status, 200, path);
      assert.match(await res.text(), /^<!doctype html>/);
    }
    const customer = await signup();
    assert.equal((await req("/account/profile", { cookie: customer })).status, 200);
    const admin = await makeAdmin();
    await req("/api/bookings", { json: booking, cookie: customer });
    for (const path of [
      "/admin/bookings",
      "/admin/bookings?status=all",
      "/admin/bookings/1",
      "/admin/customers",
      "/admin/customers?q=kim",
      "/admin/customers/1",
      "/admin/calendar",
      "/admin/calendar?month=2030-01",
      "/admin/catalog",
      "/admin/catalog/new",
      "/admin/catalog/rt40",
      "/admin/catalog/liftingbeams",
    ]) {
      assert.equal((await req(path, { cookie: admin })).status, 200, path);
    }
  });
  test("company staff are suggested only their matching verified work domain and pool loyalty", async () => {
    const sent = captureEmails();
    const first = await req("/account/signup", { form: { name: "First Staff", email: "first@acme.ky", phone: "345 555 0100", company: "Acme Ltd", password: "longenough1" } });
    assert.equal(first.status, 302);
    let firstUser = await prisma.user.findUniqueOrThrow({ where: { email: "first@acme.ky" } });
    assert.equal(firstUser.companyAccountId, null);
    assert.equal(await prisma.company.count(), 0);
    await req(confirmPath(sent.find(m => m.to.includes("first@acme.ky"))!.text));
    firstUser = await prisma.user.findUniqueOrThrow({ where: { id: firstUser.id } });
    assert.ok(firstUser.companyAccountId);
    const suggestion = await (await req("/account/company-suggestion?email=second%40acme.ky")).json();
    assert.equal(suggestion.company, "Acme Ltd");
    const other = await (await req("/account/company-suggestion?email=intruder%40other.ky")).json();
    assert.equal(other.company, null);
    const second = await req("/account/signup", { form: { name: "Second Staff", email: "second@acme.ky", phone: "345 555 0101", company: "Acme Ltd", password: "longenough1" } });
    await req(confirmPath(sent.find(m => m.to.includes("second@acme.ky"))!.text));
    const secondUser = await prisma.user.findUniqueOrThrow({ where: { email: "second@acme.ky" } });
    assert.equal(secondUser.companyAccountId, firstUser.companyAccountId);
    const booked = await req("/api/bookings", { json: { ...booking, details: { items: [{ id: "rt40", term: "daily", qty: 1 }] } }, cookie: sessionCookie(first) });
    assert.equal(booked.status, 201);
    const saved = await prisma.booking.findFirstOrThrow();
    assert.equal(saved.companyAccountId, firstUser.companyAccountId);
    await prisma.booking.update({ where: { id: saved.id }, data: { status: "PAID", amountPaidCents: 600000 } });
    for (const cookie of [sessionCookie(first), sessionCookie(second)]) {
      const data = await (await req("/api/rewards", { cookie })).json();
      assert.equal(data.rewards.tier, "Silver");assert.equal(data.rewards.points, 6000);
    }
    const secondPage = await (await req("/account/profile", { cookie: sessionCookie(second) })).text();
    assert.doesNotMatch(secondPage, new RegExp("CCC-" + String(saved.id).padStart(5, "0")), "staff do not gain access to each other's bookings");
    const changed = await req("/account/profile", { cookie: sessionCookie(first), form: { name: "First Staff", email: "first@other.ky", company: "Other", phone: "345 555 0100" } });
    assert.equal(changed.status, 302);
    const moved = await prisma.user.findUniqueOrThrow({ where: { id: firstUser.id } });
    assert.equal(moved.companyAccountId, null);assert.equal(moved.emailVerifiedAt, null);
    assert.equal((await req("/api/bookings", { cookie: sessionCookie(first), json: booking })).status, 401, "changed work email must be verified before booking");
    const remaining = await (await req("/api/rewards", { cookie: sessionCookie(second) })).json();
    assert.equal(remaining.rewards.points, 6000, "company spend remains with the original company when staff leave");
  });

  test("existing shared companies reject unrelated emails and checkout/profile bypasses", async () => {
    await prisma.company.create({ data: { name: "Acme Ltd", nameKey: "acme", domain: "acme.ky" } });
    for (const email of ["fake@gmail.com", "fake@yahoo.com", "fake@other.ky", "fake@acme.ky.attacker.com"]) {
      const response = await req("/account/signup", { form: { name: "Intruder", email, phone: "345 555 0100", company: "Acme Ltd", password: "longenough1" } });
      assert.equal(response.status, 400, email);
    }
    const cookie = await signup();
    const profile = await req("/account/profile", { cookie, form: { name: "Kim Ebanks", email: "kim@example.com", company: "Acme Ltd", phone: "345 555 0100" } });
    assert.equal(profile.status, 400);
    await req("/api/bookings", { cookie, json: { ...booking, details: { company: "Acme Ltd", items: [] } } });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "kim@example.com" } });
    assert.equal(user.companyAccountId, null);
    assert.equal((await prisma.booking.findFirstOrThrow()).companyAccountId, null);
  });

  test("admin company-domain mappings support trading names and company credits", async () => {
    const adminCookie = await makeAdmin();
    assert.equal((await req("/admin/companies", { cookie: adminCookie, form: { name: "Island Construction", domain: "ic.ky" } })).status, 302);
    const company = await prisma.company.findUniqueOrThrow({ where: { domain: "ic.ky" } });
    const user = await prisma.user.create({ data: { email: "staff@ic.ky", name: "Staff", company: "Island Construction", emailVerifiedAt: new Date(), passwordHash: await hashPassword("longenough1") } });
    await syncCompanyMembership(user.id);
    await req(`/admin/customers/${user.id}/credit`, { cookie: adminCookie, form: { credit: "6000" } });
    assert.equal((await prisma.company.findUniqueOrThrow({ where: { id: company.id } })).rewardCreditCents, 600000);
    assert.equal((await req("/admin/companies", { cookie: adminCookie })).status, 200);
    assert.equal((await req("/admin/companies", { form: { name: "Bad", domain: "gmail.com" }, cookie: adminCookie })).headers.get("location"), "/admin/companies?error=invalid");
  });

  test("company registration accepts @domain and displays a saved company with its email domain", async () => {
    const adminCookie = await makeAdmin();
    const response = await req("/admin/companies", { cookie: adminCookie, form: { name: "Paragon Builders", domain: "@paragon.ky" } });
    assert.equal(response.headers.get("location"), "/admin/companies?saved=1");
    assert.equal((await prisma.company.findUniqueOrThrow({ where: { domain: "paragon.ky" } })).name, "Paragon Builders");
    const page = await (await req("/admin/companies?saved=1", { cookie: adminCookie })).text();
    assert.match(page, /Company registered successfully/);assert.match(page, /Paragon Builders/);assert.match(page, /@paragon.ky/);
    const suggestion = await (await req("/account/company-suggestion?email=staff%40paragon.ky")).json();assert.equal(suggestion.company, "Paragon Builders");
    const duplicate = await req("/admin/companies", { cookie: adminCookie, form: { name: "Paragon Builders", domain: "paragon.ky" } });
    assert.equal(duplicate.headers.get("location"), "/admin/companies?error=duplicate");
    const email = await req("/admin/companies", { cookie: adminCookie, form: { name: "Other Builders", domain: "staff@otherbuilders.ky" } });assert.equal(email.headers.get("location"), "/admin/companies?saved=1");
  });

  test("unverified personal accounts cannot bypass confirmation when email delivery is unavailable", async () => {
    const response = await req("/account/signup", { form: { name: "New Customer", email: "new@gmail.com", phone: "345 555 0100", password: "longenough1" } });
    assert.equal(response.headers.get("location"), "/account/verify?notice=send-failed");
    assert.equal((await req("/api/bookings", { json: booking, cookie: sessionCookie(response) })).status, 401);
    const page = await (await req("/account")).text();assert.match(page, /Forgot username or password/);assert.match(page, /email address is your username/);
  });

  test("expired recovery links fail and concurrent reset requests cannot reuse the same token", async () => {
    await signup();const sent = captureEmails();
    await req("/account/forgot", { form: { email: "kim@example.com" } });
    const oldToken = sent.at(-1)!.text.match(/\/account\/reset\?token=([\w-]+)/)![1];
    await prisma.passwordReset.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await req(`/account/reset?token=${oldToken}`)).status, 400);
    await req("/account/forgot", { form: { email: "kim@example.com" } });
    const token = sent.at(-1)!.text.match(/\/account\/reset\?token=([\w-]+)/)![1];
    const responses = await Promise.all(["first-new-pass", "second-new-pass"].map(password => req("/account/reset", { form: { token, password } })));
    assert.deepEqual(responses.map(r => r.status).sort(), [302, 400]);
  });

  test("full trading names register shared work domains without allowing duplicate company names for that domain", async () => {
    const sent = captureEmails();
    const response = await req("/account/signup", {form:{name:"First Staff",email:"first@paragon.ky",phone:"345 555 0100",company:"Paragon Builders",password:"longenough1"}});
    assert.equal(response.status,302);assert.equal(await prisma.company.count(),0);
    const pending=await req("/account/signup", {form:{name:"Pending Staff",email:"pending@paragon.ky",phone:"345 555 0104",company:"Paragon Civil",password:"longenough1"}});
    assert.equal(pending.status,302);
    await req(confirmPath(sent.find(m=>m.to.includes("first@paragon.ky"))!.text));
    await req(confirmPath(sent.find(m=>m.to.includes("pending@paragon.ky"))!.text));
    const company=await prisma.company.findUniqueOrThrow({where:{domain:"paragon.ky"}});
    assert.equal(company.name,"Paragon Builders");assert.equal(company.ownerEmail,null);
    const second=await req("/account/signup", {form:{name:"Second Staff",email:"second@paragon.ky",phone:"345 555 0101",company:"Paragon Builders",password:"longenough1"}});
    assert.equal(second.status,302);
    await req(confirmPath(sent.find(m=>m.to.includes("second@paragon.ky"))!.text));
    const staff=await prisma.user.findMany({where:{companyAccountId:company.id}});assert.equal(staff.length,3);
    const duplicate=await req("/account/signup",{form:{name:"Third Staff",email:"third@paragon.ky",phone:"345 555 0102",company:"Duplicate Paragon",password:"longenough1"}});
    assert.equal(duplicate.status,400);assert.equal(await prisma.company.count(),1);
    for(const email of ["other@gmail.com","other@unrelated.ky"]){
      const rejected=await req("/account/signup",{form:{name:"Other Staff",email,phone:"345 555 0103",company:"Paragon Builders",password:"longenough1"}});assert.equal(rejected.status,400);
    }
  });

  test("domainless directory listings are searchable and claimed only by the first verified email", async () => {
    const sent=captureEmails();
    const company=await prisma.company.create({data:{name:"Island Garden Services",nameKey:"islandgardenservices",rewardCreditCents:2500}});
    const choices=await(await req("/account/company-search?q=Island&email=owner%40gmail.com")).json();
    assert.deepEqual(choices.companies,[{name:company.name,domain:null}]);
    const first=await req("/account/signup",{form:{name:"Owner",email:"owner@gmail.com",phone:"345 555 0141",company:company.name,password:"longenough1"}});
    assert.equal(first.status,302);assert.equal((await prisma.company.findUniqueOrThrow({where:{id:company.id}})).ownerEmail,null);
    await req(confirmPath(sent.find(m=>m.to.includes("owner@gmail.com"))!.text));
    const saved=await prisma.company.findUniqueOrThrow({where:{id:company.id}});assert.equal(saved.ownerEmail,"owner@gmail.com");assert.equal(saved.domain,null);assert.equal(saved.rewardCreditCents,2500);
    for(const email of["other@gmail.com","staff@newcompany.ky"]){const rejected=await req("/account/signup",{form:{name:"Other",email,phone:"345 555 0142",company:company.name,password:"longenough1"}});assert.equal(rejected.status,400);}
    const outsider=await(await req("/account/company-search?q=Island&email=other%40gmail.com")).json();assert.equal(outsider.companies.length,0);assert.equal(JSON.stringify(outsider).includes("owner@gmail.com"),false);
    assert.equal((await(await req("/account/company-search?q=Island&email=owner%40gmail.com")).json()).companies.length,1);
  });

  test("concurrent verified claims cannot share a domainless company or promote its work domain", async () => {
    const company=await prisma.company.create({data:{name:"Cayman Gardeners",nameKey:"caymangardeners"}});
    const users=await Promise.all(["one@builders.ky","two@builders.ky"].map(email=>prisma.user.create({data:{name:"Staff",email,passwordHash:"unused",company:company.name,emailVerifiedAt:new Date()}})));
    await Promise.all(users.map(user=>syncCompanyMembership(user.id)));
    const saved=await prisma.company.findUniqueOrThrow({where:{id:company.id}});assert.equal(saved.domain,null);assert.ok(users.some(u=>u.email===saved.ownerEmail));assert.equal(await prisma.user.count({where:{companyAccountId:company.id}}),1);
    const suggestion=await(await req("/account/company-suggestion?email=third%40builders.ky")).json();assert.equal(suggestion.company,null);
    for(const email of["staff@telecayman.ky","staff@easyconnect.ky"])assert.equal(companyEmailDomain(email),null);
  });

  test("verified additional work domains retain legacy owners, share company rewards and cannot create duplicates",async()=>{
    const legacy=await prisma.company.create({data:{name:"J&R Construction",nameKey:"jrconstruction",ownerEmail:"legacy-owner@gmail.com",rewardCreditCents:600000}});
    const green=await prisma.company.create({data:{name:"GreenTech Solar",nameKey:"greentechsolar",domain:"greentechsolar.ky",rewardCreditCents:120000}});
    const sql=readFileSync("prisma/migrations/20261128190000_verified_company_email_domains/migration.sql","utf8");
    const apply=async()=>{for(const match of sql.matchAll(/INSERT INTO "CompanyEmailDomain"[^;]+;/g))await prisma.$executeRawUnsafe(match[0]);};
    await apply();await apply();assert.equal(await prisma.companyEmailDomain.count(),2);
    for(const [domain,name]of[["jrconstructionltd.ky",legacy.name],["greentech.ky",green.name]])assert.equal((await(await req(`/account/company-suggestion?email=staff%40${domain}`)).json()).company,name);
    const users=[];for(const email of["legacy-owner@gmail.com","one@jrconstructionltd.ky","two@jrconstructionltd.ky"]){const user=await prisma.user.create({data:{name:"Staff",email,company:legacy.name,emailVerifiedAt:new Date(),passwordHash:"unused"}});await syncCompanyMembership(user.id);users.push(user);assert.equal((await rewardsForUser(user.id)).points,6000);}
    assert.equal(await prisma.user.count({where:{companyAccountId:legacy.id}}),3);const unchanged=await prisma.company.findUniqueOrThrow({where:{id:legacy.id}});assert.equal(unchanged.ownerEmail,"legacy-owner@gmail.com");assert.equal(unchanged.rewardCreditCents,600000);assert.equal(unchanged.domain,null);
    const duplicate=await req("/account/signup",{form:{name:"New Name",email:"third@jrconstructionltd.ky",phone:"345 555 0160",company:"Duplicate JR",password:"longenough1"}});assert.equal(duplicate.status,400);
    const unrelated=await req("/account/signup",{form:{name:"Other",email:"other@gmail.com",phone:"345 555 0161",company:legacy.name,password:"longenough1"}});assert.equal(unrelated.status,400);
    const admin=await makeAdmin();assert.match((await req("/admin/companies",{cookie:admin,form:{name:"Another JR",domain:"jrconstructionltd.ky"}})).headers.get("location")!,/duplicate/);
    const deleted=await req(`/admin/companies/${legacy.id}/email-domains/remove`,{cookie:admin,form:{domain:"jrconstructionltd.ky"}});assert.match(deleted.headers.get("location")!,/detached=2/);assert.equal(await prisma.user.count({where:{companyAccountId:legacy.id}}),1);assert.equal((await rewardsForUser(users[0].id)).points,6000);
    assert.equal((await req(`/admin/companies/${legacy.id}/email-domains`,{form:{domain:"new-jr.ky"}})).status,302);assert.equal(await prisma.companyEmailDomain.count({where:{domain:"new-jr.ky"}}),0);
    await req(`/admin/companies/${legacy.id}/email-domains`,{cookie:admin,form:{domain:"new-jr.ky"}});assert.equal(await prisma.companyEmailDomain.count({where:{companyId:legacy.id,domain:"new-jr.ky"}}),1);
    await req(`/admin/companies/${legacy.id}/email-domains`,{cookie:admin,form:{domain:"gmail.com"}});assert.equal(await prisma.companyEmailDomain.count({where:{domain:"gmail.com"}}),0);
  });

  test("expanded business directory import preserves ownership, rewards and trading-name aliases without duplicate accounts",async()=>{
    const directory=JSON.parse(readFileSync("data/cayman-business-directory-2026.json","utf8")) as {companies:{name:string;nameKey:string;domain:string|null;aliasNames:string[]}[]};
    const alias=await prisma.company.create({data:{name:"Label C Designs",nameKey:"labelcdesigns",ownerEmail:"owner@gmail.com",rewardCreditCents:150000}});
    const sql=readFileSync("prisma/migrations/20261128180000_cayman_business_directory/migration.sql","utf8");
    const apply=async()=>{for(const statement of sql.replace(/^--.*$/gm,"").split(";")){const text=statement.trim();if(text&&!/^(BEGIN|COMMIT)$/.test(text))await prisma.$executeRawUnsafe(text);}};
    await apply();const count=await prisma.company.count();await apply();assert.equal(await prisma.company.count(),count);assert.ok(count>300);
    const kept=await prisma.company.findUniqueOrThrow({where:{id:alias.id}});assert.equal(kept.rewardCreditCents,150000);assert.equal(kept.ownerEmail,"owner@gmail.com");assert.equal(kept.domain,null);assert.equal(await prisma.company.count({where:{nameKey:"cynthiatranelstudio"}}),0);
    assert.equal(await prisma.user.count(),0);assert.equal(await prisma.accountEmail.count(),0);
    const domainsSQL=readFileSync("prisma/migrations/20261128190000_verified_company_email_domains/migration.sql","utf8");for(const match of domainsSQL.matchAll(/INSERT INTO "CompanyEmailDomain"[^;]+;/g))await prisma.$executeRawUnsafe(match[0]);
    const audit=await(await import("./company-directory.js")).auditCompanyDirectory();assert.equal(audit.mapped,directory.companies.length);assert.deepEqual(audit.missing,[]);assert.deepEqual(audit.duplicateMatches,[]);assert.deepEqual(audit.missingDomains,[]);
    const duplicate=await req("/account/signup",{form:{name:"Other Owner",email:"other@gmail.com",phone:"345 555 0148",company:"Cynthia Tranel Studio",password:"longenough1"}});assert.equal(duplicate.status,400);assert.equal(await prisma.company.count(),count);
    for(const entry of directory.companies.filter(c=>c.domain&&c.name!=="Cynthia Tranel Studio")){assert.ok(await prisma.company.findUnique({where:{domain:entry.domain!}}),entry.name);}
    const listing=await prisma.company.findFirstOrThrow({where:{name:"Growing Beauty Nursery"}});assert.equal(listing.domain,null);assert.equal(listing.ownerEmail,null);
  });

  test("a company without a work domain is restricted to one verified email login", async () => {
    const sent = captureEmails();
    const response = await req("/account/signup", { form: { name: "Company Owner", email: "owner@gmail.com", phone: "345 555 0100", company: "Island Repairs", password: "longenough1" } });
    assert.equal(response.status, 302);
    assert.equal(await prisma.company.count(), 0, "unverified emails cannot reserve companies");
    await req(confirmPath(sent.find(m => m.to.includes("owner@gmail.com"))!.text));
    const company = await prisma.company.findUniqueOrThrow({ where: { nameKey: "islandrepairs" } });
    assert.equal(company.domain, null);assert.equal(company.ownerEmail, "owner@gmail.com");
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: "owner@gmail.com" } });assert.equal(owner.companyAccountId, company.id);
    const joined = await req("/account/signup", { form: { name: "Other Staff", email: "other@gmail.com", phone: "345 555 0101", company: "Island Repairs", password: "longenough1" } });
    assert.equal(joined.status, 400);assert.match(await joined.text(), /limited to its registered email login/);
    const recommendation = await (await req("/account/company-suggestion?email=new%40gmail.com")).json();assert.equal(recommendation.mode, "single-email");assert.equal(recommendation.company, null);
    const booked = await req("/api/bookings", { json: booking, cookie: sessionCookie(response) });assert.equal(booked.status, 201);
    const saved = await prisma.booking.findFirstOrThrow();assert.equal(saved.companyAccountId, company.id);
    await prisma.booking.update({ where: { id: saved.id }, data: { status: "PAID", amountPaidCents: 600000 } });
    const rewards = await (await req("/api/rewards", { cookie: sessionCookie(response) })).json();assert.equal(rewards.rewards.points, 6000);
    const adminCookie = await makeAdmin();const page = await (await req("/admin/companies", { cookie: adminCookie })).text();assert.match(page,/owner@gmail.com/);assert.match(page,/one email login only/);
  });

  test("signup alerts the admin and verification sends one loyalty welcome email", async () => {
    const sent = captureEmails();
    const signup = await req("/account/signup", { form: { name: "Alex Customer", email: "alex@gmail.com", phone: "345 555 0100", company: "Alex Repairs", password: "secret-pass123" } });
    assert.equal(signup.status, 302);
    assert.equal(sent.filter(m=>m.subject.startsWith("New customer signup")).length,0);
    assert.equal(sent.filter(m => m.subject.startsWith("Welcome")).length, 0);
    const verify = confirmPath(sent.find(m => m.to.includes("alex@gmail.com"))!.text);
    await req(verify);
    const admin = sent.find(m => m.subject.startsWith("New customer signup"))!;
    assert.ok(admin);assert.equal(admin.to[0],"caymancrane@gmail.com");
    for (const detail of ["Alex Customer", "alex@gmail.com", "345 555 0100", "Alex Repairs", "confirmed"]) assert.ok(admin.text.includes(detail));
    assert.doesNotMatch(admin.text,/secret-pass123|token=/);
    const welcome = sent.filter(m => m.subject.startsWith("Welcome"));assert.equal(welcome.length,1);
    assert.equal(welcome[0].to[0],"alex@gmail.com");assert.match(welcome[0].text,/1 loyalty point/);
    for (const tier of ["Silver", "Gold", "Platinum", "CI$5,000", "CI$15,000", "CI$25,000"]) assert.ok(welcome[0].html!.includes(tier));
    assert.match(welcome[0].text,/limited to your verified email login/);
    assert.equal((await req(verify)).status,400);await deliverAccountEmails();assert.equal(sent.filter(m => m.subject.startsWith("Welcome")).length,1);
  });

  test("failed welcome delivery remains queued and retries without duplicate successful sends", async () => {
    const sent = captureEmails();
    await req("/account/signup", { form: { name: "Retry Customer", email: "retry@example.com", phone: "345 555 0100", password: "longenough1" } });
    const verify = confirmPath(sent.find(m => m.to.includes("retry@example.com"))!.text);
    globalThis.fetch = (async()=>new Response("unavailable",{status:503})) as typeof fetch;
    await req(verify);
    const job = await prisma.accountEmail.findFirstOrThrow({ where: { kind: "WELCOME" } });assert.equal(job.sentAt,null);assert.equal(job.attempts,1);
    const delivered = captureEmails();await prisma.accountEmail.update({ where: { id: job.id }, data: { nextAttemptAt: new Date(0) } });
    await deliverAccountEmails();assert.equal(delivered.length,1);assert.ok((await prisma.accountEmail.findUniqueOrThrow({ where:{id:job.id} })).sentAt);
    await deliverAccountEmails();assert.equal(delivered.length,1);
  });

  test("admins edit company names/domains and preserve history while rechecking linked accounts", async () => {
    const adminCookie = await makeAdmin();
    const company = await prisma.company.create({ data: { name: "Old Builders", nameKey: "oldbuilders", domain: "oldbuilders.ky" } });
    const staff = await prisma.user.create({ data: { name: "Employee", email: "staff@oldbuilders.ky", company: company.name, companyAccountId: company.id, emailVerifiedAt: new Date(), passwordHash: await hashPassword("longenough1") } });
    const rename = await req(`/admin/companies/${company.id}/update`, { cookie: adminCookie, form: { name: "New Builders", address: "@oldbuilders.ky" } });
    assert.equal(rename.headers.get("location"), "/admin/companies?updated=1&detached=0");
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).company, "New Builders");
    const change = await req(`/admin/companies/${company.id}/update`, { cookie: adminCookie, form: { name: "New Builders", address: "@newbuilders.ky" } });
    assert.equal(change.headers.get("location"), "/admin/companies?updated=1&detached=1");
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: staff.id } });assert.equal(updated.companyAccountId,null);assert.equal(updated.company,null);
    const suggestion = await (await req("/account/company-suggestion?email=newstaff%40newbuilders.ky")).json();assert.equal(suggestion.company,"New Builders");
    const invalid = await req(`/admin/companies/${company.id}/update`, { cookie: adminCookie, form: { name: "New Builders", address: "@gmail.com" } });assert.equal(invalid.headers.get("location"), "/admin/companies?error=invalid");
    assert.equal((await req(`/admin/companies/${company.id}/update`, { cookie: await signup(), form: { name: "Hijack", address: "@evil.ky" } })).headers.get("location"), "/account/profile?notice=not-admin");
  });

  test("single-email company edits retain one-email restriction and archived companies stay hidden", async () => {
    const adminCookie = await makeAdmin();
    const company = await prisma.company.create({ data: { name: "Small Business", nameKey: "smallbusiness", ownerEmail: "owner@gmail.com" } });
    const update = await req(`/admin/companies/${company.id}/update`, { cookie: adminCookie, form: { name: "Renamed Business", address: "newowner@gmail.com" } });assert.equal(update.status,302);
    const saved = await prisma.company.findUniqueOrThrow({ where: { id: company.id } });assert.equal(saved.ownerEmail,"newowner@gmail.com");assert.equal(saved.domain,null);
    await prisma.company.create({ data: { name: "A", nameKey: "archived-a", ownerEmail: "archived@invalid.invalid", archivedAt: new Date() } });
    const page = await (await req("/admin/companies", { cookie: adminCookie })).text();assert.doesNotMatch(page, /<h3>A<\/h3>/);assert.match(page,/Save company changes/);
    const duplicate = await req(`/admin/companies/${company.id}/update`, { cookie: adminCookie, form: { name: "Renamed Business", address: "bad email" } });assert.equal(duplicate.headers.get("location"), "/admin/companies?error=invalid");
  });

  test("property and hospitality directory preserves accounts and recommends only verified company domains", async () => {
    const directory = JSON.parse(readFileSync("data/cayman-property-hospitality-companies.json", "utf8")) as {companies: {name:string;domain:string;publishedEmail:string;categories:string[];source:string}[]};
    const sql = readFileSync("prisma/migrations/20261113120000_property_hospitality_directory/migration.sql", "utf8");
    const existing = await prisma.company.create({data:{name:"Existing Strata Manager",nameKey:"existingstratamanager",domain:"dpms.ky",rewardCreditCents:12345}});
    await prisma.$executeRawUnsafe(sql);
    assert.equal(await prisma.company.count(), directory.companies.length);
    await prisma.$executeRawUnsafe(sql);
    assert.equal(await prisma.company.count(), directory.companies.length);
    const preserved=await prisma.company.findUniqueOrThrow({where:{id:existing.id}});
    assert.equal(preserved.name,existing.name);assert.equal(preserved.rewardCreditCents,12345);
    for(const entry of directory.companies){
      assert.equal(companyEmailDomain(entry.publishedEmail),entry.domain);
      assert.ok(entry.source.startsWith("https://"));
      const suggestion=await (await req(`/account/company-suggestion?email=staff%40${entry.domain}`)).json();
      assert.equal(suggestion.company,entry.domain===existing.domain?existing.name:entry.name);
      const spoof=await (await req(`/account/company-suggestion?email=staff%40${entry.domain}.example.com`)).json();
      assert.equal(spoof.company,null);
    }
    for(const domain of ["gmail.com","candw.ky","pyramidglobal.com","ritzcarlton.com","hotelindigo.com"]){
      const suggestion=await (await req(`/account/company-suggestion?email=staff%40${domain}`)).json();
      assert.equal(suggestion.company,null);
    }
    assert.equal(await prisma.user.count(),0);
    assert.equal(await prisma.accountEmail.count(),0);
  });

  test("researched Cayman directory imports idempotently and preserves existing companies", async () => {
    const existing = await prisma.company.create({ data: { name: "Existing Climate Account", nameKey: "existingclimateaccount", domain: "ccc.ky", rewardCreditCents: 12345 } });
    const directory = JSON.parse(readFileSync("data/cayman-company-directory.json", "utf8"));
    const sql = readFileSync("prisma/migrations/20261111133000_cayman_company_directory/migration.sql", "utf8");
    await prisma.$executeRawUnsafe(sql);
    const count = await prisma.company.count();
    await prisma.$executeRawUnsafe(sql);
    assert.equal(await prisma.company.count(), count);
    assert.equal(count, directory.companies.length);
    const preserved = await prisma.company.findUniqueOrThrow({ where: { id: existing.id } });
    assert.equal(preserved.name, "Existing Climate Account");assert.equal(preserved.rewardCreditCents,12345);
    for (const entry of directory.companies) {
      const suggestion = await (await req(`/account/company-suggestion?email=staff%40${entry.domain}`)).json();
      assert.equal(suggestion.company, entry.domain === "ccc.ky" ? existing.name : entry.name);
    }
    const unrelated = await (await req("/account/company-suggestion?email=staff%40gmail.com")).json();
    assert.equal(unrelated.company, null);
  });


  const governmentDirectory = JSON.parse(readFileSync("data/government-companies.json", "utf8")) as { subCompanies: { name: string; domain: string | null; group: string }[] };
  const governmentCount = governmentDirectory.subCompanies.length;
  const expansionSQL = readFileSync("prisma/migrations/20261112100000_verified_company_directory_expansion/migration.sql", "utf8");
  async function seedGovernment() {
    const sql=readFileSync("prisma/migrations/20261112040000_government_subcompanies/migration.sql","utf8");
    await prisma.$executeRawUnsafe(sql.match(/INSERT INTO "Company"[^;]+;/)![0]);
    for(const statement of sql.matchAll(/INSERT INTO "SubCompany"[^;]+;/g))await prisma.$executeRawUnsafe(statement[0]);
    for (const statement of expansionSQL.matchAll(/(?:INSERT INTO "SubCompany"|UPDATE "SubCompany")[^;]+;/g)) await prisma.$executeRawUnsafe(statement[0]);
    return prisma.company.findUniqueOrThrow({where:{domain:"gov.ky"},include:{subCompanies:true}});
  }
  test("government directory includes all researched grouped sub-companies and suggests only matching email domains", async () => {
    const root=await seedGovernment();await seedGovernment();assert.equal(root.subCompanies.length,governmentCount);assert.equal(await prisma.subCompany.count(),governmentCount);assert.equal(root.poolSubcompanyRewards,false);
    const groups=new Set(root.subCompanies.map(s=>s.group));assert.equal(groups.size,3);
    const gov=await(await req("/account/company-suggestion?email=staff%40gov.ky")).json();assert.equal(gov.company,"Cayman Islands Government");assert.equal(gov.subCompanies.length,governmentCount);assert.equal(gov.requiresSubCompany,true);
    const nra=await(await req("/account/company-suggestion?email=staff%40nra.ky")).json();assert.equal(nra.company,root.name);assert.equal(nra.subCompanies.length,1);assert.match(nra.subCompanies[0].name,/National Roads Authority/);
    const personal=await(await req("/account/company-suggestion?email=staff%40gmail.com")).json();assert.equal(personal.company,null);
    const pwd=root.subCompanies.find(s=>s.name==="Public Works Department (PWD)")!;
    const create=(email:string,subCompanyId?:number)=>req("/account/signup",{form:{name:"Gov Staff",email,phone:"345 555 0111",password:"longenough1",company:root.name,...(subCompanyId?{subCompanyId:String(subCompanyId)}:{})}});
    assert.equal((await create("staff@gov.ky")).status,400);
    assert.equal((await req("/account/signup",{form:{name:"Gov Staff",email:"duplicate@gov.ky",phone:"345 555 0111",password:"longenough1",company:"Another Government Company"}})).status,400);
    assert.equal((await create("staff@gmail.com",pwd.id)).status,400);
    assert.equal((await create("staff@nra.ky",pwd.id)).status,400);
    assert.equal((await create("staff@gov.ky",999999)).status,400);
    const signup=await create("staff@gov.ky",pwd.id);assert.equal(signup.status,302);
    const user=await prisma.user.findUniqueOrThrow({where:{email:"staff@gov.ky"}});assert.equal(user.companyAccountId,null);assert.equal(user.subCompanyId,pwd.id);
    await syncCompanyMembership(user.id);assert.equal((await prisma.user.findUniqueOrThrow({where:{id:user.id}})).companyAccountId,null);
    await prisma.user.update({where:{id:user.id},data:{emailVerifiedAt:new Date()}});await syncCompanyMembership(user.id);assert.equal((await prisma.user.findUniqueOrThrow({where:{id:user.id}})).companyAccountId,root.id);
  });
  test("verified government domains recommend only their own units and reject unrelated membership", async () => {
    const root = await seedGovernment();
    for (const domain of new Set(governmentDirectory.subCompanies.map(s => s.domain).filter(Boolean))) {
      const suggestion = await (await req(`/account/company-suggestion?email=staff%40${domain}`)).json();
      assert.equal(suggestion.company, root.name, String(domain));
      assert.deepEqual(suggestion.subCompanies.map((s: {name: string}) => s.name).sort(), governmentDirectory.subCompanies.filter(s => s.domain === domain).map(s => s.name).sort());
    }
    const rcips = root.subCompanies.find(s => s.domain === "rcips.ky")!;
    const pwd = root.subCompanies.find(s => s.name === "Public Works Department (PWD)")!;
    const signup = (email: string, id: number) => req("/account/signup", {form: {name:"Police Staff",email,phone:"345 555 0111",password:"longenough1",company:root.name,subCompanyId:String(id)}});
    assert.equal((await signup("staff@rcips.ky", pwd.id)).status,400);
    assert.equal((await signup("staff@rcips.ky.evil.com", rcips.id)).status,400);
    assert.equal((await signup("staff@gmail.com", rcips.id)).status,400);
    assert.equal((await signup("staff@rcips.ky", rcips.id)).status,302);
    const user = await prisma.user.update({where:{email:"staff@rcips.ky"},data:{emailVerifiedAt:new Date()}});
    await syncCompanyMembership(user.id);
    assert.equal((await prisma.user.findUniqueOrThrow({where:{id:user.id}})).companyAccountId,root.id);
    const foreign = await (await req("/account/company-suggestion?email=unrelated%40fcdo.gov.uk")).json();
    assert.equal(foreign.company,null);
  });
  test("Cayman business expansion preserves existing company ownership and matches each verified domain", async () => {
    const directory = JSON.parse(readFileSync("data/cayman-pool-logistics-transport-companies.json", "utf8")) as {companies: {name:string;domain:string;publishedEmail:string}[]};
    const sql = expansionSQL.match(/INSERT INTO "Company"[^;]+;/)![0];
    const first = directory.companies[0];
    const existing = await prisma.company.create({data:{name:"Existing Pool Account",nameKey:"existingpoolaccount",domain:first.domain,rewardCreditCents:9876}});
    await prisma.$executeRawUnsafe(sql);await prisma.$executeRawUnsafe(sql);
    assert.equal(await prisma.company.count(),directory.companies.length);
    const preserved = await prisma.company.findUniqueOrThrow({where:{id:existing.id}});
    assert.equal(preserved.name,existing.name);assert.equal(preserved.rewardCreditCents,9876);
    for (const entry of directory.companies) {
      assert.equal(companyEmailDomain(entry.publishedEmail),entry.domain);
      const suggestion = await (await req(`/account/company-suggestion?email=staff%40${entry.domain}`)).json();
      assert.equal(suggestion.company,entry.domain===first.domain?existing.name:entry.name);
    }
    assert.equal((await (await req("/account/company-suggestion?email=staff%40candw.ky")).json()).company,null);
  });
  test("government loyalty and credits stay with each sub-company and bookings keep their original department", async () => {
    const root=await seedGovernment();const pwd=root.subCompanies.find(s=>s.name==="Public Works Department (PWD)")!,planning=root.subCompanies.find(s=>s.name==="Department of Planning")!;
    let staffPhone=111;
    const staff=async(email:string,id:number)=>{const response=await req("/account/signup",{form:{name:"Gov Staff",email,phone:`345 555 ${String(staffPhone++).padStart(4,"0")}`,password:"longenough1",company:root.name,subCompanyId:String(id)}});assert.equal(response.status,302);const user=await prisma.user.update({where:{email},data:{emailVerifiedAt:new Date()}});await syncCompanyMembership(user.id);return{user,cookie:sessionCookie(response)}};
    const one=await staff("one@gov.ky",pwd.id),two=await staff("two@gov.ky",pwd.id),other=await staff("other@gov.ky",planning.id);
    const historical=(userId:number,subCompanyId:number,amountPaidCents:number)=>prisma.booking.create({data:{customerName:"Gov Staff",customerEmail:"staff@gov.ky",requestText:"Old request",termsText:"Terms",signature:"Gov Staff",initials:"GS",agreedToTerms:true,paymentAck:true,userId,companyAccountId:root.id,subCompanyId,status:"PAID",amountPaidCents}});
    await queueWelcomeEmail(one.user.id,"http://localhost");const welcome=await prisma.accountEmail.findUniqueOrThrow({where:{key:`welcome-${one.user.id}`}});assert.equal((welcome.payload as {companyMode:string}).companyMode,"sub-company");assert.match((welcome.payload as {company:string}).company,/Public Works Department/);
    const old=await historical(one.user.id,pwd.id,600000);await historical(other.user.id,planning.id,200000);
    const points=async(cookie:string)=>(await(await req("/api/rewards",{cookie})).json()).rewards.points;
    assert.equal(await points(one.cookie),6000);assert.equal(await points(two.cookie),6000);assert.equal(await points(other.cookie),2000);
    const admin=await makeAdmin();await req(`/admin/customers/${one.user.id}/credit`,{cookie:admin,form:{credit:"100"}});
    assert.equal((await prisma.subCompany.findUniqueOrThrow({where:{id:pwd.id}})).rewardCreditCents,10000);assert.equal(await points(two.cookie),6100);assert.equal(await points(other.cookie),2000);
    await req("/api/bookings",{cookie:one.cookie,json:{...booking,details:{company:"Wrong client label",items:[{id:"rt40",term:"daily",qty:1}]}}});
    const latest=await prisma.booking.findFirstOrThrow({where:{userId:one.user.id,status:"PENDING"}});assert.equal(latest.subCompanyId,pwd.id);assert.equal(latest.companyAccountId,root.id);assert.match(latest.company!,/Public Works Department/);
    await req("/account/profile",{cookie:one.cookie,form:{name:"Gov Staff",email:"one@gov.ky",phone:"345 555 0111",company:root.name,subCompanyId:String(planning.id)}});
    assert.equal(await points(one.cookie),2000);assert.equal(await points(two.cookie),6100);assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:old.id}})).subCompanyId,pwd.id);
    const parentPage=await(await req("/admin/companies",{cookie:admin})).text();assert.ok(parentPage.includes(`${governmentCount} sub-companies`));assert.match(parentPage,/Separate loyalty points/);
    const renamed=await req(`/admin/companies/${root.id}/sub-companies/${pwd.id}/update`,{cookie:admin,form:{name:"Public Works Department - Updated",domain:""}});assert.equal(renamed.status,302);assert.equal((await prisma.subCompany.findUniqueOrThrow({where:{id:pwd.id}})).name,"Public Works Department - Updated");
    assert.equal((await req(`/admin/companies/${root.id}/sub-companies/${pwd.id}/update`,{cookie:two.cookie,form:{name:"Hijack",domain:"gmail.com"}})).status,302);
  });

  test("company A removal preserves history and releases its domain", async () => {
    const company = await prisma.company.create({ data: { name: "A", nameKey: "a", domain: "a.ky", rewardCreditCents: 25000 } });
    const user = await prisma.user.create({ data: { name: "Account Owner", email: "owner@a.ky", company: "A", companyAccountId: company.id, emailVerifiedAt: new Date(), passwordHash: await hashPassword("longenough1") } });
    const historic = await prisma.booking.create({ data: { customerName: user.name, customerEmail: user.email, requestText: "Old booking", termsText: "Terms", signature: user.name, initials: "AO", agreedToTerms: true, paymentAck: true, userId: user.id, companyAccountId: company.id } });
    const sql = readFileSync("prisma/migrations/20261111103000_company_edit_and_remove_a/migration.sql", "utf8");
    for (const statement of sql.slice(sql.indexOf('UPDATE "User"')).split(';').map(s => s.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(statement);
    const archived = await prisma.company.findUniqueOrThrow({ where: { id: company.id } });assert.ok(archived.archivedAt);assert.equal(archived.rewardCreditCents,25000);
    assert.equal((archived.archivedDetails as { domain: string }).domain,"a.ky");assert.equal(await prisma.company.findUnique({ where: { domain:"a.ky" } }),null);
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: historic.id } })).companyAccountId,company.id);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).companyAccountId,null);
  });

  test('Manual payment export waits for invoice, holds USD, validates bank and recovers acknowledgement without duplicate cash',async()=>{
    await prisma.quickBooksConnection.create({data:{id:1,username:'payments',passwordHash:'unused',companyName:'Cayman Crane Company',serviceItem:'Website',taxCode:'NON',enabledAt:new Date(0),paymentsEnabledAt:new Date(0),depositAccount:'Test KYD Bank'}});
    const base={customerName:'Ric',customerEmail:'ric@test.ky',company:'Paragon Builders',requestText:'',termsText:'',signature:'Ric',initials:'R',agreedToTerms:true,paymentAck:true,status:'PAID' as const,amountPaidCents:9500,paidAt:new Date(),paymentCurrency:'KYD'};
    const b=await prisma.booking.create({data:base});
    const usd=await prisma.booking.create({data:{...base,paymentCurrency:'USD'}});
    const legacy=await prisma.booking.create({data:{...base,paymentCurrency:null}});
    await collectPayments();
    const get=()=>prisma.quickBooksExport.findUniqueOrThrow({where:{key:'PAYMENT-'+b.id}});
    assert.equal((await get()).status,'WAITING');
    assert.match((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'PAYMENT-'+usd.id}})).error!,/USD receipt held/);
    assert.match((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'PAYMENT-'+legacy.id}})).error!,/Confirm the actual/);
    const snapshot={...makePaymentSnapshot(b,'Test KYD Bank',null),number:6907};
    await prisma.finalInvoice.create({data:{number:6907,bookingId:b.id,bookingVersion:b.updatedAt,snapshot,pdf:new Uint8Array(),totalCents:9500,amountPaidCents:9500,emailRecipient:b.customerEmail}});
    await prisma.quickBooksExport.create({data:{key:'INVOICE-6907',kind:'INVOICE',number:6907,snapshot,hash:qbDigest(JSON.stringify((await prisma.finalInvoice.findUniqueOrThrow({where:{number:6907}})).snapshot)),status:'SYNCED',txnId:'INV1'}});
    await collectPayments();const job=await get();assert.equal(job.status,'QUEUED');
    let ticket=await prisma.quickBooksTicket.create({data:{hash:'payment-test',phase:'customer',jobId:job.id,expiresAt:new Date(Date.now()+60000)}});
    const raw=(inner:string)=>'<QBXML><QBXMLMsgsRs><Response statusCode="0">'+inner+'</Response></QBXMLMsgsRs></QBXML>';
    const invoice=(balance='95.00')=>raw('<InvoiceRet><TxnID>INV1</TxnID><RefNumber>6907</RefNumber><Memo>CCC website INVOICE-6907 · test</Memo><TotalAmount>95.00</TotalAmount><BalanceRemaining>'+balance+'</BalanceRemaining><CustomerRef><ListID>C1</ListID><FullName>Paragon Builders</FullName></CustomerRef></InvoiceRet>');
    const step=async(response:string)=>{await paymentResponse(job,ticket,response);ticket=await prisma.quickBooksTicket.findUniqueOrThrow({where:{hash:ticket.hash}});};
    assert.match(await paymentRequest(job,ticket),/InvoiceQueryRq/);await step(invoice());
    assert.match(await paymentRequest(job,ticket),/ReceivePaymentQueryRq/);await step(raw(''));
    await assert.rejects(()=>step(invoice('90.00')),/already has a payment or credit/);assert.equal((await get()).status,'REVIEW');
    await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'QUEUED',error:null}});await step(invoice());
    assert.match(await paymentRequest(job,ticket),/AccountQueryRq/);
    await assert.rejects(()=>step(raw('<AccountRet><FullName>Test KYD Bank</FullName><AccountType>Bank</AccountType><IsActive>true</IsActive><CurrencyRef><FullName>USD</FullName></CurrencyRef></AccountRet>')),/active KYD bank/);
    await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'QUEUED',error:null}});
    await step(raw('<AccountRet><FullName>Test KYD Bank</FullName><AccountType>Bank</AccountType><IsActive>true</IsActive><CurrencyRef><FullName>KYD</FullName></CurrencyRef></AccountRet>'));
    const xml=await paymentRequest(job,ticket);assert.match(xml,/<TotalAmount>95.00/);assert.match(xml,/<TxnID>INV1/);
    // Simulate a lost Add response, then a new session finding the same saved payment.
    ticket=await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase:'payment-lookup'}});
    await step(raw('<ReceivePaymentRet><TxnID>PAY1</TxnID><CustomerRef><ListID>C1</ListID></CustomerRef><RefNumber>P'+b.id+'</RefNumber><Memo>CCC website PAYMENT-'+b.id+' · test</Memo><TotalAmount>95.00</TotalAmount><DepositToAccountRef><FullName>Test KYD Bank</FullName></DepositToAccountRef><UnusedPayment>0.00</UnusedPayment><AppliedToTxnRet><TxnID>INV1</TxnID><Amount>95.00</Amount></AppliedToTxnRet></ReceivePaymentRet>'));
    assert.equal((await get()).status,'SYNCED');await collectPayments();assert.equal(await prisma.quickBooksExport.count({where:{key:job.key}}),1);
    await prisma.booking.update({where:{id:b.id},data:{amountPaidCents:10000}});await collectPayments();assert.equal((await get()).status,'REVIEW');
    assert.throws(()=>paymentAddXml({...job,snapshot:makePaymentSnapshot(usd,'Test KYD Bank',{number:6907,totalCents:9500})} as any,'C1','INV1'),/Only confirmed KYD/);
  });
  test('Requested QuickBooks connection test is read-only even when transfers and queued documents exist',async()=>{
    const password='test-connector-password';await prisma.quickBooksConnection.create({data:{id:1,username:'verify-test',passwordHash:await hashPassword(password),companyName:'Cayman Crane Company',serviceItem:'Website',taxCode:'NON',enabledAt:new Date(0)}});
    await prisma.quickBooksExport.create({data:{key:'INVOICE-6920',kind:'INVOICE',number:6920,snapshot:{totalCents:10000},hash:'test'}});
    assert.equal((await req('/admin/quickbooks/test',{form:{}})).status,302);
    assert.equal((await prisma.quickBooksConnection.findUniqueOrThrow({where:{id:1}})).testRequestedAt,null);
    const admin=await makeAdmin();await req('/admin/quickbooks/test',{cookie:admin,form:{}});
    const call=async(method:string,args:Record<string,string>)=>{const r=await app.request('/api/quickbooks',{method:'POST',body:`<Envelope><Body><${method}>${Object.entries(args).map(([k,v])=>`<${k}>${qbXml(v)}</${k}>`).join('')}</${method}></Body></Envelope>`});return qbParse(await r.text());};
    const token=(await call('authenticate',{strUserName:'verify-test',strPassword:password}))('string').first().text();assert.ok(token);assert.equal((await prisma.quickBooksTicket.findUniqueOrThrow({where:{hash:qbDigest(token)}})).testOnly,true);
    for(const [expected,ret] of [['CompanyQueryRq','<CompanyRet><CompanyName>Cayman Crane Company</CompanyName></CompanyRet>'],['PreferencesQueryRq','<PreferencesRet/>'],['ItemServiceQueryRq','<ItemServiceRet><IsActive>true</IsActive></ItemServiceRet>'],['SalesTaxCodeQueryRq','<SalesTaxCodeRet><IsTaxable>false</IsTaxable></SalesTaxCodeRet>']]){
      assert.match((await call('sendRequestXML',{ticket:token}))('sendRequestXMLResult').text(),new RegExp(expected));
      const result=(await call('receiveResponseXML',{ticket:token,response:`<QBXML><QBXMLMsgsRs><Response statusCode="0">${ret}</Response></QBXMLMsgsRs></QBXML>`}))('receiveResponseXMLResult').text();assert.equal(result,expected==='SalesTaxCodeQueryRq'?'100':'1');
    }
    assert.equal((await call('sendRequestXML',{ticket:token}))('sendRequestXMLResult').text(),'');
    const config=await prisma.quickBooksConnection.findUniqueOrThrow({where:{id:1}});assert.ok(config.lastVerifiedAt);assert.equal(config.testRequestedAt,null);assert.ok(config.enabledAt);
    assert.equal(await prisma.quickBooksExport.count(),1);assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'INVOICE-6920'}})).status,'QUEUED');assert.equal(await prisma.finalInvoice.count(),0);assert.equal(await prisma.estimate.count(),0);
  });
  test('Requested document sequence floors advance safely without resetting higher counters',async()=>{
    const sql=readFileSync('prisma/migrations/20261205001000_document_sequence_and_qb_test/migration.sql','utf8');const inserts=sql.match(/INSERT INTO[\s\S]*?;/g)!;assert.equal(inserts.length,2);
    await prisma.invoiceCounter.updateMany({data:{lastNumber:6906}});await prisma.estimateCounter.updateMany({data:{lastNumber:523}});
    for(const statement of inserts)await prisma.$executeRawUnsafe(statement);
    assert.equal((await prisma.invoiceCounter.findUniqueOrThrow({where:{id:1}})).lastNumber+1,6920);assert.equal((await prisma.estimateCounter.findUniqueOrThrow({where:{id:1}})).lastNumber+1,525);
    await prisma.invoiceCounter.update({where:{id:1},data:{lastNumber:7000}});await prisma.estimateCounter.update({where:{id:1},data:{lastNumber:600}});
    for(const statement of inserts)await prisma.$executeRawUnsafe(statement);
    assert.equal((await prisma.invoiceCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,7000);assert.equal((await prisma.estimateCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,600);
  });
  test('Paragon estimate #557 is corrected to #525 with a matching PDF and consecutive #526/#527, without email or payment changes',async()=>{
    await prisma.estimateNumberRepair.create({data:{key:ESTIMATE_REPAIR_KEY}});
    const fields={customerName:'Ric Hurlstone',company:'Paragon Builders',customerEmail:'ric@test.ky',requestText:'',termsText:'',signature:'Ric',initials:'RH',agreedToTerms:true,paymentAck:true,status:'APPROVED' as const};
    const b=await prisma.booking.create({data:fields});
    const snapshot:EstimateSnapshot={number:557,bookingRef:'CCC-00001',date:'03 Dec 2026',customerName:b.customerName,company:b.company,billingAddress:null,email:b.customerEmail,phone:null,location:'George Town',requestedStart:'04 Dec 2026',jobDetails:null,rows:[{item:'Crane',description:'Test',qty:'1',rate:'100.00',total:'100.00'}],discountCents:0,deliveryCents:0,pricedSubtotalCents:10000,totalCents:10000};
    await prisma.estimate.create({data:{number:557,bookingId:b.id,snapshot,pdf:new Uint8Array(await renderEstimatePdf(snapshot)),totalCents:10000,emailRecipient:b.customerEmail,emailSentAt:new Date()}});
    await prisma.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:557},update:{lastNumber:557}});
    await prisma.quickBooksExport.create({data:{key:'ESTIMATE-557',kind:'ESTIMATE',number:557,snapshot,hash:'unsynced'}});
    const result=await correctParagonEstimateNumber();assert.equal(result?.status,'APPLIED');
    const corrected=await prisma.estimate.findUniqueOrThrow({where:{number:525}});assert.equal((corrected.snapshot as unknown as EstimateSnapshot).number,525);assert.equal((await PDFDocument.load(corrected.pdf)).getTitle(),'Cayman Crane Estimate 525');assert.equal(corrected.emailSuppressed,true);assert.equal(corrected.totalCents,10000);
    assert.equal(await prisma.estimate.count({where:{number:557}}),0);assert.equal(await prisma.quickBooksExport.count({where:{key:'ESTIMATE-557'}}),0);assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'ESTIMATE-525'}})).status,'QUEUED');assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,'APPROVED');assert.equal(await prisma.bookingRevision.count({where:{bookingId:b.id}}),1);
    for(const expected of [526,527]){const next=await prisma.booking.create({data:fields});assert.equal((await prisma.$transaction(tx=>createBookingEstimate(tx,next))).number,expected);}
    await correctParagonEstimateNumber();assert.equal((await prisma.estimateCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,527);
  });
  test('Paragon numbering correction preserves occupied historical numbers and already-synced QuickBooks documents',async()=>{
    await prisma.estimateNumberRepair.create({data:{key:ESTIMATE_REPAIR_KEY}});
    const fields={customerName:'Ric Hurlstone',company:'Paragon Builders',customerEmail:'ric@test.ky',requestText:'',termsText:'',signature:'Ric',initials:'RH',agreedToTerms:true,paymentAck:true};
    const b=await prisma.booking.create({data:fields}),other=await prisma.booking.create({data:{...fields,customerName:'Other customer'}});
    const data={snapshot:{number:557},pdf:new Uint8Array(),emailRecipient:b.customerEmail};await prisma.estimate.create({data:{...data,number:557,bookingId:b.id}});await prisma.estimate.create({data:{...data,number:525,bookingId:other.id}});
    assert.equal((await correctParagonEstimateNumber())?.status,'BLOCKED');assert.equal((await prisma.estimate.findUniqueOrThrow({where:{number:525}})).bookingId,other.id);assert.ok(await prisma.estimate.findUnique({where:{number:557}}));
    await prisma.estimate.delete({where:{number:525}});await prisma.quickBooksExport.create({data:{key:'ESTIMATE-557',kind:'ESTIMATE',number:557,snapshot:{},hash:'saved',status:'SYNCED',txnId:'QB1'}});
    assert.equal((await correctParagonEstimateNumber())?.status,'BLOCKED');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'ESTIMATE-557'}})).txnId,'QB1');
  });
  test('Legacy cutover preserves bookings/payments, uses actual Desktop invoice numbers, and starts fresh estimate/invoice sequences',async()=>{
    const fields={customerName:'Ric Hurlstone',company:'Paragon Builders',customerEmail:'ric@test.ky',requestText:'',termsText:'',signature:'Ric',initials:'RH',agreedToTerms:true,paymentAck:true,status:'PAID' as const,amountPaidCents:10000,paidAt:new Date(),paymentCurrency:'KYD'};
    await prisma.booking.create({data:{...fields,id:11,customerName:'Stephen Hislop',company:'Rainbow Development'}});await prisma.booking.create({data:{...fields,id:13,company:'J & R Construction',amountPaidCents:221500}});const target=await prisma.booking.create({data:{...fields,id:48,status:'QUOTED',amountPaidCents:null,paidAt:null}});
    const snapshot=(number:number):EstimateSnapshot=>({number,bookingRef:'CCC-00011',date:'03 Dec 2026',customerName:'Stephen Hislop',company:'Rainbow Development',billingAddress:null,email:'stephen@test.ky',phone:null,location:'George Town',requestedStart:'04 Dec 2026',jobDetails:null,rows:[{item:'Crane',description:'Rental',qty:'1',rate:'100.00',total:'100.00'}],discountCents:0,deliveryCents:0,pricedSubtotalCents:10000,totalCents:10000});
    for(const [number,id] of [[525,11],[526,13],[557,48]])await prisma.estimate.create({data:{number,bookingId:id,snapshot:{...snapshot(number),...(id===48?{customerName:target.customerName,company:target.company,email:target.customerEmail}: {})},pdf:new Uint8Array(await renderEstimatePdf(snapshot(number))),totalCents:10000,emailRecipient:fields.customerEmail,emailSentAt:new Date()}});
    await prisma.estimateArchive.create({data:{number:527,bookingId:11,snapshot:snapshot(527),pdf:new Uint8Array(await renderEstimatePdf(snapshot(527))),totalCents:10000,emailRecipient:fields.customerEmail,originalCreatedAt:new Date()}});
    for(const [number,id,paid] of [[6910,11,10000],[6915,13,221500]])await prisma.finalInvoice.create({data:{number,bookingId:id,bookingVersion:(await prisma.booking.findUniqueOrThrow({where:{id}})).updatedAt,snapshot:snapshot(525),pdf:new Uint8Array(await renderEstimatePdf(snapshot(525),false,undefined,{number:String(number),amountPaidCents:paid})),totalCents:10000,amountPaidCents:paid,emailRecipient:fields.customerEmail}});
    await prisma.quickBooksConnection.create({data:{id:1,username:'legacy-test',passwordHash:'unused',companyName:'Company',serviceItem:'Rental',taxCode:'NON',enabledAt:new Date(0),paymentsEnabledAt:new Date(0),depositAccount:'Test KYD Bank'}});
    for(const [kind,number] of [['ESTIMATE',525],['INVOICE',6910],['PAYMENT',13]] as const)await prisma.quickBooksExport.create({data:{key:kind+'-'+number,kind,number,snapshot:snapshot(number),hash:'old',...(number===6910?{status:'SYNCED',txnId:'EXISTING-QB'}:{})}});
    await prisma.estimateNumberRepair.create({data:{key:ESTIMATE_REPAIR_KEY}});
    const sql=readFileSync('prisma/migrations/20261205020000_legacy_document_cutover/migration.sql','utf8').replace(/--[^\n]*/g,'');
    await prisma.$transaction(async tx=>{for(const statement of sql.split(';').map(v=>v.trim()).filter(v=>/^(UPDATE|DELETE|INSERT)/.test(v)))await tx.$executeRawUnsafe(statement);});
    assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:11}})).quickBooksInvoiceNumber,6905);const jr=await prisma.booking.findUniqueOrThrow({where:{id:13}});assert.equal(jr.quickBooksInvoiceNumber,6889);assert.equal(jr.amountPaidCents,221500);assert.equal(jr.status,'PAID');assert.equal(jr.quickBooksExcluded,true);
    assert.equal((await prisma.estimate.findUniqueOrThrow({where:{number:-525}})).legacyNumber,525);assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'LEGACY-INVOICE-6910'}})).txnId,'EXISTING-QB');
    assert.equal((await correctParagonEstimateNumber())?.status,'APPLIED');assert.equal((await prisma.estimate.findUniqueOrThrow({where:{number:525}})).bookingId,48);
    assert.equal(await queueFinalInvoice(13,jr.updatedAt.toISOString()),'legacy-booking');const legacyEdit=await prisma.booking.create({data:{...fields,id:14,quickBooksExcluded:true}});const revised=await prisma.$transaction(tx=>createBookingEstimate(tx,legacyEdit,530));assert.ok(revised.number<0);assert.equal(revised.legacyNumber,530);assert.equal((await prisma.estimateCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,525);
    await backfillInvoiceWatermarks();for(const [number,expected] of [[-6910,6905],[-6915,6889]]){const invoice=await prisma.finalInvoice.findUniqueOrThrow({where:{number}});assert.equal(invoice.legacyNumber,expected);assert.equal((await PDFDocument.load(invoice.pdf)).getTitle(),'Cayman Crane Invoice #'+expected);}
    for(const number of [526,527]){const b=await prisma.booking.create({data:{...fields,id:100+number,status:'APPROVED',amountPaidCents:null,paidAt:null,area:'George Town',items:[{id:'rt40',name:'P&H Omega 40',term:'daily',qty:1,rate:100,amount:100}],estimateCents:10000}});assert.equal((await prisma.$transaction(tx=>createBookingEstimate(tx,b))).number,number);if(number===527){assert.equal(await queueFinalInvoice(b.id,b.updatedAt.toISOString()),'invoice-queued');assert.equal((await prisma.finalInvoice.findFirstOrThrow({where:{bookingId:b.id}})).number,6920);}}
    await qbCollect(new Date(0));await collectPayments(new Date(0));const jobs=await prisma.quickBooksExport.findMany({where:{status:{not:'LEGACY'}}});assert.deepEqual(jobs.filter(j=>j.kind==='ESTIMATE').map(j=>j.number).sort(),[525,526,527]);assert.deepEqual(jobs.filter(j=>j.kind==='INVOICE').map(j=>j.number),[6920]);assert.equal(jobs.filter(j=>j.kind==='PAYMENT').length,0);
    const admin=await makeAdmin();const page=await(await req('/admin/bookings/11',{cookie:admin})).text();assert.match(page,/Legacy booking/);assert.match(page,/6905/);assert.equal((await req('/admin/bookings/11/documents/estimate--527',{cookie:admin})).status,200);
  });
  test('A fresh live invoice counter starts at 6920 and increases consecutively',async()=>{
    await prisma.invoiceCounter.deleteMany();
    for(const expected of [6920,6921]){const b=await prisma.booking.create({data:{customerName:'New rental',customerEmail:'new@test.ky',requestText:'',termsText:'',signature:'N',initials:'N',agreedToTerms:true,paymentAck:true,status:'APPROVED',area:'George Town',items:[{id:'rt40',name:'P&H Omega 40',term:'daily',qty:1,rate:100,amount:100}],estimateCents:10000}});assert.equal(await queueFinalInvoice(b.id,b.updatedAt.toISOString()),'invoice-queued');assert.equal((await prisma.finalInvoice.findFirstOrThrow({where:{bookingId:b.id}})).number,expected);}
  });
  test('Admin chooses a verified company contact for estimates and invoices without moving ownership or rewards',async()=>{
    const company=await prisma.company.create({data:{name:'Contact Builders',nameKey:'contactbuilders',domain:'contactbuilders.ky'}});const users=[];for(const [name,email,verified]of [['Owner','owner@contactbuilders.ky',true],['Staff','staff@contactbuilders.ky',true],['Unverified','unverified@contactbuilders.ky',false]] as const){users.push(await prisma.user.create({data:{name,email,company:company.name,passwordHash:'unused',companyAccountId:company.id,emailVerifiedAt:verified?new Date():null}}));}
    const [owner,staff,unverified]=users,admin=await makeAdmin();const form={estimateOnly:'yes',emailAction:'silent',area:'George Town',siteAddress:'Company site',userId:String(owner.id),customerName:owner.name,customerEmail:owner.email,company:company.name,documentRecipientEmail:staff.email,items:JSON.stringify([{id:'rt40',term:'daily',qty:1,periods:1,rate:100}])};
    const result=await req('/admin/bookings/new',{cookie:admin,form});assert.equal(result.status,302,(await result.text()).match(/role="alert">([^<]+)/)?.[1]);const b=await prisma.booking.findFirstOrThrow({where:{customerEmail:owner.email}});assert.equal(b.userId,owner.id);assert.equal(b.companyAccountId,company.id);assert.equal(b.documentRecipientEmail,staff.email);assert.equal((await prisma.estimate.findUniqueOrThrow({where:{bookingId:b.id}})).emailRecipient,staff.email);assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).customerEmail,owner.email);
    assert.equal((await req('/admin/bookings/new',{cookie:admin,form:{...form,documentRecipientEmail:unverified.email}})).status,400);assert.equal((await req('/admin/bookings/new',{cookie:admin,form:{...form,documentRecipientEmail:'outside@other.ky'}})).status,400);
    const approved=await prisma.booking.update({where:{id:b.id},data:{status:'APPROVED'}});assert.equal(await queueFinalInvoice(b.id,approved.updatedAt.toISOString(),staff.email),'invoice-queued');const invoice=await prisma.finalInvoice.findFirstOrThrow({where:{bookingId:b.id}});assert.equal(invoice.emailRecipient,staff.email);assert.equal(await queueFinalInvoice(b.id,approved.updatedAt.toISOString(),owner.email),'invoice-queued');assert.equal(await prisma.finalInvoice.count({where:{bookingId:b.id}}),1);assert.equal((await prisma.finalInvoice.findUniqueOrThrow({where:{id:invoice.id}})).emailRecipient,owner.email);assert.equal(await queueFinalInvoice(b.id,approved.updatedAt.toISOString(),'outside@other.ky'),'bad-document-recipient');
    const page=await(await req(`/admin/bookings/${b.id}`,{cookie:admin})).text();assert.match(page,/Send document to/);assert.ok(page.includes(staff.email));assert.ok(!page.includes(unverified.email));const editor=await(await req('/admin/bookings/new?estimate=1',{cookie:admin})).text();assert.match(editor,/Registered company/);assert.match(editor,/Send estimate \/ invoice to/);
  });
  async function qbHarness(context:object={}){
    const token='workflow-'+randomUUID();await prisma.quickBooksTicket.create({data:{hash:qbDigest(token),phase:'pick',context,expiresAt:new Date(Date.now()+60000)}});
    const call=async(method:string,args:Record<string,string>)=>{const r=await app.request('/api/quickbooks',{method:'POST',body:`<Envelope><Body><${method}>${Object.entries({ticket:token,...args}).map(([k,v])=>`<${k}>${qbXml(v)}</${k}>`).join('')}</${method}></Body></Envelope>`});assert.equal(r.status,200);return qbParse(await r.text());};
    return{token,send:async()=>{const xml=(await call('sendRequestXML',{}))('sendRequestXMLResult').text();if(xml&&process.env.QBXML_TEST_CAPTURE)appendFileSync(process.env.QBXML_TEST_CAPTURE,JSON.stringify(xml)+'\n');return xml;},receive:async(ret:string,status='0',attributes='')=>(await call('receiveResponseXML',{response:`<QBXML><QBXMLMsgsRs><Response statusCode="${status}" ${attributes}>${ret}</Response></QBXMLMsgsRs></QBXML>`}))('receiveResponseXMLResult').text(),desktopError:async(message:string)=>(await call('receiveResponseXML',{hresult:'0x80040400',message,response:''}))('receiveResponseXMLResult').text(),close:()=>call('closeConnection',{})};
  }
  const workflowBooking={customerName:'Customer',customerEmail:'customer@test.ky',requestText:'',termsText:'',signature:'C',initials:'C',agreedToTerms:true,paymentAck:true,status:'APPROVED' as const,area:'George Town',items:[{id:'rt40',name:'P&H Omega 40',term:'daily',qty:1,rate:100,amount:100}],estimateCents:10000};
  async function workflowConfig(extra:object={}){return prisma.quickBooksConnection.create({data:{id:1,username:'workflow',passwordHash:'unused',companyName:'Cayman Crane Company',serviceItem:'Website Rentals',taxCode:'NON',enabledAt:new Date(0),...extra}});}
  test('Four verified staff share one company customer and deduplicated contact emails without staff sub-customers',async()=>{
    await workflowConfig({customerSyncAt:new Date(0)});const company=await prisma.company.create({data:{name:'Paragon Builders',nameKey:'paragonbuilders',domain:'paragon.ky'}});
    const jane=await prisma.user.create({data:{name:'Jane Doe',email:'jane@paragon.ky',companyAccountId:company.id,passwordHash:'unused'}});await markCustomerForQuickBooks(jane.id);await collectCustomers();assert.equal(await prisma.quickBooksExport.count(),0);await prisma.user.update({where:{id:jane.id},data:{emailVerifiedAt:new Date()}});await markCustomerForQuickBooks(jane.id);
    const emails:string[]=[],requests:string[]=[];const companyRet=()=>`<CustomerRet><ListID>COMPANY1</ListID><EditSequence>E1</EditSequence><FullName>Paragon Building Group</FullName><CompanyName>PB Group</CompanyName><Email>accounts@paragon.ky</Email><CurrencyRef><FullName>KYD</FullName></CurrencyRef>${emails.map(email=>`<ContactsRet><FirstName>Staff</FirstName><AdditionalContactRef><ContactName>Main Email</ContactName><ContactValue>${email}</ContactValue></AdditionalContactRef></ContactsRet>`).join('')}</CustomerRet>`;
    let session=await qbHarness();const users=[jane];for(const name of ['Joe','Leon','Conrad']){const u=await prisma.user.create({data:{name,email:name.toLowerCase()+'@paragon.ky',companyAccountId:company.id,passwordHash:'unused',emailVerifiedAt:new Date()}});await markCustomerForQuickBooks(u.id);users.push(u);}
    for(const [index,u]of users.entries()){
      requests.push(await session.send());await session.receive(companyRet());const mod=await session.send();requests.push(mod);assert.match(mod,/<CustomerModRq/);assert.equal(qbParse(mod)('CustomerMod > ListID').text(),'COMPANY1');assert.equal(qbParse(mod)('CustomerMod > Name,CustomerMod > ParentRef,CustomerMod > FirstName').length,0);assert.equal(qbParse(mod)('ContactsMod ContactValue').first().text(),u.email);assert.equal(qbParse(mod)('CustomerMod > Email').length,0);emails.push(u.email);
      if(index===1){await session.close();session=await qbHarness();const lookup=await session.send();requests.push(lookup);assert.equal(qbParse(lookup)('CustomerQueryRq ListID').text(),'COMPANY1');await session.receive(companyRet());}else if(index===0){await session.receive('<CustomerRet><ListID>COMPANY1</ListID><EditSequence>E2</EditSequence><FullName>Paragon Building Group</FullName><Email>accounts@paragon.ky</Email><CurrencyRef><FullName>KYD</FullName></CurrencyRef></CustomerRet>');assert.match(await session.send(),/<CustomerQueryRq/);await session.receive(companyRet());}else await session.receive(companyRet());
      const job=await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'CUSTOMER-'+u.id}});assert.equal(job.status,'SYNCED');assert.equal(job.txnId,'COMPANY1');assert.equal(job.parentListId,'COMPANY1');
    }
    assert.equal(new Set(emails).size,4);assert.ok(requests.every(x=>!x.includes('CustomerAddRq')));assert.equal(await prisma.quickBooksExport.count({where:{kind:'CUSTOMER',status:'SYNCED',txnId:'COMPANY1'}}),4);
    await prisma.user.update({where:{id:jane.id},data:{emailVerifiedAt:null}});await prisma.quickBooksExport.update({where:{key:'CUSTOMER-'+jane.id},data:{status:'QUEUED'}});assert.equal(await session.send(),'');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'CUSTOMER-'+jane.id}})).status,'WAITING_VERIFICATION');
  });
  test('Existing staff customer links retain their historical ListID while future syncing uses the company',async()=>{
    await workflowConfig({customerSyncAt:new Date(0)});const company=await prisma.company.create({data:{name:'Paragon Builders',nameKey:'paragonbuilders',domain:'paragon.ky'}});const user=await prisma.user.create({data:{name:'Old Staff',email:'old@paragon.ky',companyAccountId:company.id,passwordHash:'unused',emailVerifiedAt:new Date()}});await markCustomerForQuickBooks(user.id);const p=await customerProfile(user.id);const old={...p};delete old.companyOnly;
    await prisma.quickBooksExport.create({data:{key:'CUSTOMER-'+user.id,kind:'CUSTOMER',number:user.id,status:'SYNCED',hash:qbDigest(JSON.stringify(old)),snapshot:old as any,parentListId:'COMPANY1',txnId:'OLD-STAFF-LIST-ID'}});
    const session=await qbHarness();const query=await session.send();assert.equal(qbParse(query)('ListID').text(),'COMPANY1');await session.receive('<CustomerRet><ListID>COMPANY1</ListID><EditSequence>E1</EditSequence><FullName>Paragon Builders</FullName><Email>old@paragon.ky</Email></CustomerRet>');const job=await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'CUSTOMER-'+user.id}});assert.equal(job.txnId,'COMPANY1');assert.equal(job.legacyCustomerListId,'OLD-STAFF-LIST-ID');assert.equal(job.status,'SYNCED');
  });
  test('Ambiguous company-domain matches are held for review without creating another company',async()=>{
    await workflowConfig({customerSyncAt:new Date(0)});const company=await prisma.company.create({data:{name:'Paragon Builders',nameKey:'paragonbuilders',domain:'paragon.ky'}});const user=await prisma.user.create({data:{name:'Staff',email:'staff@paragon.ky',passwordHash:'unused',companyAccountId:company.id,emailVerifiedAt:new Date()}});await markCustomerForQuickBooks(user.id);const session=await qbHarness();await session.send();
    const ret=(id:string)=>`<CustomerRet><ListID>${id}</ListID><FullName>Different Name ${id}</FullName><Email>accounts@paragon.ky</Email></CustomerRet>`;assert.equal(await session.receive(ret('A')+ret('B')),'-1');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'CUSTOMER-'+user.id}})).status,'REVIEW');
  });
  test('New companies use only the company name and staff contacts, while individuals keep individual records',async()=>{
    await workflowConfig({customerSyncAt:new Date(0)});const company=await prisma.company.create({data:{name:'New Builders',nameKey:'newbuilders',domain:'newbuilders.ky'}});const user=await prisma.user.create({data:{name:'Alex Builder',email:'alex@newbuilders.ky',phone:'3455550199',billingAddress:'123 Cayman Road',passwordHash:'unused',emailVerifiedAt:new Date(),companyAccountId:company.id}});await markCustomerForQuickBooks(user.id);
    const session=await qbHarness();await session.send();await session.receive('','1');const add=await session.send();assert.match(add,/<CustomerAddRq/);assert.equal(qbParse(add)('CustomerAdd > Name').text(),'New Builders');assert.equal(qbParse(add)('CustomerAdd > FirstName,CustomerAdd > ParentRef').length,0);assert.equal(qbParse(add)('Contacts FirstName').text(),'Alex');assert.equal(qbParse(add)('Contacts ContactValue').first().text(),user.email);assert.equal(qbParse(add)('BillAddress Addr1').text(),'123 Cayman Road');await session.receive('<CustomerRet><ListID>NEWCO</ListID><Name>New Builders</Name><FullName>New Builders</FullName><Email>alex@newbuilders.ky</Email></CustomerRet>');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'CUSTOMER-'+user.id}})).txnId,'NEWCO');
    const individual=await prisma.user.create({data:{name:'Independent Customer',email:'independent@example.test',passwordHash:'unused',emailVerifiedAt:new Date()}});await markCustomerForQuickBooks(individual.id);await session.send();await session.receive('','1');const person=await session.send();assert.equal(qbParse(person)('ParentRef').length,0);assert.equal(qbParse(person)('Email').text(),individual.email);await session.receive(`<CustomerRet><ListID>INDIVIDUAL</ListID><Email>${individual.email}</Email></CustomerRet>`);assert.equal(await prisma.quickBooksExport.count({where:{kind:'CUSTOMER',status:'SYNCED'}}),2);
  });
  test('Desktop failure details survive closing and safe retry starts with lookup rather than duplicate creation',async()=>{
    await workflowConfig({loyaltySync:true});const session=await qbHarness({incomeAccountId:'INCOME1'});assert.match(await session.send(),/<ItemDiscountQueryRq/);
    assert.equal(await session.desktopError('QuickBooks found an error when parsing the provided XML text stream.'),'-1');
    const job=await prisma.quickBooksExport.findFirstOrThrow({where:{kind:'LOYALTY',status:'ERROR'}});assert.match(job.error||'',/0x80040400/);assert.match(job.error||'',/parsing the provided XML/);
    const closed=(await session.close())('closeConnectionResult').text();assert.match(closed,/closed with error/);assert.match(closed,/0x80040400/);
    const admin=await makeAdmin();await req('/admin/quickbooks/retry',{cookie:admin,form:{id:String(job.id)}});assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{id:job.id}})).status,'QUEUED');
    const retry=await qbHarness({incomeAccountId:'INCOME1'});assert.match(await retry.send(),/<ItemDiscountQueryRq/);assert.equal(await prisma.quickBooksExport.count({where:{key:job.key}}),1);
  });
  test('QuickBooks customer-name rejection preserves the actual Desktop status message',async()=>{
    await workflowConfig();const b=await prisma.booking.create({data:workflowBooking});await prisma.$transaction(tx=>createBookingEstimate(tx,b));const session=await qbHarness();await session.send();await session.receive('','500');assert.match(await session.send(),/<CustomerAddRq/);
    assert.equal(await session.receive('','3100','statusMessage="The name Paragon Builders is already in use."'),'-1');const job=await prisma.quickBooksExport.findFirstOrThrow({where:{kind:'ESTIMATE'}});assert.match(job.error||'',/3100/);assert.match(job.error||'',/Paragon Builders is already in use/);
  });
  test('A session with parked errors does not report that documents transferred successfully',async()=>{
    await workflowConfig();await prisma.quickBooksExport.create({data:{key:'ESTIMATE-525',kind:'ESTIMATE',number:525,status:'ERROR',error:'Needs retry',hash:'fixture',snapshot:{}}});const session=await qbHarness();assert.equal(await session.send(),'');const closed=(await session.close())('closeConnectionResult').text();assert.match(closed,/1 transfers need retry or review/);assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'ESTIMATE-525'}})).status,'ERROR');
  });
  test('Reward items use existing income accounts and recover from a lost acknowledgement without duplicates',async()=>{
    await workflowConfig({loyaltySync:true});let session=await qbHarness({incomeAccountId:'INCOME1'});
    for(const item of loyaltyItems){const query=await session.send();assert.equal(qbParse(query)('FullName').text(),item.name);await session.receive('','1');const add=await session.send();assert.match(add,/<ItemDiscountAddRq/);assert.equal(qbParse(add)('DiscountRatePercent').text(),String(item.percent));assert.equal(qbParse(add)('AccountRef ListID').text(),'INCOME1');assert.ok(!add.includes('AccountAdd'));
      if(item.percent===5){await session.close();session=await qbHarness({incomeAccountId:'INCOME1'});assert.match(await session.send(),/<ItemDiscountQueryRq/);}
      await session.receive(`<ItemDiscountRet><ListID>DISCOUNT${item.percent}</ListID><FullName>${item.name}</FullName><IsActive>true</IsActive><DiscountRatePercent>${item.percent}</DiscountRatePercent><AccountRef><ListID>INCOME1</ListID></AccountRef></ItemDiscountRet>`);
    }
    assert.equal(await prisma.quickBooksExport.count({where:{kind:'LOYALTY',status:'SYNCED'}}),3);assert.equal(await session.send(),'');
  });
  test('Offline booking saves without issuing a number; QuickBooks pagination, conflicts and readback confirm the final estimate',async()=>{
    await workflowConfig({managedNumbering:true});await prisma.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:524},update:{lastNumber:524}});
    const cookie=await signup();const response=await req('/api/bookings',{cookie,json:{...booking,details:{company:'Customer Company',items:[{id:'rt40',term:'daily',qty:1}],area:'George Town',siteAddress:'George Town'}}});const result=await response.json();assert.ok(result.saved||result.ok);assert.equal(result.estimateNumber,null);assert.equal(result.estimatePending,true);assert.equal(await prisma.booking.count(),1);
    const draft=await prisma.estimate.findFirstOrThrow();assert.ok(draft.number<0);assert.equal(draft.numberPending,true);assert.equal((await prisma.estimateCounter.findUniqueOrThrow({where:{id:1}})).lastNumber,524);assert.equal((await req(result.estimateUrl,{cookie})).status,202);
    let session=await qbHarness();const scan=await session.send();assert.match(scan,/<EstimateQueryRq iterator="Start"/);await session.receive('<EstimateRet><RefNumber>599</RefNumber></EstimateRet><EstimateRet><RefNumber>EST-9999</RefNumber></EstimateRet>','0','iteratorRemainingCount="1" iteratorID="{12345678-1234-1234-1234-123456789012}"');assert.match(await session.send(),/iterator="Continue"/);await session.receive('<EstimateRet><RefNumber>600</RefNumber></EstimateRet>');
    await session.send();await session.receive('<CustomerRet><ListID>C1</ListID><CurrencyRef><FullName>KYD</FullName></CurrencyRef></CustomerRet>');assert.match(await session.send(),/TxnDateRangeFilter/);
    await session.receive('','1');const add=await session.send();assert.match(add,/<EstimateAddRq/);assert.equal(qbParse(add)('RefNumber').length,0);assert.ok(qbParse(add)('ExternalGUID').text());
    const job=await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'ESTIMATE-601'}});const own=`<EstimateRet><TxnID>TX602</TxnID><EditSequence>E1</EditSequence><RefNumber>602</RefNumber><CustomerRef><ListID>C1</ListID></CustomerRef><TotalAmount>${((job.snapshot as unknown as EstimateSnapshot).totalCents!/100).toFixed(2)}</TotalAmount><Memo>CCC website DOC-${job.externalGuid} · request · KYD</Memo></EstimateRet>`;
    await session.receive(own);assert.equal((await prisma.estimate.findUniqueOrThrow({where:{number:draft.number}})).numberPending,true);assert.match(await session.send(),/<EstimateQueryRq/);
    // Simulate interruption after QuickBooks saved the estimate but before publication.
    await session.close();session=await qbHarness();assert.match(await session.send(),/<CustomerQueryRq/);await session.receive('<CustomerRet><ListID>C1</ListID><CurrencyRef><FullName>KYD</FullName></CurrencyRef></CustomerRet>');assert.match(await session.send(),/<EstimateQueryRq/);assert.equal(await session.receive(own),'1');assert.equal(qbParse(await session.send())('RefNumber').text(),'602');assert.equal(await session.receive(own),'100');
    const issued=await prisma.estimate.findUniqueOrThrow({where:{number:602}});assert.equal(issued.numberPending,false);assert.equal((await PDFDocument.load(issued.pdf)).getTitle(),'Cayman Crane Estimate 602');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'ESTIMATE-602'}})).status,'SYNCED');assert.equal(await prisma.estimate.count(),1);
  });
  test('A pending invoice uses the current QuickBooks number and is not issued until its unique transaction is read back',async()=>{
    await workflowConfig({managedNumbering:true});const b=await prisma.booking.create({data:workflowBooking});assert.equal(await queueFinalInvoice(b.id,b.updatedAt.toISOString()),'invoice-number-pending');const draft=await prisma.finalInvoice.findFirstOrThrow();assert.equal(draft.numberPending,true);assert.ok(draft.number<0);
    const session=await qbHarness();assert.match(await session.send(),/<InvoiceQueryRq iterator="Start"/);await session.receive('<InvoiceRet><RefNumber>7000</RefNumber></InvoiceRet>');await session.send();await session.receive('<CustomerRet><ListID>C1</ListID><CurrencyRef><FullName>KYD</FullName></CurrencyRef></CustomerRet>');assert.match(await session.send(),/TxnDateRangeFilter/);await session.receive('','1');const add=await session.send();assert.match(add,/<InvoiceAddRq/);assert.equal(qbParse(add)('RefNumber').length,0);
    const job=await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'INVOICE-7001'}});const own=`<InvoiceRet><TxnID>INVOICE7001</TxnID><RefNumber>7001</RefNumber><CustomerRef><ListID>C1</ListID></CustomerRef><TotalAmount>${((job.snapshot as unknown as EstimateSnapshot).totalCents!/100).toFixed(2)}</TotalAmount><Memo>CCC website DOC-${job.externalGuid} · request · KYD</Memo></InvoiceRet>`;await session.receive(own);assert.equal((await prisma.finalInvoice.findUniqueOrThrow({where:{id:draft.id}})).numberPending,true);await session.send();assert.equal(await session.receive(own),'100');const issued=await prisma.finalInvoice.findUniqueOrThrow({where:{id:draft.id}});assert.equal(issued.number,7001);assert.equal(issued.numberPending,false);assert.equal((await PDFDocument.load(issued.pdf)).getTitle(),'Cayman Crane Invoice #7001');const admin=await makeAdmin();const preview=await req(`/admin/bookings/${b.id}/documents/invoice-preview/pdf`,{cookie:admin});assert.equal((await PDFDocument.load(new Uint8Array(await preview.arrayBuffer()))).getTitle(),'Cayman Crane Invoice #7001');
  });
  test('A duplicate Desktop reference is held before any numbered PDF or email is published',async()=>{
    await workflowConfig({managedNumbering:true});const b=await prisma.booking.create({data:workflowBooking});await queueFinalInvoice(b.id,b.updatedAt.toISOString());const session=await qbHarness();await session.send();await session.receive('<InvoiceRet><RefNumber>7000</RefNumber></InvoiceRet>');await session.send();await session.receive('<CustomerRet><ListID>C1</ListID></CustomerRet>');await session.send();await session.receive('','500');await session.send();const job=await prisma.quickBooksExport.findFirstOrThrow({where:{kind:'INVOICE'}});const own=`<InvoiceRet><TxnID>OWN</TxnID><RefNumber>7001</RefNumber><CustomerRef><ListID>C1</ListID></CustomerRef><TotalAmount>${((job.snapshot as unknown as EstimateSnapshot).totalCents!/100).toFixed(2)}</TotalAmount><Memo>CCC website DOC-${job.externalGuid} · request · KYD</Memo></InvoiceRet>`;await session.receive(own);await session.send();assert.equal(await session.receive(own+'<InvoiceRet><TxnID>MANUAL</TxnID><RefNumber>7001</RefNumber></InvoiceRet>'),'-1');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{id:job.id}})).status,'REVIEW');const source=await prisma.finalInvoice.findFirstOrThrow();assert.equal(source.numberPending,true);assert.equal(source.emailSentAt,null);
  });
  test('An empty Add response is not mistaken for a successful document creation',async()=>{
    await workflowConfig({managedNumbering:true});const b=await prisma.booking.create({data:workflowBooking});await queueFinalInvoice(b.id,b.updatedAt.toISOString());const session=await qbHarness();await session.send();await session.receive('','1');await session.send();await session.receive('<CustomerRet><ListID>C1</ListID></CustomerRet>');await session.send();await session.receive('','1');assert.match(await session.send(),/<InvoiceAddRq/);assert.equal(await session.receive('','1'),'-1');const source=await prisma.finalInvoice.findFirstOrThrow();assert.equal(source.numberPending,true);assert.equal((await prisma.quickBooksExport.findFirstOrThrow({where:{kind:'INVOICE'}})).status,'REVIEW');
  });
  test('Empty-query recovery only requeues unchanged unissued documents with no acknowledged transaction',async()=>{
    await workflowConfig({managedNumbering:true});for(let i=0;i<3;i++){const b=await prisma.booking.create({data:workflowBooking});await queueFinalInvoice(b.id,b.updatedAt.toISOString());}const session=await qbHarness();await session.send();const jobs=await prisma.quickBooksExport.findMany({where:{kind:'INVOICE'},orderBy:{id:'asc'}});const reason='QuickBooks rejected document confirmation (code 1). A query request did not find a matching object in QuickBooks';
    for(let i=0;i<jobs.length;i++)await prisma.quickBooksExport.update({where:{id:jobs[i].id},data:{number:7001+i,status:'REVIEW',error:reason,...(i===1?{txnId:'ALREADY-KNOWN'}:{})}});
    await prisma.finalInvoice.update({where:{id:jobs[2].documentId!},data:{snapshot:{changed:true}}});
    const sql=readFileSync('prisma/migrations/20261209141500_qb_empty_document_lookup_recovery/migration.sql','utf8').replace(/--[^\n]*/g,'');await prisma.$executeRawUnsafe(sql);
    const fixed=await prisma.quickBooksExport.findUniqueOrThrow({where:{id:jobs[0].id}});assert.equal(fixed.status,'QUEUED');assert.equal(fixed.externalGuid,jobs[0].externalGuid);assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{id:jobs[1].id}})).status,'REVIEW');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{id:jobs[2].id}})).status,'REVIEW');assert.equal(await prisma.finalInvoice.count(),3);
  });
  test('Admin payment dates support backdated KYD receipts and reject invalid/future dates without blocking bookings',async()=>{
    await workflowConfig({paymentsEnabledAt:new Date(),depositAccount:'Test KYD Bank'});const b=await prisma.booking.create({data:{...workflowBooking,startDate:new Date('2027-01-10T00:00:00Z'),startTime:'08:00',scheduleStart:new Date('2027-01-10T13:00:00Z'),scheduleEnd:new Date('2027-01-10T21:00:00Z')}});const admin=await makeAdmin();const url=`/admin/bookings/${b.id}/paid`;
    assert.equal((await req(url,{cookie:admin,form:{amount:'100',paymentCurrency:'KYD',paymentDate:'2026-02-30'}})).headers.get('location'),`/admin/bookings/${b.id}?notice=bad-payment-date`);assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,'APPROVED');assert.match((await req(url,{cookie:admin,form:{amount:'100',paymentCurrency:'KYD',paymentDate:'2099-01-01'}})).headers.get('location')||'',/notice=bad-payment-date/);
    const paymentResponse=await req(url,{cookie:admin,form:{amount:'100',paymentCurrency:'KYD',paymentDate:'2026-11-30'}});assert.match(paymentResponse.headers.get('location')||'',/notice=paid$/);let paid=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(paid.paidAt?.toISOString(),'2026-11-30T17:00:00.000Z');assert.ok(paid.paymentConfirmedAt);await collectPayments();assert.ok(await prisma.quickBooksExport.findUnique({where:{key:'PAYMENT-'+b.id}}));
    assert.equal(qbParse(paymentAddXml({key:'PAYMENT-'+b.id,snapshot:makePaymentSnapshot(paid,'Test KYD Bank',{number:6920,totalCents:10000})} as any,'C1','INV1'))('TxnDate').text(),'2026-11-30');
    await req(url,{cookie:admin,form:{amount:'100',paymentCurrency:'KYD',paymentDate:'2026-11-29'}});paid=await prisma.booking.findUniqueOrThrow({where:{id:b.id}});assert.equal(paid.paidAt?.toISOString(),'2026-11-29T17:00:00.000Z');const page=await(await req(`/admin/bookings/${b.id}`,{cookie:admin})).text();assert.match(page,/name="paymentDate"/);assert.match(page,/value="2026-11-29"/);
  });
  test('QuickBooks setup is admin only and SOAP refuses invalid credentials/tickets and unsafe XML',async()=>{
    assert.equal((await app.request('/admin/quickbooks')).status,302);
    const probe=await app.request('/api/quickbooks');assert.equal(probe.status,200);assert.match(await probe.text(),/QuickBooks Desktop Connector/);assert.equal((await app.request('/api/quickbooks',{method:'HEAD'})).status,200);
    const call=async(method:string,inner:string)=>{const r=await app.request('/api/quickbooks',{method:'POST',headers:{'content-type':'text/xml'},body:`<s:Envelope xmlns:s="urn:soap"><s:Body><${method}>${inner}</${method}></s:Body></s:Envelope>`});return {status:r.status,text:await r.text()};};
    assert.match((await call('authenticate','<strUserName>wrong</strUserName><strPassword>wrong</strPassword>')).text,/<string>nvu<\/string>/);
    assert.equal((await call('sendRequestXML','<ticket>invalid</ticket>')).status,401);
    assert.equal((await app.request('/api/quickbooks',{method:'POST',body:'<!DOCTYPE foo><foo/>'})).status,200);
  });
  test('QuickBooks connector validates company/currency and recovers a lost acknowledgement without duplicate invoice creation',async()=>{
    const password='test-connector-password-only',config=await prisma.quickBooksConnection.create({data:{id:1,username:'ccc-test',passwordHash:await hashPassword(password),companyName:'Cayman Crane Company',serviceItem:'Website Services',taxCode:'NON',enabledAt:new Date(0)}});
    const booking=await prisma.booking.create({data:{customerName:'Ric',customerEmail:'ric@test.ky',requestText:'',termsText:'',signature:'Ric',initials:'R',agreedToTerms:true,paymentAck:true}});
    const snapshot={number:524,bookingRef:'CCC-123',date:'02 Dec 2026',customerName:'Ric',company:'Paragon Builders',billingAddress:null,email:'ric@test.ky',phone:null,location:'George Town',requestedStart:'03 Dec 2026',jobDetails:null,rows:[{item:'Rental',description:'Crane',qty:'1',rate:'100.00',total:'100.00'},{item:'Loyalty',description:'Discount',qty:'',rate:'',total:'-5.00'}],discountCents:500,deliveryCents:0,pricedSubtotalCents:9500,totalCents:9500};
    await prisma.finalInvoice.create({data:{number:6907,bookingId:booking.id,bookingVersion:booking.updatedAt,snapshot,pdf:new Uint8Array(),totalCents:9500,amountPaidCents:0,emailRecipient:snapshot.email}});
    const call=async(method:string,args:Record<string,string>)=>{const r=await app.request('/api/quickbooks',{method:'POST',headers:{'content-type':'text/xml'},body:`<soap:Envelope xmlns:soap="urn:soap"><soap:Body><${method} xmlns="http://developer.intuit.com/">${Object.entries(args).map(([k,v])=>`<${k}>${qbXml(v)}</${k}>`).join('')}</${method}></soap:Body></soap:Envelope>`});assert.equal(r.status,200);return qbParse(await r.text());};
    const auth=await call('authenticate',{strUserName:config.username,strPassword:password}),ticket=auth('string').first().text();assert.ok(ticket.length>20);
    const request=async()=> (await call('sendRequestXML',{ticket,strCompanyFileName:'C:\\CCC\\Cayman Crane.qbw'} ))('sendRequestXMLResult').text();
    const receive=async(name:string,inner:string,status='0')=>(await call('receiveResponseXML',{ticket,response:`<QBXML><QBXMLMsgsRs><${name} statusCode="${status}">${inner}</${name}></QBXMLMsgsRs></QBXML>`}))('receiveResponseXMLResult').text();
    assert.match(await request(),/CompanyQueryRq/);assert.equal((await prisma.quickBooksConnection.findUniqueOrThrow({where:{id:1}})).companyFile,'C:\\CCC\\Cayman Crane.qbw');await receive('CompanyQueryRs','<CompanyRet><CompanyName>Cayman Crane Company</CompanyName></CompanyRet>');
    assert.match(await request(),/PreferencesQueryRq/);await receive('PreferencesQueryRs','<PreferencesRet><MultiCurrencyPreferences><HomeCurrencyRef><FullName>Cayman Islands Dollar</FullName></HomeCurrencyRef></MultiCurrencyPreferences></PreferencesRet>');
    assert.match(await request(),/ItemServiceQueryRq/);await receive('ItemServiceQueryRs','<ItemServiceRet><IsActive>true</IsActive></ItemServiceRet>');assert.match(await request(),/SalesTaxCodeQueryRq/);assert.equal(await receive('SalesTaxCodeQueryRs','<SalesTaxCodeRet><IsTaxable>false</IsTaxable></SalesTaxCodeRet>'),'1');
    assert.match(await request(),/CustomerQueryRq/);await receive('CustomerQueryRs','<CustomerRet><ListID>CUST1</ListID><CurrencyRef><FullName>KYD</FullName></CurrencyRef></CustomerRet>');
    assert.match(await request(),/InvoiceQueryRq/);await receive('InvoiceQueryRs','','500');const add=await request();assert.match(add,/<InvoiceAddRq/);assert.match(add,/<Rate>-5.00<\/Rate>/);
    // A network loss after QuickBooks saved the invoice must query by reference next time.
    await call('closeConnection',{ticket});
    const second=(await call('authenticate',{strUserName:config.username,strPassword:password}))('string').first().text();await prisma.quickBooksTicket.update({where:{hash:qbDigest(second)},data:{phase:'lookup',jobId:(await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'INVOICE-6907'}})).id,customerId:'CUST1'}});
    const result=await call('receiveResponseXML',{ticket:second,response:'<QBXML><QBXMLMsgsRs><InvoiceQueryRs statusCode="0"><InvoiceRet><TxnID>TXN1</TxnID><EditSequence>1</EditSequence><CustomerRef><ListID>CUST1</ListID></CustomerRef><RefNumber>6907</RefNumber><Memo>CCC website INVOICE-6907 · CCC-123 · KYD</Memo><TotalAmount>95.00</TotalAmount></InvoiceRet></InvoiceQueryRs></QBXMLMsgsRs></QBXML>'});assert.equal(result('receiveResponseXMLResult').text(),'100');assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'INVOICE-6907'}})).status,'SYNCED');
    await qbCollect(new Date(0));assert.equal(await prisma.quickBooksExport.count(),1);
    await prisma.finalInvoice.update({where:{number:6907},data:{snapshot:{...snapshot,totalCents:10000}}});await qbCollect(new Date(0));assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{key:'INVOICE-6907'}})).status,'REVIEW');
  });
  test('QuickBooks missing home currency metadata uses the admin-confirmed KYD workflow',async()=>{
    await prisma.quickBooksConnection.create({data:{id:1,username:'test-kyd-confirmed',passwordHash:'unused',companyName:'Cayman Crane Company',serviceItem:'Website',taxCode:'NON'}});
    for(const preferences of ['<PreferencesRet><MultiCurrencyPreferences><IsMultiCurrencyOn>false</IsMultiCurrencyOn></MultiCurrencyPreferences></PreferencesRet>','<PreferencesRet><HomeCurrencyRef><FullName> Cayman Islands Dollars </FullName></HomeCurrencyRef></PreferencesRet>']){
      const token='currency-'+randomUUID();await prisma.quickBooksTicket.create({data:{hash:qbDigest(token),phase:'preferences',expiresAt:new Date(Date.now()+60000)}});
      const r=await app.request('/api/quickbooks',{method:'POST',body:`<Envelope><Body><receiveResponseXML><ticket>${token}</ticket><response>${qbXml('<QBXML><QBXMLMsgsRs><PreferencesQueryRs statusCode="0">'+preferences+'</PreferencesQueryRs></QBXMLMsgsRs></QBXML>')}</response></receiveResponseXML></Body></Envelope>`});
      assert.doesNotMatch(await r.text(),/>-1</);assert.equal((await prisma.quickBooksTicket.findUniqueOrThrow({where:{hash:qbDigest(token)}})).phase,'item');assert.equal(await prisma.quickBooksExport.count(),0);
    }
  });
  test('QuickBooks foreign home currency resolves KYD and explicitly assigns new customers without converting entered amounts',async()=>{
    await prisma.quickBooksConnection.create({data:{id:1,username:'foreign-home',passwordHash:'unused',companyName:'Cayman Crane Company',serviceItem:'Website',taxCode:'NON',enabledAt:new Date(0)}});
    const token='foreign-'+randomUUID();await prisma.quickBooksTicket.create({data:{hash:qbDigest(token),phase:'preferences',expiresAt:new Date(Date.now()+60000)}});
    const call=async(method:string,args:Record<string,string>)=>{const r=await app.request('/api/quickbooks',{method:'POST',body:`<Envelope><Body><${method}>${Object.entries({ticket:token,...args}).map(([k,v])=>`<${k}>${qbXml(v)}</${k}>`).join('')}</${method}></Body></Envelope>`});return qbParse(await r.text());};
    const receive=async(inner:string,status='0')=>(await call('receiveResponseXML',{response:`<QBXML><QBXMLMsgsRs><Response statusCode="${status}">${inner}</Response></QBXMLMsgsRs></QBXML>`}))('receiveResponseXMLResult').text();
    const request=async()=>(await call('sendRequestXML',{}))('sendRequestXMLResult').text();
    assert.equal(await receive('<PreferencesRet><MultiCurrencyPreferences><HomeCurrencyRef><FullName>US Dollar</FullName></HomeCurrencyRef></MultiCurrencyPreferences></PreferencesRet>'),'1');
    assert.match(await request(),/CurrencyQueryRq/);
    assert.equal(await receive('<CurrencyRet><ListID>USD1</ListID><Name>US Dollar</Name><CurrencyCode>USD</CurrencyCode><IsActive>true</IsActive></CurrencyRet><CurrencyRet><ListID>KYD1</ListID><Name>Cayman Islands Dollar</Name><CurrencyCode>KYD</CurrencyCode><IsActive>true</IsActive></CurrencyRet>'),'1');
    assert.equal((await prisma.quickBooksTicket.findUniqueOrThrow({where:{hash:qbDigest(token)}})).kydCurrencyId,'KYD1');
    const b=await prisma.booking.create({data:{customerName:'Ric',customerEmail:'ric@test.ky',requestText:'',termsText:'',signature:'Ric',initials:'R',agreedToTerms:true,paymentAck:true,status:'PAID',amountPaidCents:9500,paidAt:new Date(),paymentCurrency:'KYD'}});
    const snapshot={...makePaymentSnapshot(b,'Test KYD Bank',null),number:6907};await prisma.finalInvoice.create({data:{number:6907,bookingId:b.id,bookingVersion:b.updatedAt,snapshot,pdf:new Uint8Array(),totalCents:9500,amountPaidCents:9500,emailRecipient:b.customerEmail}});
    await receive('<ItemServiceRet><IsActive>true</IsActive></ItemServiceRet>');await receive('<SalesTaxCodeRet><IsTaxable>false</IsTaxable></SalesTaxCodeRet>');await request();await receive('','500');
    assert.match(await request(),/<CurrencyRef><ListID>KYD1<\/ListID><\/CurrencyRef>/);
    await receive('<CustomerRet><ListID>C1</ListID><CurrencyRef><ListID>KYD1</ListID><FullName>Cayman Islands Dollar</FullName></CurrencyRef></CustomerRet>');await receive('','500');const invoice=await request();assert.match(invoice,/<InvoiceAddRq/);assert.match(invoice,/<Rate>95.00<\/Rate>/);
    const badToken='missing-kyd-'+randomUUID();await prisma.quickBooksTicket.create({data:{hash:qbDigest(badToken),phase:'currency',expiresAt:new Date(Date.now()+60000)}});
    const bad=await call('receiveResponseXML',{ticket:badToken,response:'<QBXML><QBXMLMsgsRs><CurrencyQueryRs statusCode="0"><CurrencyRet><ListID>USD1</ListID><CurrencyCode>USD</CurrencyCode></CurrencyRet></CurrencyQueryRs></QBXMLMsgsRs></QBXML>'});assert.equal(bad('receiveResponseXMLResult').text(),'-1');
  });
  test('QuickBooks rejects wrong company files and number collisions without overwrites',async()=>{
    await prisma.quickBooksConnection.create({data:{id:1,username:'test',passwordHash:'unused',companyName:'Cayman Crane Company',serviceItem:'Website',taxCode:'NON',enabledAt:new Date(0)}});
    const call=async(phase:string,inner:string)=>{const token='test-'+randomUUID();await prisma.quickBooksTicket.create({data:{hash:qbDigest(token),phase,expiresAt:new Date(Date.now()+60000)}});const r=await app.request('/api/quickbooks',{method:'POST',body:`<Envelope><Body><receiveResponseXML><ticket>${token}</ticket><response>${qbXml('<QBXML><QBXMLMsgsRs><Response statusCode="0">'+inner+'</Response></QBXMLMsgsRs></QBXML>')}</response></receiveResponseXML></Body></Envelope>`});assert.match(await r.text(),/>-1</);};
    await call('company','<CompanyRet><CompanyName>Wrong company</CompanyName></CompanyRet>');assert.match((await prisma.quickBooksConnection.findUniqueOrThrow({where:{id:1}})).lastError!,/Company name/);

    const job=await prisma.quickBooksExport.create({data:{key:'INVOICE-99999',kind:'INVOICE',number:99999,snapshot:{totalCents:9500},hash:'test'}}),token='collision-'+randomUUID();await prisma.quickBooksTicket.create({data:{hash:qbDigest(token),phase:'lookup',jobId:job.id,customerId:'CUST1',expiresAt:new Date(Date.now()+60000)}});
    const r=await app.request('/api/quickbooks',{method:'POST',body:`<Envelope><Body><receiveResponseXML><ticket>${token}</ticket><response>${qbXml('<QBXML><QBXMLMsgsRs><InvoiceQueryRs statusCode="0"><InvoiceRet><CustomerRef><ListID>OTHER</ListID></CustomerRef><RefNumber>99999</RefNumber><TotalAmount>95.00</TotalAmount><Memo>Unrelated invoice</Memo></InvoiceRet></InvoiceQueryRs></QBXMLMsgsRs></QBXML>')}</response></receiveResponseXML></Body></Envelope>`});assert.match(await r.text(),/>-1</);assert.equal((await prisma.quickBooksExport.findUniqueOrThrow({where:{id:job.id}})).status,'REVIEW');assert.equal((await prisma.quickBooksTicket.findUniqueOrThrow({where:{hash:qbDigest(token)}})).phase,'lookup');

  });

});
