import {prisma} from './db.js';
import {lockInventory} from './availability.js';
import {renderEstimatePdf,type EstimateSnapshot} from './estimates.js';
import {receiptNumber} from './receipts.js';
import {digest,validateSnapshot} from './quickbooks.js';
import type {Prisma} from './generated/prisma/client.js';

export const ESTIMATE_REPAIR_KEY='paragon-estimate-557-to-525';
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const normal=(value:string|null|undefined)=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
// This is the owner's explicitly requested correction, not a general renumbering job.
export async function correctParagonEstimateNumber(){
 return prisma.$transaction(async tx=>{
  await lockInventory(tx);
  await tx.$queryRaw`SELECT "id" FROM "QuickBooksConnection" WHERE "id"=1 FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "EstimateCounter" WHERE "id"=1 FOR UPDATE`;
  const request=await tx.estimateNumberRepair.findUnique({where:{key:ESTIMATE_REPAIR_KEY}});
  if(!request||request.status==='APPLIED')return request;
  const block=async(reason:string,details:object={})=>tx.estimateNumberRepair.update({where:{key:request.key},data:{status:'BLOCKED',result:json({reason,...details})}});
  const source=await tx.estimate.findUnique({where:{number:557},include:{booking:{include:{companyAccount:{select:{name:true}},user:{select:{company:true}}}}}});
  if(!source)return block('Estimate #557 was not found. No documents or counters were changed.');
  const b=source.booking;
  if(!['richurlstone','richardhurlstone'].includes(normal(b.customerName))||![b.company,b.companyAccount?.name,b.user?.company].some(n=>normal(n).includes('paragonbuilders')))return block('Estimate #557 does not match Ric Hurlstone / Paragon Builders. No changes were made.');
  const [current,archived,exports]=await Promise.all([
   tx.estimate.findMany({where:{number:{gte:525,not:557}},select:{number:true}}),
   tx.estimateArchive.findMany({where:{number:{gte:525}},select:{number:true}}),
   tx.quickBooksExport.findMany({where:{kind:'ESTIMATE',number:{gte:525,not:557}},select:{number:true}})
  ]);
  const occupied=[...new Set([...current,...archived,...exports].map(e=>e.number))].sort((a,b)=>a-b);
  if(occupied.length)return block('Other estimates already occupy the requested sequence. They must be reviewed before resetting it; no documents or counters were changed.',{occupiedNumbers:occupied});
  const oldExport=await tx.quickBooksExport.findUnique({where:{key:'ESTIMATE-557'}});
  if(oldExport?.txnId||oldExport?.status==='SYNCED')return block('QuickBooks already acknowledged estimate #557. Its number must be reconciled there before changing the website.');
  if(await tx.quickBooksTicket.count({where:{expiresAt:{gte:new Date()}}}))return block('A Web Connector session is active. Let it finish, then retry this correction.');
  const before=source.snapshot as unknown as EstimateSnapshot;
  if(before.number!==557)return block('Estimate PDF metadata does not match #557. No changes were made.');
  const snapshot={...before,number:525};const pdf=await renderEstimatePdf(snapshot);
  const counter=await tx.estimateCounter.findUnique({where:{id:1}});
  // Email delivery is deliberately suppressed: the owner requested correction,
  // not another customer email. Previously delivered emails cannot be recalled.
  await tx.estimate.update({where:{number:557},data:{number:525,snapshot:json(snapshot),pdf:new Uint8Array(pdf),emailSuppressed:true}});
  await tx.estimateCounter.upsert({where:{id:1},create:{id:1,lastNumber:525},update:{lastNumber:525}});
  if(oldExport||await tx.quickBooksConnection.count({where:{id:1}})){const saved=await tx.estimate.findUniqueOrThrow({where:{number:525},select:{snapshot:true}});let error:string|null=null;try{validateSnapshot(snapshot);}catch(e){error=e instanceof Error?e.message:'Estimate needs confirmed pricing.';}const data={key:'ESTIMATE-525',number:525,snapshot:saved.snapshot as Prisma.InputJsonValue,hash:digest(JSON.stringify(saved.snapshot)),status:error?'REVIEW':'QUEUED',error};if(oldExport)await tx.quickBooksExport.update({where:{id:oldExport.id},data});else await tx.quickBooksExport.create({data:{...data,kind:'ESTIMATE'}});}
  const receipts=await tx.paymentReceipt.findMany({where:{bookingId:b.id}});
  for(const receipt of receipts){const saved=receipt.snapshot as unknown as EstimateSnapshot;if(saved.number!==557)continue;const revised={...saved,number:525};const bytes=await renderEstimatePdf(revised,false,{number:receiptNumber(receipt.id),amountPaidCents:receipt.amountPaidCents,paidDate:receipt.createdAt.toLocaleDateString('en-GB',{timeZone:'America/Cayman',day:'numeric',month:'short',year:'numeric'})});await tx.paymentReceipt.update({where:{id:receipt.id},data:{snapshot:json(revised),pdf:new Uint8Array(bytes)}});}
  await tx.bookingRevision.create({data:{bookingId:b.id,actorId:0,actorName:'CCC authorized estimate numbering correction',reason:'Owner requested Ric Hurlstone / Paragon Builders estimate #557 corrected to #525, then #526, #527 consecutively. Owner confirmed #557 has not appeared in QuickBooks. No customer email sent.',before:json({number:557,counter:counter?.lastNumber,snapshot:source.snapshot,pdfBase64:Buffer.from(source.pdf).toString('base64'),quickBooksExport:oldExport,receiptReferences:receipts.filter(r=>(r.snapshot as unknown as EstimateSnapshot).number===557).map(r=>({id:r.id,snapshot:r.snapshot,pdfBase64:Buffer.from(r.pdf).toString('base64')}))}),after:json({number:525,nextEstimateNumber:526,snapshot})}});
  return tx.estimateNumberRepair.update({where:{key:request.key},data:{status:'APPLIED',result:json({from:557,to:525,nextEstimateNumber:526,bookingId:b.id,reason:'Estimate and PDF corrected. Next estimate is #526. No email was sent.'})}});
 },{timeout:30000,maxWait:15000});
}
