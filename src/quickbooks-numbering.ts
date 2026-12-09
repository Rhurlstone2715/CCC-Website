import {emptyQuickBooksQuery,quickBooksReplyError} from './quickbooks-errors.js';
import {randomUUID} from 'node:crypto';
import {receiptNumber} from './receipts.js';
import {prisma} from './db.js';
import type {Prisma,QuickBooksExport,QuickBooksTicket} from './generated/prisma/client.js';
import {digest,validateSnapshot,xml,qbRequest,parseXml,documentMarker} from './quickbooks.js';
import {renderEstimatePdf,type EstimateSnapshot} from './estimates.js';
import {lockInventory} from './availability.js';

type Context={iterator?:string;max?:number;incomeAccountId?:string;[key:string]:unknown};
const json=(s:unknown)=>JSON.parse(JSON.stringify(s)) as Prisma.InputJsonValue;
export const numberingContext=(ticket:QuickBooksTicket)=>(ticket.context||{}) as Context;
export async function collectPendingDocuments(){
 for(const kind of ['ESTIMATE','INVOICE'] as const){
  const sources=kind==='ESTIMATE'?await prisma.estimate.findMany({where:{numberPending:true,legacyNumber:null,booking:{quickBooksExcluded:false}},orderBy:{createdAt:'asc'},take:200}):await prisma.finalInvoice.findMany({where:{numberPending:true,legacyNumber:null,supersededAt:null,booking:{quickBooksExcluded:false}},orderBy:{id:'asc'},take:200});
  for(const source of sources){const documentId=kind==='ESTIMATE'?source.number:(source as {id:number}).id;const old=await prisma.quickBooksExport.findUnique({where:{kind_documentId:{kind,documentId}}});if(old)continue;
   let error:string|null=null;try{validateSnapshot(source.snapshot as unknown as EstimateSnapshot);}catch(e){error=e instanceof Error?e.message:'Confirm the document prices first.';}
   await prisma.quickBooksExport.upsert({where:{kind_documentId:{kind,documentId}},create:{kind,documentId,externalGuid:'{'+randomUUID()+'}',key:`PENDING-${kind}-${documentId}`,number:0,snapshot:source.snapshot as Prisma.InputJsonValue,hash:digest(JSON.stringify(source.snapshot)),status:error?'REVIEW':'WAITING_NUMBER',error},update:{}});
  }
 }
}
export async function firstNumberingPhase(){const job=await prisma.quickBooksExport.findFirst({where:{status:'WAITING_NUMBER',kind:{in:['INVOICE','ESTIMATE']}},orderBy:{id:'asc'},select:{kind:true}});return job?(job.kind==='INVOICE'?'numbers-invoice':'numbers-estimate'):null;}

export function numberScanRequest(ticket:QuickBooksTicket){
 const c=numberingContext(ticket),kind=ticket.phase==='numbers-invoice'?'Invoice':'Estimate';
 return qbRequest(`<${kind}QueryRq iterator="${c.iterator?'Continue':'Start'}"${c.iterator?` iteratorID="${xml(c.iterator)}"`:''}><MaxReturned>100</MaxReturned><IncludeLineItems>false</IncludeLineItems><IncludeRetElement>RefNumber</IncludeRetElement></${kind}QueryRq>`);
}
export function greatestNumericReference(values:string[],floor=0){let maximum=floor;for(const raw of values){const value=raw.trim();if(!/^\d+$/.test(value))continue;const n=Number(value);if(!Number.isSafeInteger(n)||n>=2147483647)throw Error('QuickBooks reference number exceeds the supported numeric sequence.');maximum=Math.max(maximum,n);}return maximum;}
export async function documentSource(job:QuickBooksExport){
 if(job.kind==='ESTIMATE')return prisma.estimate.findUnique({where:{number:job.documentId??job.number}});
 return prisma.finalInvoice.findUnique({where:job.documentId!==null?{id:job.documentId}:{number:job.number}});
}
async function reserveProposal(tx:Prisma.TransactionClient,job:QuickBooksExport){
 const kind=job.kind as 'ESTIMATE'|'INVOICE';const source=kind==='ESTIMATE'?await tx.estimate.findUnique({where:{number:job.documentId!}}):await tx.finalInvoice.findUnique({where:{id:job.documentId!}});
 if(!source||!source.numberPending||('supersededAt'in source&&source.supersededAt)){await tx.quickBooksExport.update({where:{id:job.id},data:{status:'REVIEW',error:'Unissued document was changed or replaced; review it before issuing.'}});return;}
 const counter=kind==='ESTIMATE'?await tx.estimateCounter.update({where:{id:1},data:{lastNumber:{increment:1}}}):await tx.invoiceCounter.update({where:{id:1},data:{lastNumber:{increment:1}}});
 const snapshot={...(source.snapshot as unknown as EstimateSnapshot),number:counter.lastNumber,numberPending:true};
 const saved=kind==='ESTIMATE'?await tx.estimate.update({where:{number:source.number},data:{snapshot:json(snapshot)}}):await tx.finalInvoice.update({where:{id:(source as {id:number}).id},data:{snapshot:json(snapshot)}});
 await tx.quickBooksExport.update({where:{id:job.id},data:{number:counter.lastNumber,key:kind+'-'+counter.lastNumber,snapshot:saved.snapshot as Prisma.InputJsonValue,hash:digest(JSON.stringify(saved.snapshot)),status:'QUEUED',error:null}});
}
export async function numberScanResponse(ticket:QuickBooksTicket,raw:string){
 const $=parseXml(raw),rs=$('QBXMLMsgsRs').children().first(),code=rs.attr('statusCode');if(code!=='0'&&!emptyQuickBooksQuery(code,$('InvoiceRet,EstimateRet').length))throw Error('QuickBooks could not check the next document number. Bookings remain saved for the next sync.');
 const c=numberingContext(ticket),kind=ticket.phase==='numbers-invoice'?'INVOICE':'ESTIMATE';
 const max=greatestNumericReference($(`${kind==='INVOICE'?'Invoice':'Estimate'}Ret > RefNumber`).map((_,e)=>$(e).text()).toArray(),c.max||0);
 const remaining=Number(rs.attr('iteratorRemainingCount')||0);if(!Number.isSafeInteger(remaining)||remaining<0)throw Error('QuickBooks returned invalid numbering pagination.');
 if(remaining){const iterator=rs.attr('iteratorID');if(!iterator||iterator.length>255)throw Error('QuickBooks did not return its document-number iterator.');await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{context:json({...c,max,iterator})}});return;}
 const selectedId=await prisma.$transaction(async tx=>{
  // Use the same inventory lock as booking edits; the counter update is atomic.
  await lockInventory(tx);
  if(kind==='ESTIMATE'){await tx.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:Math.max(524,max)},update:{}});await tx.$executeRaw`UPDATE "EstimateCounter" SET "lastNumber"=GREATEST("lastNumber",${max}) WHERE "id"=1`;}
  else{await tx.invoiceCounter.upsert({where:{id:1},create:{id:1,lastNumber:Math.max(6919,max)},update:{}});await tx.$executeRaw`UPDATE "InvoiceCounter" SET "lastNumber"=GREATEST("lastNumber",${max}) WHERE "id"=1`;}
  const jobs=await tx.quickBooksExport.findMany({where:{kind,status:'WAITING_NUMBER'},orderBy:{id:'asc'},take:1});for(const job of jobs)await reserveProposal(tx,job);return jobs[0]?.id??null;
 },{timeout:30000});
 const selected=selectedId?await prisma.quickBooksExport.findUnique({where:{id:selectedId}}):null;await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase:selected?.status==='QUEUED'?'customer':'pick',jobId:selected?.status==='QUEUED'?selected.id:null,customerId:null,context:json({...c,iterator:undefined,max:0})}});
}
export async function reproposeDocument(job:QuickBooksExport){
 if(job.documentId===null||job.txnId)return false;const source=await documentSource(job);if(!source?.numberPending)return false;
 await prisma.$transaction(async tx=>{await lockInventory(tx);await reserveProposal(tx,job);},{timeout:30000});return true;
}
export async function acknowledgeDocument(job:QuickBooksExport,txnId:string,editSequence:string){
 if(job.status==='SYNCED'&&job.txnId===txnId)return;
 await prisma.$transaction(async tx=>{
  if(job.documentId===null){await tx.quickBooksExport.update({where:{id:job.id},data:{status:'SYNCED',txnId,editSequence,exportedAt:new Date(),error:null}});return;}
  await lockInventory(tx);
  const source=job.kind==='ESTIMATE'?await tx.estimate.findUnique({where:{number:job.documentId}}):await tx.finalInvoice.findUnique({where:{id:job.documentId}});
  if(!source||!source.numberPending||digest(JSON.stringify(source.snapshot))!==job.hash||('supersededAt'in source&&source.supersededAt))throw Error('QuickBooks saved this document, but the website draft changed. Review before issuing the PDF.');
  const snapshot={...(source.snapshot as unknown as EstimateSnapshot),number:job.number,numberPending:false};
  const pdf=await renderEstimatePdf(snapshot,false,undefined,job.kind==='INVOICE'?{number:String(job.number),amountPaidCents:(source as {amountPaidCents:number}).amountPaidCents}:undefined);
  const saved=job.kind==='ESTIMATE'?await tx.estimate.update({where:{number:job.documentId},data:{number:job.number,numberPending:false,snapshot:json(snapshot),pdf:new Uint8Array(pdf)}}):await tx.finalInvoice.update({where:{id:job.documentId},data:{number:job.number,numberPending:false,snapshot:json(snapshot),pdf:new Uint8Array(pdf)}});
  if(job.kind==='ESTIMATE'){
   const receipts=await tx.paymentReceipt.findMany({where:{bookingId:source.bookingId}});for(const receipt of receipts){const s=receipt.snapshot as unknown as EstimateSnapshot;if(s.numberPending){const revised={...s,number:job.number,numberPending:false};const bytes=await renderEstimatePdf(revised,false,{number:receiptNumber(receipt.id),amountPaidCents:receipt.amountPaidCents,paidDate:receipt.paidAt.toLocaleDateString('en-GB',{timeZone:'America/Cayman',day:'numeric',month:'short',year:'numeric'})});await tx.paymentReceipt.update({where:{id:receipt.id},data:{snapshot:json(revised),pdf:new Uint8Array(bytes)}});}}
  }
  await tx.quickBooksExport.update({where:{id:job.id},data:{documentId:job.kind==='ESTIMATE'?job.number:job.documentId,status:'SYNCED',txnId,editSequence,exportedAt:new Date(),error:null,snapshot:saved.snapshot as Prisma.InputJsonValue,hash:digest(JSON.stringify(saved.snapshot))}});
 },{timeout:30000});
}

function transactionDate(s:EstimateSnapshot){const m=/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(s.date);const month=m?['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(m[2]):-1;if(!m||month<0)throw Error('Document date needs review.');return `${m[3]}-${String(month+1).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;}
export function nativeLookupRequest(job:QuickBooksExport,ticket:QuickBooksTicket){
 const kind=job.kind==='INVOICE'?'Invoice':'Estimate';if(job.txnId)return qbRequest(`<${kind}QueryRq><TxnID>${xml(job.txnId)}</TxnID><IncludeLineItems>false</IncludeLineItems></${kind}QueryRq>`);
 const c=numberingContext(ticket),iterator=typeof c.documentIterator==='string'?c.documentIterator:null,date=transactionDate(job.snapshot as unknown as EstimateSnapshot);
 return qbRequest(`<${kind}QueryRq iterator="${iterator?'Continue':'Start'}"${iterator?` iteratorID="${xml(iterator)}"`:''}><MaxReturned>100</MaxReturned><TxnDateRangeFilter><FromTxnDate>${date}</FromTxnDate><ToTxnDate>${date}</ToTxnDate></TxnDateRangeFilter><IncludeLineItems>false</IncludeLineItems>${['TxnID','EditSequence','RefNumber','CustomerRef','Memo','TotalAmount','ExternalGUID'].map(n=>`<IncludeRetElement>${n}</IncludeRetElement>`).join('')}</${kind}QueryRq>`);
}
// New documents let QuickBooks itself assign/advance its sequence. The website
// never publishes a proposed number; it adopts the actual returned RefNumber.
export async function nativeDocumentResponse(job:QuickBooksExport,ticket:QuickBooksTicket,raw:string){
 const $=parseXml(raw),rs=$('QBXMLMsgsRs').children().first(),code=rs.attr('statusCode');if(code!=='0'&&!(ticket.phase==='lookup'&&emptyQuickBooksQuery(code,$('InvoiceRet,EstimateRet').length)))throw Error(quickBooksReplyError('document confirmation',code,rs.attr('statusMessage')));
 const kind=job.kind==='INVOICE'?'Invoice':'Estimate';const ret=$(kind+'Ret').filter((_,e)=>{const r=$(e),guid=r.children('ExternalGUID').text();return job.txnId?r.children('TxnID').text()===job.txnId:guid?guid.toLowerCase()===job.externalGuid?.toLowerCase():r.children('Memo').text().includes(`CCC website ${documentMarker(job)} ·`);});
 if(ret.length>1)throw Error('More than one QuickBooks transaction matches this website document. Review before issuing its PDF.');
 if(!ret.length){
  if(ticket.phase==='add'||job.txnId)throw Error('QuickBooks did not return the previously identified transaction. Review before retrying; no second document will be created.');
  const remaining=Number(rs.attr('iteratorRemainingCount')||0);if(!Number.isSafeInteger(remaining)||remaining<0)throw Error('Invalid transaction lookup pagination.');
  const c=numberingContext(ticket);if(remaining){const iterator=rs.attr('iteratorID');if(!iterator||iterator.length>255)throw Error('QuickBooks lookup did not return an iterator.');await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{context:json({...c,documentIterator:iterator})}});}
  else await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase:'add',context:json({...c,documentIterator:undefined})}});
  return;
 }
 const doc=ret.first(),ref=doc.children('RefNumber').text().trim(),number=Number(ref),amount=Number(doc.children('TotalAmount').text());
 if(!/^\d+$/.test(ref)||!Number.isSafeInteger(number)||number<=0||number>=2147483647)throw Error('QuickBooks returned a nonnumeric or unsupported document number. Review numbering before issuing its PDF.');
 if(doc.find('CustomerRef ListID').text()!==ticket.customerId||!Number.isFinite(amount)||Math.round(amount*100)!==(job.snapshot as unknown as EstimateSnapshot).totalCents||!doc.children('TxnID').text())throw Error('The QuickBooks transaction customer or total differs from this website draft.');
 await prisma.$transaction(async tx=>{
  await lockInventory(tx);
  const source=job.kind==='ESTIMATE'?await tx.estimate.findUnique({where:{number:job.documentId!}}):await tx.finalInvoice.findUnique({where:{id:job.documentId!}});
  if(!source?.numberPending||digest(JSON.stringify(source.snapshot))!==job.hash)throw Error('Website draft changed before QuickBooks confirmed its number. Review before issuing.');
  const collision=job.kind==='ESTIMATE'?await tx.estimate.findUnique({where:{number}}):await tx.finalInvoice.findUnique({where:{number}});
  if(collision&&collision.number!==source.number)throw Error('QuickBooks assigned a number already used by another website document. Review the records; no overwrite was made.');
  const key=job.kind+'-'+number,other=await tx.quickBooksExport.findUnique({where:{key}});if(other&&other.id!==job.id)throw Error('The returned QuickBooks number is already associated with another website export.');
  const snapshot={...(source.snapshot as unknown as EstimateSnapshot),number,numberPending:true};const saved=job.kind==='ESTIMATE'?await tx.estimate.update({where:{number:source.number},data:{snapshot:json(snapshot)}}):await tx.finalInvoice.update({where:{id:(source as {id:number}).id},data:{snapshot:json(snapshot)}});
  await tx.quickBooksExport.update({where:{id:job.id},data:{key,number,txnId:doc.children('TxnID').text(),editSequence:doc.children('EditSequence').text(),snapshot:saved.snapshot as Prisma.InputJsonValue,hash:digest(JSON.stringify(saved.snapshot))}});
  if(job.kind==='ESTIMATE')await tx.$executeRaw`UPDATE "EstimateCounter" SET "lastNumber"=GREATEST("lastNumber",${number}) WHERE "id"=1`;else await tx.$executeRaw`UPDATE "InvoiceCounter" SET "lastNumber"=GREATEST("lastNumber",${number}) WHERE "id"=1`;
 },{timeout:30000});
 await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase:'verify-add',context:json({...numberingContext(ticket),documentIterator:undefined})}});
}
