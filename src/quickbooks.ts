import {rowRewardPercent} from './quickbooks-reward-definitions.js';
import{createHash,randomBytes,randomUUID}from'node:crypto';
import{load}from'cheerio';
import{prisma}from'./db.js';
import type{EstimateSnapshot}from'./estimates.js';
import type{QuickBooksExport,Prisma}from'./generated/prisma/client.js';
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const xml=(s:unknown)=>String(s??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
export function parseXml(s:string){if(/<!DOCTYPE|<!ENTITY/i.test(s)||s.length>512000)throw Error('Invalid XML');return load(s,{xmlMode:true});}
export function local($:ReturnType<typeof parseXml>,name:string){return $('*').filter((_,el)=>el.type==='tag'&&el.name.split(':').pop()===name);}
export const qbRequest=(request:string)=>`<?xml version="1.0"?><?qbxml version="13.0"?><QBXML><QBXMLMsgsRq onError="stopOnError">${request}</QBXMLMsgsRq></QBXML>`;
export function customerName(s:EstimateSnapshot){const company=s.company?.trim();return company&&company.length<=41?company:`${(company||s.customerName).slice(0,26)} [${digest(company?.toLowerCase()||s.email.toLowerCase()).slice(0,10)}]`;}
export function validateSnapshot(s:EstimateSnapshot){
 if(s.totalCents===null||!Number.isSafeInteger(s.totalCents)||s.totalCents<0||!s.rows.length||!s.email)throw Error('Document needs confirmed prices and customer details.');
 const cents=s.rows.map(r=>{if(!r.total.trim())return 0;const v=r.total.replace(/,/g,'');if(!/^-?\d+(\.\d{1,2})?$/.test(v))throw Error('Document contains unconfirmed prices.');const amount=Math.round(Number(v)*100);if(!Number.isSafeInteger(amount)||Math.abs(amount)>1_000_000_000_00)throw Error('Line amount exceeds supported limits.');return amount;});
 if(cents.reduce((a,b)=>a+b,0)!==s.totalCents)throw Error('Document rows do not match its total. Review charges before syncing.');
 return cents;
}
export const documentMarker=(job:{key:string;externalGuid?:string|null})=>job.externalGuid?'DOC-'+job.externalGuid:job.key;
export function documentXml(job:Pick<QuickBooksExport,'kind'|'number'|'snapshot'|'key'>&{externalGuid?:string|null},customerId:string,item:string,taxCode:string,rewards:Record<number,string>={}){
 const s=job.snapshot as unknown as EstimateSnapshot,amounts=validateSnapshot(s),kind=job.kind==='ESTIMATE'?'Estimate':'Invoice';
 const match=/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(s.date),month=match?['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(match[2]):-1;
 if(!match||month<0)throw Error('Invalid document date');const date=`${match[3]}-${String(month+1).padStart(2,'0')}-${String(Number(match[1])).padStart(2,'0')}`;
 if(new Date(date+'T12:00:00Z').toISOString().slice(0,10)!==date)throw Error('Invalid document date');
 const lines=s.rows.map((r,i)=>{if(!amounts[i]&&(i!==0||amounts.some(Boolean)))return '';const desc=[r.item,r.description,r.qty?`Quantity/duration: ${r.qty}`:'',r.rate?`Original rate: KYD ${r.rate}`:''].filter(Boolean).join(' — ').slice(0,4000);const percent=r.item==='Loyalty'?rowRewardPercent(r.description):undefined;const reward=percent?rewards[percent]:undefined;if(reward)return `<${kind}LineAdd><ItemRef><ListID>${xml(reward)}</ListID></ItemRef><Desc>${xml(desc)}</Desc><Amount>${(amounts[i]/100).toFixed(2)}</Amount><SalesTaxCodeRef><FullName>${xml(taxCode)}</FullName></SalesTaxCodeRef></${kind}LineAdd>`;return `<${kind}LineAdd><ItemRef><FullName>${xml(item)}</FullName></ItemRef><Desc>${xml(desc)}</Desc><Quantity>1</Quantity><Rate>${(amounts[i]/100).toFixed(2)}</Rate><SalesTaxCodeRef><FullName>${xml(taxCode)}</FullName></SalesTaxCodeRef></${kind}LineAdd>`;}).join('');
 return qbRequest(`<${kind}AddRq requestID="${xml(job.key)}"><${kind}Add><CustomerRef><ListID>${xml(customerId)}</ListID></CustomerRef><TxnDate>${date}</TxnDate>${job.externalGuid?'':`<RefNumber>${job.number}</RefNumber>`}<Memo>${xml(`CCC website ${documentMarker(job)} · ${s.bookingRef} · KYD`)}</Memo>${job.externalGuid?`<ExternalGUID>${xml(job.externalGuid)}</ExternalGUID>`:''}${lines}</${kind}Add></${kind}AddRq>`);
}
export async function collectDocuments(since:Date){
 for(const kind of ['ESTIMATE','INVOICE']as const){let cursor=0;for(;;){
 const select={number:true,snapshot:true,totalCents:true}as const;
 const docs=kind==='ESTIMATE'?await prisma.estimate.findMany({where:{numberPending:false,legacyNumber:null,booking:{quickBooksExcluded:false},createdAt:{gte:since},number:{gt:cursor}},orderBy:{number:'asc'},take:100,select}):await prisma.finalInvoice.findMany({where:{numberPending:false,legacyNumber:null,booking:{quickBooksExcluded:false},createdAt:{gte:since},supersededAt:null,number:{gt:cursor}},orderBy:{number:'asc'},take:100,select});
 if(!docs.length)break;cursor=docs.at(-1)!.number;for(const d of docs){
  const key=`${kind}-${d.number}`,hash=digest(JSON.stringify(d.snapshot)),old=await prisma.quickBooksExport.findUnique({where:{key}});if(old?.hash===hash)continue;
  if(old){await prisma.quickBooksExport.update({where:{key},data:{status:'REVIEW',error:'Website document changed. Review the existing QuickBooks transaction before making adjustments.'}});continue;}
  let error:string|null=null;try{validateSnapshot(d.snapshot as unknown as EstimateSnapshot);}catch(e){error=(e as Error).message;}
  await prisma.quickBooksExport.upsert({where:{key},create:{key,kind,number:d.number,snapshot:d.snapshot as Prisma.InputJsonValue,hash,status:error?'REVIEW':'QUEUED',error},update:{}});
 }}}
}
export const ownerId='{DCB3023A-B18B-4BA7-9C8D-5C2D8A5607BD}',fileId='{B11332CD-CB2E-448D-B943-70ABBC27D9A5}';
export function qwc(base:string,username:string){if(!/^https:\/\//.test(base))throw Error('HTTPS required');return `<?xml version="1.0"?><QBWCXML><AppName>Cayman Crane Website</AppName><AppDisplayName>Cayman Crane Website</AppDisplayName><AppUniqueName>Cayman Crane Website</AppUniqueName><AppID></AppID><AppURL>${xml(base)}/api/quickbooks</AppURL><AppDescription>Website estimates, invoices and enabled admin-confirmed KYD payments.</AppDescription><AppSupport>${xml(base)}/admin/quickbooks</AppSupport><UserName>${xml(username)}</UserName><OwnerID>${ownerId}</OwnerID><FileID>${fileId}</FileID><QBType>QBFS</QBType><Scheduler><RunEveryNMinutes>15</RunEveryNMinutes></Scheduler><IsReadOnly>false</IsReadOnly><PersonalDataPref>pdpRequired</PersonalDataPref></QBWCXML>`;}
export function credential(){return{username:'ccc-'+randomUUID(),password:randomBytes(32).toString('base64url')};}
