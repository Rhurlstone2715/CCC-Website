import {emptyQuickBooksQuery,quickBooksReplyError} from './quickbooks-errors.js';
import{prisma}from'./db.js';
import type{Booking,QuickBooksExport,QuickBooksTicket,Prisma}from'./generated/prisma/client.js';
import type{EstimateSnapshot}from'./estimates.js';
import{digest,xml,parseXml,qbRequest,customerName,documentMarker}from'./quickbooks.js';
import{bookingRef}from'./bookings.js';
export type PaymentSnapshot=EstimateSnapshot&{payment:{bookingId:number;currency:string|null;paidAt:string;sourceHash:string;depositAccount:string;invoiceKey:string|null;invoiceTotalCents:number|null}};
export const paymentRef=(id:number)=>'P'+id;
const cash=(cents:number)=>(cents/100).toFixed(2);
export function qbMoney(s:string){if(!/^-?\d+(\.\d{1,2})?$/.test(s))throw Error('QuickBooks returned an invalid money amount.');const cents=Math.round(Number(s)*100);if(!Number.isSafeInteger(cents))throw Error('QuickBooks returned an invalid money amount.');return cents;}
export const paymentSourceHash=(b:Pick<Booking,'id'|'status'|'amountPaidCents'|'paidAt'|'customerName'|'customerEmail'|'company'|'paymentCurrency'>)=>digest(JSON.stringify({id:b.id,status:b.status,amount:b.amountPaidCents,currency:b.paymentCurrency,date:b.paidAt?.toISOString(),name:b.customerName,email:b.customerEmail,company:b.company}));
export function makePaymentSnapshot(b:Booking,depositAccount:string,invoice:{number:number;totalCents:number}|null):PaymentSnapshot{
 if(b.status!=='PAID'||!b.paidAt||!Number.isSafeInteger(b.amountPaidCents)||b.amountPaidCents!<=0)throw Error('Payment must be confirmed by admin with a positive amount and payment date.');
 const amount=b.amountPaidCents!;
 return{number:b.id,bookingRef:bookingRef(b.id),date:b.paidAt.toLocaleDateString('en-GB',{timeZone:'America/Cayman',day:'2-digit',month:'short',year:'numeric'}),customerName:b.customerName,company:b.company,billingAddress:b.billingAddress,email:b.customerEmail,phone:b.phone,location:[b.siteAddress,b.area].filter(Boolean).join(', '),requestedStart:'',jobDetails:null,rows:[{item:'Payment',description:'Payment confirmed by website admin',qty:'1',rate:cash(amount),total:cash(amount)}],discountCents:0,deliveryCents:0,pricedSubtotalCents:amount,totalCents:amount,payment:{bookingId:b.id,currency:b.paymentCurrency,paidAt:b.paidAt.toISOString(),sourceHash:paymentSourceHash(b),depositAccount,invoiceKey:invoice?'INVOICE-'+invoice.number:null,invoiceTotalCents:invoice?.totalCents??null}};
}
export async function collectPayments(since?:Date){
 const config=await prisma.quickBooksConnection.findUnique({where:{id:1}});if(!config?.paymentsEnabledAt||!config.depositAccount)return;
 const cutoff=since??config.paymentsEnabledAt;
 const existing=await prisma.quickBooksExport.findMany({where:{kind:'PAYMENT'},select:{number:true}});let cursor=0;
 for(;;){const bookings=await prisma.booking.findMany({where:{quickBooksExcluded:false,id:{gt:cursor},OR:[{status:'PAID',OR:[{paymentConfirmedAt:{gte:cutoff}},{paymentConfirmedAt:null,paidAt:{gte:cutoff}}]},{id:{in:existing.map(e=>e.number)}}]},orderBy:{id:'asc'},take:100});if(!bookings.length)break;cursor=bookings.at(-1)!.id;
  for(const b of bookings){const key='PAYMENT-'+b.id,old=await prisma.quickBooksExport.findUnique({where:{key}}),oldSnapshot=old?.snapshot as unknown as PaymentSnapshot|undefined;
   if(b.status!=='PAID'||!b.paidAt||!b.amountPaidCents||b.amountPaidCents<0){if(old)await prisma.quickBooksExport.update({where:{key},data:{status:'REVIEW',error:'Website payment was removed or changed. Reconcile the QuickBooks payment manually; no automatic refund or deletion.'}});continue;}
   if(oldSnapshot&&old?.status!=='WAITING'&&oldSnapshot.payment.sourceHash!==paymentSourceHash(b)){await prisma.quickBooksExport.update({where:{key},data:{status:'REVIEW',error:'Confirmed payment amount, date or customer changed. Reconcile the existing QuickBooks payment before further transfers.'}});continue;}
   if(old&&old.status!=='WAITING')continue;
   const invoice=await prisma.finalInvoice.findFirst({where:{bookingId:b.id,supersededAt:null,legacyNumber:null},orderBy:{id:'desc'},select:{number:true,totalCents:true}});
   const linked=invoice?await prisma.quickBooksExport.findUnique({where:{key:'INVOICE-'+invoice.number}}):null;
   const ready=b.paymentCurrency==='KYD'&&Boolean(invoice&&linked?.status==='SYNCED'&&linked.txnId);
   const snapshot=makePaymentSnapshot(b,oldSnapshot?.payment.depositAccount||config.depositAccount,invoice),data={snapshot:snapshot as unknown as Prisma.InputJsonValue,hash:digest(JSON.stringify(snapshot)),status:ready?'QUEUED':'WAITING',error:ready?null:b.paymentCurrency==='USD'?'USD receipt held until the foreign-exchange accounting workflow is configured.':b.paymentCurrency!=='KYD'?'Confirm the actual receipt currency in the booking before syncing this payment.':'Waiting for this booking’s invoice to be issued and synced.'};
   await prisma.quickBooksExport.upsert({where:{key},create:{key,kind:'PAYMENT',number:b.id,...data},update:old?.status==='WAITING'?data:{}});
  }
 }
}
async function review(job:QuickBooksExport,message:string):Promise<never>{await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'REVIEW',error:message}});throw Error(message);}
async function source(job:QuickBooksExport){
 const s=job.snapshot as unknown as PaymentSnapshot,p=s.payment;
 if(p?.currency!=='KYD')await review(job,'Only confirmed KYD receipts can transfer. USD and unconfirmed currencies remain held.');
 if(!p||!Number.isSafeInteger(s.totalCents)||s.totalCents!<=0||!p.invoiceKey||p.invoiceTotalCents===null||!p.depositAccount)throw Error('Payment is missing its invoice or bank account.');
 const booking=await prisma.booking.findUnique({where:{id:p.bookingId}});if(booking?.quickBooksExcluded)await review(job,'Legacy booking is excluded from QuickBooks payment imports.');
 if(!booking||paymentSourceHash(booking)!==p.sourceHash)await review(job,'Website payment changed. Review the accounting entry before transferring.');
 const linked=await prisma.quickBooksExport.findUnique({where:{key:p.invoiceKey}});if(!linked?.txnId||linked.status!=='SYNCED')await review(job,'Linked invoice needs review before payment can be synced.');if(!linked)throw Error('Linked invoice is unavailable.');
 const invoice=await prisma.finalInvoice.findUnique({where:{number:linked.number},select:{bookingId:true,snapshot:true,supersededAt:true,totalCents:true,legacyNumber:true}});
 if(!invoice||invoice.legacyNumber!==null||invoice.supersededAt||invoice.bookingId!==p.bookingId||invoice.totalCents!==p.invoiceTotalCents||digest(JSON.stringify(invoice.snapshot))!==linked.hash)await review(job,'Linked invoice was replaced or changed. Review payment allocation first.');
 return{s,p,linked};
}
export function paymentAddXml(job:QuickBooksExport,customerId:string,invoiceTxnId:string){
 const s=job.snapshot as unknown as PaymentSnapshot,p=s.payment;
 if(p.currency!=='KYD')throw Error('Only confirmed KYD receipts can transfer.');
 const amount=s.totalCents!,applied=Math.min(amount,p.invoiceTotalCents!);
 const date=new Date(Date.parse(p.paidAt)-5*3600000).toISOString().slice(0,10);
 return qbRequest(`<ReceivePaymentAddRq requestID="${xml(job.key)}"><ReceivePaymentAdd><CustomerRef><ListID>${xml(customerId)}</ListID></CustomerRef><TxnDate>${date}</TxnDate><RefNumber>${paymentRef(p.bookingId)}</RefNumber><TotalAmount>${cash(amount)}</TotalAmount><Memo>${xml(`CCC website ${job.key} · ${s.bookingRef} · KYD`)}</Memo><DepositToAccountRef><FullName>${xml(p.depositAccount)}</FullName></DepositToAccountRef>${applied>0?`<AppliedToTxnAdd><TxnID>${xml(invoiceTxnId)}</TxnID><PaymentAmount>${cash(applied)}</PaymentAmount></AppliedToTxnAdd>`:'<IsAutoApply>false</IsAutoApply>'}</ReceivePaymentAdd></ReceivePaymentAddRq>`);
}
export async function paymentRequest(job:QuickBooksExport,ticket:QuickBooksTicket){
 const{s,p,linked}=await source(job);
 switch(ticket.phase){
  case'pick':case'customer':case'payment-balance':return qbRequest(`<InvoiceQueryRq><TxnID>${xml(linked.txnId)}</TxnID></InvoiceQueryRq>`);
  case'payment-lookup':return qbRequest(`<ReceivePaymentQueryRq><RefNumber>${paymentRef(p.bookingId)}</RefNumber><IncludeLineItems>true</IncludeLineItems></ReceivePaymentQueryRq>`);
  case'payment-account':return qbRequest(`<AccountQueryRq><FullName>${xml(p.depositAccount)}</FullName></AccountQueryRq>`);
  case'payment-add':if(!ticket.customerId)throw Error('Payment customer has not been validated.');return paymentAddXml(job,ticket.customerId,linked.txnId!);
  default:throw Error('Unexpected payment transfer phase.');
 }
}
export async function paymentResponse(job:QuickBooksExport,ticket:QuickBooksTicket,raw:string){
 const{s,p,linked}=await source(job),$=parseXml(raw),rs=$('QBXMLMsgsRs').children().first(),status=rs.attr('statusCode');
 if(status!=='0'&&!(ticket.phase==='payment-lookup'&&emptyQuickBooksQuery(status,$('ReceivePaymentRet').length)))throw Error(quickBooksReplyError(`payment ${ticket.phase}`,status,rs.attr('statusMessage')));
 let phase='payment-lookup',customerId=ticket.customerId;
 if(['customer','payment-balance'].includes(ticket.phase)){
  const ret=$('InvoiceRet'),doc=ret.first();
  if(ret.length!==1||doc.children('TxnID').text()!==linked.txnId||doc.children('RefNumber').text()!==String(linked.number)||!doc.children('Memo').text().includes(`CCC website ${documentMarker(linked)} ·`)||qbMoney(doc.children('TotalAmount').text())!==p.invoiceTotalCents||!doc.find('CustomerRef ListID').text())await review(job,'QuickBooks invoice identity or total differs. Payment needs review.');
  const fullName=doc.find('CustomerRef FullName').text();if(fullName&&fullName.toLowerCase()!==customerName(s).toLowerCase())await review(job,'QuickBooks invoice customer differs from this booking.');
  if(ticket.phase==='payment-balance'){
   if(doc.find('CustomerRef ListID').text()!==customerId||qbMoney(doc.children('BalanceRemaining').text())!==p.invoiceTotalCents)await review(job,'The QuickBooks invoice already has a payment or credit. Reconcile it before importing this payment to avoid double counting.');phase='payment-account';
  }else customerId=doc.find('CustomerRef ListID').text();
 }else if(ticket.phase==='payment-account'){
  const ret=$('AccountRet'),account=ret.first(),currency=account.find('CurrencyRef FullName').text();
  if(ret.length!==1||account.children('FullName').text().toLowerCase()!==p.depositAccount.toLowerCase()||account.children('AccountType').text()!=='Bank'||account.children('IsActive').text()!=='true'||(ticket.kydCurrencyId?account.find('CurrencyRef ListID').text()!==ticket.kydCurrencyId:Boolean(currency&&!/^(KYD|Cayman Islands Dollars?)$/i.test(currency.trim()))))await review(job,'Payment destination must be the configured active KYD bank account.');phase='payment-add';
 }else if(['payment-lookup','payment-add'].includes(ticket.phase)){
  const ret=$('ReceivePaymentRet');if(!ret.length&&ticket.phase==='payment-lookup')phase='payment-balance';
  else{
   const doc=ret.first(),applications=doc.children('AppliedToTxnRet'),applied=Math.min(s.totalCents!,p.invoiceTotalCents!),unused=s.totalCents!-applied;
   const valid=ret.length===1&&Boolean(doc.children('TxnID').text())&&doc.find('CustomerRef ListID').text()===customerId&&doc.children('RefNumber').text()===paymentRef(p.bookingId)&&doc.children('Memo').text().includes(`CCC website ${job.key} ·`)&&qbMoney(doc.children('TotalAmount').text())===s.totalCents&&doc.find('DepositToAccountRef FullName').text().toLowerCase()===p.depositAccount.toLowerCase()&&qbMoney(doc.children('UnusedPayment').text())===unused&&(applied>0?applications.length===1&&applications.first().children('TxnID').text()===linked.txnId&&qbMoney(applications.first().children('Amount').text())===applied:applications.length===0);
   if(!valid)await review(job,'A payment with this reference exists or its allocation differs. No duplicate payment will be added; reconcile it in QuickBooks.');
   await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'SYNCED',txnId:doc.children('TxnID').text(),editSequence:doc.children('EditSequence').text(),exportedAt:new Date(),error:null}});phase='pick';
  }
 }else throw Error('Unexpected payment response.');
 await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase,customerId,...(phase==='pick'?{jobId:null}:{})}});
 return phase==='pick'?'done':'more';
}
