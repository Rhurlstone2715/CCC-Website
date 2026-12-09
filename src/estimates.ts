import {documentRecipient,InvalidDocumentRecipient} from './document-recipients.js';
import {documentNumber,privateDocumentNumber} from './document-numbers.js';
import {CREW_SERVICE_IDS} from "./staff-services.js";
import {loyaltyDiscountCents} from "./loyalty-tiers.js";
import {watermarkPdf} from './pdf-watermarks.js';
import {sessionLabel} from './booking-sessions.js';
import { bundledAccessory, LIFTING_CATEGORIES, DURATION_RENTAL_IDS } from "./delivery-policy.js";
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { type AppEnv, currentUser, mustConfirmEmail, requireCustomer } from './auth.js';
import { bookingRef } from './bookings.js';
import { TERM_LABELS, type PricedLine } from './catalog.js';
import { prisma } from './db.js';
import type { Booking, Prisma } from './generated/prisma/client.js';
import { COMPANY_EMAIL, customerEmailsEnabled, sendEmail } from './email.js';

export const estimateMetadata = { number: true, numberPending:true, legacyNumber:true, totalCents: true, emailSentAt: true, emailSuppressed:true } as const;
export const DELIVERY_FEES: Record<string,number> = {'George Town':150,'7 Mile Beach':200,'West Bay':250,'Red Bay':200,'Prospect':200,'Spotts':200,'Savannah':250,'Bodden Town':300,'East End':350,'North Side':400};
type Row = { item:string; description:string; qty:string; rate:string; total:string };
export type EstimateSnapshot = { numberPending?:boolean; estimateOnly?:boolean; revisionOf?:number; paymentConfirmed?:boolean; number:number; bookingRef:string; date:string; customerName:string; company:string|null; billingAddress:string|null; email:string; phone:string|null; location:string; requestedStart:string; jobDetails:string|null; rows:Row[]; discountCents:number; deliveryCents:number|null; pricedSubtotalCents:number; totalCents:number|null };
const currency=(cents:number)=> (cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const asDate=(d:Date)=>d.toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
const term=(t:string)=>TERM_LABELS[t]||t;

export async function estimateSnapshot(tx:Prisma.TransactionClient,b:Booking,number:number):Promise<EstimateSnapshot>{
 const lines=Array.isArray(b.items)?b.items as unknown as PricedLine[]:[];
 const options=await tx.riggingOption.findMany({where:{id:{in:lines.map(l=>l.id)}}});
 const products=await tx.product.findMany({where:{id:{in:[...lines.map(l=>l.id),...options.map(o=>o.productId)]}},select:{id:true,category:true,delivery:true,operatorService:true,setPart:true,addOns:true,extra:true}});
 const byId=new Map(products.map(p=>[p.id,p]));for(const option of options){const parent=byId.get(option.productId);if(parent)byId.set(option.id,parent);}
 const machines=products.filter(p=>LIFTING_CATEGORIES.includes(p.category));
 const collection=machines.length?'delivery':b.rentalCollection;
 const sessionDeliveries=new Set<string>();
 let deliveryCents:number|null=0;const deliveryRows:Row[]=[];
 for(const line of lines){
  const p=byId.get(line.id);if(!p?.delivery||p.operatorService||p.setPart)continue;
  if(DURATION_RENTAL_IDS.includes(line.id)){
   if(bundledAccessory(p,machines))deliveryRows.push({item:'Delivery',description:`${line.name} — included with equipment delivery (no additional delivery or pickup fee)`,qty:'',rate:'',total:'0.00'});
   continue;
  }
  const portable=['Tools','Power Generation','Attachments','Construction Plant / Equipment','Ground Protection'].includes(p.category);
  if(bundledAccessory(p,machines)){deliveryRows.push({item:'Delivery',description:`${line.name} — included with equipment delivery (no additional delivery or pickup fee)`,qty:'',rate:'',total:'0.00'});continue;}
  if(portable&&collection==='pickup')continue;
  if(['weekly','monthly'].includes(line.term)){deliveryRows.push({item:'Delivery',description:`${line.name} — delivery fee waived (${term(line.term)})`,qty:'',rate:'',total:'0'});continue;}
  const sessionMachine=Boolean(line.sessionStart)&&LIFTING_CATEGORIES.includes(p.category);
  if(sessionMachine&&sessionDeliveries.has(p.id))continue;if(sessionMachine)sessionDeliveries.add(p.id);
  const qty=sessionMachine?Math.max(...lines.filter(l=>l.id===line.id&&l.sessionStart&&!['weekly','monthly'].includes(l.term)).map(l=>l.term==='hourly'?1:l.qty)):(line.term==='hourly'?1:line.qty);const rate=b.area?DELIVERY_FEES[b.area]:undefined;
  if(rate===undefined){deliveryCents=null;deliveryRows.push({item:'Delivery',description:`${line.name} — location / charge to be confirmed`,qty:String(qty),rate:'TBC',total:'TBC'});}
  else{if(deliveryCents!==null)deliveryCents+=rate*qty*100;deliveryRows.push({item:'Delivery',description:`${line.name} — ${b.area}`,qty:String(qty),rate:currency(rate*100),total:currency(rate*qty*100)});}
 }
 const siteRentals=lines.filter(l=>{const p=byId.get(l.id);return p?.delivery&&DURATION_RENTAL_IDS.includes(l.id)&&!bundledAccessory(p,machines);});
 if(collection!=='pickup'&&siteRentals.length){
  const rate=b.area?DELIVERY_FEES[b.area]:undefined;
  const trips=['Delivery'];
  for(const kind of trips){
   const label=kind==='Collection'?'ICF bracing / scaffolding order':'Bracing, scaffolding, shores and mats order';
   if(rate===undefined){deliveryCents=null;deliveryRows.push({item:kind,description:`${label} — ${kind.toLowerCase()} charge to be confirmed`,qty:'1',rate:'TBC',total:'TBC'});}
   else{if(deliveryCents!==null)deliveryCents+=rate*100;deliveryRows.push({item:kind,description:`${label} — ${b.area}; charged once for all units`,qty:'1',rate:currency(rate*100),total:currency(rate*100)});}
  }
 }
 if(collection!=='pickup'&&lines.some(l=>{const p=byId.get(l.id);return p?.delivery&&!p.operatorService&&!p.setPart&&!LIFTING_CATEGORIES.includes(p.category)&&!bundledAccessory(p,machines);})){
  const rate=b.area?DELIVERY_FEES[b.area]:undefined;
  if(rate===undefined){deliveryCents=null;deliveryRows.push({item:'Collection',description:'Rental order pickup / collection — area charge to be confirmed',qty:'1',rate:'TBC',total:'TBC'});}
  else{if(deliveryCents!==null)deliveryCents+=rate*100;deliveryRows.push({item:'Collection',description:`Rental order pickup / collection — ${b.area}; charged once for all eligible items. Cranes, boom trucks and telehandlers excluded.`,qty:'1',rate:currency(rate*100),total:currency(rate*100)});}
 }
 const equipment=lines.filter(l=>!l.operator).reduce((sum,l)=>sum+Math.round((l.amount||0)*100),0);
 const operator=lines.filter(l=>l.operator).reduce((sum,l)=>sum+Math.round((l.amount||0)*100),0);
 const discountCents=b.loyaltyDiscountOverrideCents??loyaltyDiscountCents(equipment+operator+(deliveryCents??0),b.discountPercent);
 const pricedSubtotalCents=equipment+operator-discountCents;
 const complete=lines.length>0&&lines.every(l=>l.amount!==null)&&deliveryCents!==null;
 const totalCents=complete?pricedSubtotalCents+(deliveryCents||0):null;
 const requestedStart=b.startDate?`${asDate(b.startDate)}${b.startTime?` at ${b.startTime} (Cayman time)`:''}`:'To be confirmed';
 const jobDetails=b.jobDetails||b.requestText.match(/(?:^|\n)Job details:\s*([\s\S]*?)(?=\n\s*BOOKING ITEMS:|$)/)?.[1]?.trim()||null;
 const rows:Row[]=[];const consumed=new Set<number>();
 // Keep complete vibrator sets together, including their selected shaft and head.
 for(let i=0;i<lines.length;i++){
  if(consumed.has(i))continue;const line=lines[i],p=byId.get(line.id);
  const groups=[...new Set((p?.addOns||[]).map(id=>byId.get(id)?.setPart).filter(Boolean))];
  const parts=groups.map(group=>lines.findIndex((l,j)=>j>i&&!consumed.has(j)&&p!.addOns.includes(l.id)&&byId.get(l.id)?.setPart===group&&l.qty===line.qty&&l.term===line.term&&(l.periods??1)===(line.periods??1)&&l.sessionStart===line.sessionStart&&l.sessionEnd===line.sessionEnd));
  const grouped=groups.length&&parts.every(j=>j>=0)?parts:[];
  grouped.forEach(j=>consumed.add(j));
  const all=[line,...grouped.map(j=>lines[j])];const amount=all.every(l=>l.amount!==null)?all.reduce((sum,l)=>sum+Math.round(l.amount!*100),0):null;
  const name=grouped.length?`${line.name} complete set — ${grouped.map(j=>lines[j].name).join('; ')}`:line.name;
  rows.push({item:line.id,description:`${name}${sessionLabel(line)?`\n${sessionLabel(line)}`:""}${line.amountOverride?"\nAgreed line price":""}\n${term(line.term)}${CREW_SERVICE_IDS.includes(line.id)?` — ${line.qty} ${line.qty===1?'rigger':'riggers'} × ${line.periods??1} ${line.term==='hourly'?'hour':'day'}${(line.periods??1)===1?'':'s'} per rigger`:''}${!CREW_SERVICE_IDS.includes(line.id)&&(line.periods??1)>1?` × ${line.periods} periods`:''}${line.fuelType?`\nReturn with a full tank of ${line.fuelType==='diesel'?'diesel fuel':'gasoline'}.`:''}`,qty:String(line.qty),rate:grouped.length?(amount===null?'TBC':currency(Math.round(amount/(line.qty*(line.periods??1))))):line.rate===null?'TBC':currency(Math.round(line.rate*100)),total:amount===null?'TBC':currency(amount)});
 }
 if(!rows.length)rows.push({item:'Rental',description:'Equipment and rental pricing to be confirmed. Refer to the booking request.',qty:'',rate:'TBC',total:'TBC'});
 rows.push(...deliveryRows);
 if(!complete)rows.push({item:'Pricing',description:`Priced subtotal: CI$${currency(pricedSubtotalCents+(deliveryCents||0))}. Items marked TBC require manual pricing; this is not the final total.`,qty:'',rate:'',total:''});
 if(discountCents)rows.push({item:'Loyalty',description:b.loyaltyDiscountOverrideCents!==null?`${b.rewardTier||'Loyalty'} discount — admin-approved amount`:`${b.rewardTier||'Loyalty'} discount (${b.discountPercent}%) — all items`,qty:'',rate:'',total:'-'+currency(discountCents)});
 return {number,bookingRef:bookingRef(b.id),date:b.createdAt.toLocaleDateString('en-GB',{timeZone:'America/Cayman',day:'numeric',month:'short',year:'numeric'}),customerName:b.customerName,company:b.company,billingAddress:b.billingAddress,email:b.customerEmail,phone:b.phone,location:[b.siteAddress,b.area].filter(Boolean).join(', ')|| (b.rentalCollection==='pickup'?'Customer pickup':'To be confirmed'),requestedStart,jobDetails,rows,discountCents,deliveryCents,pricedSubtotalCents,totalCents};
}
let templateFiles:Promise<Buffer[]>|undefined;
function files(){return templateFiles??=Promise.all([readFile(new URL('../assets/estimates/template-clean.pdf',import.meta.url)),Promise.all([readFile(new URL('../assets/estimates/Arial.ttf',import.meta.url)),readFile(new URL('../assets/estimates/Arial-Bold.ttf',import.meta.url))])]).then(([template,fonts])=>[template,fonts[0],fonts[1]]);}
function clean(s:string){return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/\t/g,' ');}
function wrap(text:string,font:PDFFont,size:number,width:number):string[]{
 const result:string[]=[];
 for(const para of clean(text).split('\n')){
  let line='';for(const word of para.split(/\s+/).filter(Boolean)){
   if(font.widthOfTextAtSize(line?line+' '+word:word,size)<=width){line=line?line+' '+word:word;continue;}
   if(line){result.push(line);line='';}
   for(const char of word){if(line&&font.widthOfTextAtSize(line+char,size)>width){result.push(line);line='';}line+=char;}
  }result.push(line);
 }return result;
}
function columnMoney(value:string):string{
 const numeric=Number(value.replace(/,/g,''));
 return value.trim()!==''&&Number.isFinite(numeric)?`${numeric<0?'-':''}$${currency(Math.round(Math.abs(numeric)*100))}`:value;
}
export type ReceiptRender = {number:string; amountPaidCents:number; paidDate:string};
export async function renderEstimatePdf(s:EstimateSnapshot,preview=false,receipt?:ReceiptRender,invoice?:{number:string;amountPaidCents:number}):Promise<Uint8Array>{
 s={...s,rows:s.rows.map(row=>({...row,description:row.description.replace(/; rounded to the nearest KYD \$5/g,'')}))};
 const [template,regularBytes,boldBytes]=await files();const doc=await PDFDocument.create();doc.registerFontkit(fontkit);
 const font=await doc.embedFont(regularBytes,{subset:true}),bold=await doc.embedFont(boldBytes,{subset:true});
 const columns=[{x:45,w:70},{x:125,w:207},{x:342,w:68},{x:420,w:55},{x:485,w:84}];
 const client=[s.customerName,s.company,s.billingAddress,s.email,s.phone].filter(Boolean).join('\n');const clientLines=wrap(client,font,9,234);
 const intro=[`Booking ${s.bookingRef}`,...(s.revisionOf?[`Replaces estimate #${s.revisionOf}`]:[]),`${invoice?'Rental/service':'Requested rental'}: ${s.requestedStart}`,`Location: ${s.location}`,s.jobDetails?`Job details: ${s.jobDetails}`:''].filter(Boolean).join('\n');
 const rawRows:Row[]=[{item:'Booking',description:intro,qty:'',rate:'',total:''},...(clientLines.length>7?[{item:'Customer',description:client,qty:'',rate:'',total:''}]:[]),...s.rows];
 const pages:{lines:string[][];first:boolean}[][]=[[]];let used=0;const tableHeight=232;
 for(const row of rawRows){
  const cells=[row.item,row.description,row.qty,columnMoney(row.rate),columnMoney(row.total)].map((t,i)=>wrap(t,font,9,columns[i].w));let offset=0;const length=Math.max(...cells.map(c=>c.length));
  while(offset<length){
   if(tableHeight-used<22){pages.push([]);used=0;}
   const room=Math.floor((tableHeight-used-9)/11);const remaining=length-offset;
   if(offset===0&&remaining*11+9<=tableHeight&&remaining>room){pages.push([]);used=0;continue;}
   const take=Math.min(remaining,Math.max(1,room));pages.at(-1)!.push({lines:cells.map(c=>c.slice(offset,offset+take)),first:offset===0});used+=take*11+9;offset+=take;
  }
 }
 const base=await PDFDocument.load(template);
 for(let index=0;index<pages.length;index++){
  const [page]=await doc.copyPages(base,[0]);doc.addPage(page);
  const write=(text:string,x:number,top:number,size=9,strong=false)=>page.drawText(clean(text),{x,y:792-top-size,font:strong?bold:font,size,color:rgb(0,0,0)});
  const centered=(text:string,left:number,right:number,top:number,size=9)=>write(text,(left+right-font.widthOfTextAtSize(text,size))/2,top,size);
  if(receipt||invoice){
   page.drawRectangle({x:400,y:723,width:178,height:38,color:rgb(1,1,1)});
   write(invoice?'INVOICE':'PAYMENT RECEIPT',423,41,16,true);
   page.drawRectangle({x:510,y:706,width:60,height:16,color:rgb(1,1,1)});centered(invoice?'Invoice #':'Receipt #',510,570,74);
   page.drawRectangle({x:68,y:141,width:288,height:30,color:rgb(1,1,1)});write(invoice?'Thank you for choosing Cayman Crane.':'Thank you for your payment.',90,626,9);
  }
  centered(receipt?.paidDate??s.date,441,504,96);const documentNumber=(invoice?.number==='PENDING'?'Number pending':invoice?.number)??receipt?.number??(s.numberPending?'Number pending':String(s.number));const documentSize=documentNumber.length>9?7:9;write(documentNumber,539.5-font.widthOfTextAtSize(documentNumber,documentSize)/2,96,documentSize);
  for(const [i,line]of clientLines.slice(0,7).entries())write(line,61,213+i*10,9);
  if(clientLines.length>7)write('Full details continue in the item table.',61,284,7);
  centered(s.bookingRef,337.55,481.55,299);
  const requestedBy=wrap(s.customerName,font,8,88);requestedBy.slice(0,2).forEach((line,i)=>centered(line,481.55,576,299-(requestedBy.slice(0,2).length-1)*4.5+i*9,8));
  write(`Page ${index+1} of ${pages.length}`,485,122,8);
  let top=342;
  for(const row of pages[index]){
   for(let col=0;col<5;col++)for(const [n,line]of row.lines[col].entries()){
    const numeric=col>=2;const x=numeric?columns[col].x+columns[col].w-font.widthOfTextAtSize(line,9):columns[col].x;write(line,x,top+n*11,9);
   }
   const height=Math.max(...row.lines.map(c=>c.length))*11+9;top+=height;
   page.drawLine({start:{x:41,y:792-top+4},end:{x:575,y:792-top+4},thickness:.3,color:rgb(.8,.8,.8)});
  }
  const balance=s.totalCents===null?null:s.totalCents-(receipt?.amountPaidCents??0);
  const footer=invoice?`INVOICE\nPayment received KYD $${currency(invoice.amountPaidCents)}\n${(s.totalCents??0)-invoice.amountPaidCents<0?'Credit':'Balance due'} KYD $${currency(Math.abs((s.totalCents??0)-invoice.amountPaidCents))}`:receipt?`${balance===0?'PAID IN FULL':'PAYMENT CONFIRMED'}\n${s.numberPending?'Estimate number pending':`Estimate #${s.number}`} · ${receipt.paidDate}\n${balance===null?'Booking total awaits confirmation.':balance<0?`Credit KYD $${currency(-balance)}`:`Remaining balance KYD $${currency(balance)}`}`:'PROVISIONAL ESTIMATE\nSubject to availability and acceptance.';
  wrap(footer,font,8,207).forEach((line,i)=>centered(line,120.6,337.55,(receipt||invoice?580:591)+i*10,8));
  write(receipt?'PAID KYD $':'TOTAL KYD $',399,638,11,true);write(receipt?'PAID USD $':'TOTAL USD $',399,666,11,true);
  if(index===pages.length-1){
   for(const [cents,top]of [[receipt?.amountPaidCents??s.totalCents,638],[receipt?Math.round(receipt.amountPaidCents/0.80):s.totalCents===null?null:Math.round(s.totalCents/0.80),666]] as const){
    const text=cents===null?'TBC':currency(cents);const size=Math.min(12,75/bold.widthOfTextAtSize(text,1));
    write(text,569-bold.widthOfTextAtSize(text,size),top,size,true);
   }
  }else {write('Continued',516,638,9);write('Continued',516,666,9);}
  if(preview)write(invoice?'SAMPLE ONLY — NOT A CUSTOMER INVOICE':receipt?'SAMPLE ONLY — NOT A CUSTOMER RECEIPT':'SAMPLE ONLY — NOT A CUSTOMER ESTIMATE',317,150,8,true);
 }
 doc.setTitle(invoice?`Cayman Crane Invoice ${invoice.number==='PENDING'?'— number pending':invoice.number==='PREVIEW'?'PREVIEW':'#'+invoice.number}`:receipt?`Cayman Crane Receipt ${receipt.number}`:`Cayman Crane Estimate ${s.numberPending?'PENDING':s.number}`);doc.setSubject(`Booking ${s.bookingRef}`);doc.setAuthor('Cayman Crane Company');return watermarkPdf(await doc.save(),invoice?'invoice':receipt?'paid':'estimate');
}
export async function createBookingEstimate(tx:Prisma.TransactionClient,b:Booking,revisionOf?:number){
 let allocated:number,legacyNumber:number|null=null;
 const config=await tx.quickBooksConnection.findUnique({where:{id:1},select:{managedNumbering:true,customerSyncAt:true}});
 if(!b.quickBooksExcluded&&b.userId&&config?.customerSyncAt)await tx.user.updateMany({where:{id:b.userId,role:'CUSTOMER',emailVerifiedAt:{not:null}},data:{quickBooksSyncReadyAt:new Date()}});
 const numberPending=!b.quickBooksExcluded&&Boolean(config?.managedNumbering);
 if(b.quickBooksExcluded||numberPending){allocated=await privateDocumentNumber(tx,'ESTIMATE');if(b.quickBooksExcluded)legacyNumber=revisionOf??0;}
 else{const counter=await tx.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:525},update:{lastNumber:{increment:1}}});allocated=counter.lastNumber;}

 const snapshot=await estimateSnapshot(tx,b,numberPending?0:legacyNumber??allocated);snapshot.numberPending=numberPending;if(revisionOf){snapshot.revisionOf=revisionOf;snapshot.date=new Date().toLocaleDateString('en-GB',{timeZone:'America/Cayman',day:'numeric',month:'short',year:'numeric'});}snapshot.estimateOnly=b.status==='QUOTED';snapshot.paymentConfirmed=b.status==='PAID';const pdf=await renderEstimatePdf(snapshot);
 return tx.estimate.create({data:{number:allocated,numberPending,legacyNumber,emailSuppressed:b.quickBooksExcluded,bookingId:b.id,snapshot:snapshot as unknown as Prisma.InputJsonValue,totalCents:snapshot.totalCents,pdf:new Uint8Array(pdf),emailRecipient:await documentRecipient(tx,b)},select:estimateMetadata});
}
let delivering=false;
export async function deliverEstimateEmails(number?:number){
 if(delivering||!customerEmailsEnabled())return;delivering=true;
 try{
  const jobs=await prisma.estimate.findMany({where:{numberPending:false,legacyNumber:null,emailSuppressed:false,emailSentAt:null,nextEmailAttemptAt:{lte:new Date()},...(number?{number}:{})},orderBy:{number:'asc'},take:5});
  for(const job of jobs){const now=new Date();const claim=await prisma.estimate.updateMany({where:{number:job.number,emailSuppressed:false,emailSentAt:null,nextEmailAttemptAt:{lte:now}},data:{nextEmailAttemptAt:new Date(now.getTime()+120000)}});if(!claim.count)continue;
   const owner=await prisma.booking.findUniqueOrThrow({where:{id:job.bookingId}});try{await documentRecipient(prisma,owner,job.emailRecipient);}catch(e){if(!(e instanceof InvalidDocumentRecipient))throw e;await prisma.estimate.update({where:{number:job.number},data:{emailSuppressed:true}});continue;}
   const pdf=await watermarkPdf(job.pdf,'estimate');if(pdf!==job.pdf)await prisma.estimate.update({where:{number:job.number},data:{pdf:new Uint8Array(pdf)}});
   const s=job.snapshot as unknown as EstimateSnapshot;
   const ok=await sendEmail({to:job.emailRecipient,replyTo:COMPANY_EMAIL,idempotencyKey:`ccc-estimate-${job.number}`,subject:`${s.revisionOf?'Revised':'Your Cayman Crane'} estimate #${job.number} — ${s.bookingRef}`,text:`Hello ${s.customerName},\n\n${s.estimateOnly?'Your formal estimate':'Your estimate'} #${job.number} for reference ${s.bookingRef} is attached.${s.estimateOnly?' This is an estimate only; equipment is not reserved. Reply to this email or call CCC to accept the estimate and confirm availability.':''}${s.revisionOf?` This replaces estimate #${s.revisionOf}; please use this updated version.`:''}\nRequested rental: ${s.requestedStart}\nLocation: ${s.location}\n${s.totalCents===null?'Pricing includes items awaiting confirmation.':`Estimated total: KYD $${currency(s.totalCents)} / USD $${currency(Math.round(s.totalCents/0.80))}`}\n\n${s.paymentConfirmed?'PAYMENT RECORDED\nYour confirmed payment remains recorded. Cayman Crane will advise you of any balance or refund following this booking update.':'PAYMENT & BOOKING CONFIRMATION'}\n${s.paymentConfirmed?'':`${s.estimateOnly?'Once CCC accepts your requested rental, please':'Please'} use the banking details in the attached PDF to make payment, quoting your booking number ${s.bookingRef}. Your proof of payment is required to confirm your booking, subject to availability and verification by our team.\n\n${s.estimateOnly?'Reply to this email with your payment proof. You may also register at https://www.caymancrane.com/account using this same email address and verify it to view your estimate and eligible paid rental history. No account has been created for you automatically.':'Upload your transfer receipt or screenshot during checkout, or sign in at https://www.caymancrane.com/account/profile, open your booking and select "Upload proof of payment".'}`}\n\nLOYALTY POINTS\n${s.paymentConfirmed?'Your loyalty points reflect the confirmed payment recorded for this booking.':'Your loyalty points will be credited once your payment has been received and confirmed by Cayman Crane Company. Uploading proof of payment alone does not credit points.'}\n\nPlease keep the attached PDF estimate for your records.\n\nCayman Crane Company\n(345) 916-0816`,attachments:[{filename:`Cayman-Crane-Estimate-${job.number}.pdf`,content:Buffer.from(pdf).toString('base64')}]});
   await prisma.estimate.update({where:{number:job.number},data:{emailAttempts:{increment:1},...(ok?{emailSentAt:new Date()}:{nextEmailAttemptAt:new Date(Date.now()+Math.min(3600000,60000*2**Math.min(job.emailAttempts,6)))})}});
  }
 }catch{console.error('Estimate email delivery paused; saved PDFs remain available and email will retry.');}finally{delivering=false;}
}
export function startEstimateEmailDelivery(){void deliverEstimateEmails();return setInterval(()=>{void deliverEstimateEmails()},30000).unref();}
export const estimates=new Hono<AppEnv>();estimates.use('*',requireCustomer);
estimates.get('/:id{[0-9]+}/estimate.pdf',async c=>{
 const user=(await currentUser(c))!;if(mustConfirmEmail(user))return c.text('Confirm your email before downloading your estimate.',403);
 const estimate=await prisma.estimate.findFirst({where:{bookingId:Number(c.req.param('id')),...(user.role==='ADMIN'?{}:{booking:{userId:user.id}})}});if(!estimate)return c.notFound();
 if(estimate.numberPending)return c.text('Your booking is saved. Your numbered estimate is being prepared and will be available here when ready.',202);
 c.header('Content-Type','application/pdf');c.header('Content-Disposition',`attachment; filename="Cayman-Crane-Estimate-${documentNumber(estimate)}.pdf"`);c.header('Cache-Control','private, no-store');c.header('X-Content-Type-Options','nosniff');return c.body(new Uint8Array(await watermarkPdf(estimate.pdf,'estimate')));
});

estimates.get('/:id{[0-9]+}/receipt.pdf',async c=>{
 const user=(await currentUser(c))!;if(mustConfirmEmail(user))return c.text('Confirm your email before downloading your receipt.',403);
 const receipt=await prisma.paymentReceipt.findFirst({where:{bookingId:Number(c.req.param('id')),supersededAt:null,booking:{status:'PAID',...(user.role==='ADMIN'?{}:{userId:user.id})}},orderBy:{id:'desc'}});if(!receipt)return c.notFound();
 c.header('Content-Type','application/pdf');c.header('Content-Disposition',`attachment; filename="Cayman-Crane-Paid-Receipt-R-${receipt.id}.pdf"`);c.header('Cache-Control','private, no-store');c.header('X-Content-Type-Options','nosniff');return c.body(new Uint8Array(await watermarkPdf(receipt.pdf,'paid')));
});
