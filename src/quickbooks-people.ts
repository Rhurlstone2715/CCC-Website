import {emptyQuickBooksQuery,quickBooksReplyError} from './quickbooks-errors.js';
import {prisma} from './db.js';
import type {Prisma,QuickBooksExport,QuickBooksTicket} from './generated/prisma/client.js';
import {xml,parseXml,qbRequest,digest,customerName} from './quickbooks.js';
import {companyEmailDomain,companyNameKeys} from './companies.js';
import {numberingContext} from './quickbooks-numbering.js';
export type CustomerProfile={userId:number;name:string;email:string;phone:string|null;address:string|null;parentName:string|null;parentDisplay:string|null;domains:string[];department?:boolean};
type Match={id:string;fullName:string;parentId:string;editSequence:string;currencyId:string;currency:string;email:string;score:number;active:boolean};
const json=(s:unknown)=>JSON.parse(JSON.stringify(s)) as Prisma.InputJsonValue;
const key=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
export async function customerProfile(userId:number):Promise<CustomerProfile|null>{
 const u=await prisma.user.findUnique({where:{id:userId},include:{companyAccount:{include:{emailDomains:true}},subCompany:true}});if(!u?.emailVerifiedAt||u.role!=='CUSTOMER'||!u.quickBooksSyncReadyAt)return null;
 const company=u.companyAccount?.archivedAt?null:u.companyAccount,parentDisplay=company?(u.subCompany?`${company.name} — ${u.subCompany.name}`:company.name):null;
 const parentName=parentDisplay?customerName({company:parentDisplay,customerName:u.name,email:u.email} as any):null;
 const domains=company&&!u.subCompany?[...new Set([company.domain,...company.emailDomains.map(d=>d.domain)].map(d=>d?companyEmailDomain('staff@'+d):null).filter((d):d is string=>Boolean(d)))]:[];
 return{userId:u.id,name:u.name,email:u.email.toLowerCase(),phone:u.phone,address:u.billingAddress,parentName,parentDisplay,domains,department:Boolean(u.subCompany)};
}
export async function collectCustomers(){
 const config=await prisma.quickBooksConnection.findUnique({where:{id:1}});if(!config?.customerSyncAt)return;
 let cursor=0;for(;;){const users=await prisma.user.findMany({where:{id:{gt:cursor},role:'CUSTOMER',emailVerifiedAt:{not:null},quickBooksSyncReadyAt:{gte:config.customerSyncAt}},select:{id:true},orderBy:{id:'asc'},take:100});if(!users.length)break;cursor=users.at(-1)!.id;
 for(const u of users){const s=await customerProfile(u.id);if(!s)continue;const hash=digest(JSON.stringify(s)),k='CUSTOMER-'+u.id,old=await prisma.quickBooksExport.findUnique({where:{key:k}});if(old?.hash===hash){if(old.status==='WAITING_VERIFICATION')await prisma.quickBooksExport.update({where:{id:old.id},data:{status:'QUEUED',error:null}});continue;}
  if(old&&(old.snapshot as unknown as CustomerProfile).parentName!==s.parentName){await prisma.quickBooksExport.update({where:{id:old.id},data:{status:'REVIEW',error:'Verified company membership changed. Review the existing QuickBooks customer before moving it between companies.'}});continue;}
  await prisma.quickBooksExport.upsert({where:{key:k},create:{key:k,kind:'CUSTOMER',number:u.id,snapshot:json(s),hash},update:{snapshot:json(s),hash,status:'QUEUED',error:null}});
 }}
}
export const personName=(s:CustomerProfile)=>`${s.name.slice(0,26)} [${digest(s.email).slice(0,10)}]`;
function personDetails(s:CustomerProfile){const names=s.name.trim().split(/\s+/);return `<FirstName>${xml(names[0].slice(0,25))}</FirstName>${names.length>1?`<LastName>${xml(names.slice(1).join(' ').slice(0,25))}</LastName>`:''}${s.address?`<BillAddress><Addr1>${xml(s.address.slice(0,41))}</Addr1></BillAddress>`:''}${s.phone?`<Phone>${xml(s.phone.slice(0,21))}</Phone>`:''}<Email>${xml(s.email)}</Email><Contact>${xml(s.name.slice(0,41))}</Contact>`;}
function currency(ticket:QuickBooksTicket){return ticket.kydCurrencyId?`<CurrencyRef><ListID>${xml(ticket.kydCurrencyId)}</ListID></CurrencyRef>`:'';}
const mode=(job:QuickBooksExport,ticket:QuickBooksTicket,s:CustomerProfile)=>['pick','customer'].includes(ticket.phase)?(s.parentName&&!job.parentListId?'profile-company':'profile-person'):ticket.phase;
async function checked(job:QuickBooksExport){const s=await customerProfile(job.number);if(!s){await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'WAITING_VERIFICATION',error:'Waiting for the customer to confirm the current email address.'}});throw Error('Waiting for customer email verification.');}if(digest(JSON.stringify(s))!==job.hash)throw Error('Customer details or email verification changed. Wait for verification or review this customer before syncing.');return s;}
export function profileAddXml(s:CustomerProfile,ticket:QuickBooksTicket,taxCode:string,parentId?:string){return qbRequest(`<CustomerAddRq><CustomerAdd><Name>${xml(personName(s))}</Name>${parentId?`<ParentRef><ListID>${xml(parentId)}</ListID></ParentRef>`:''}${s.parentDisplay?`<CompanyName>${xml(s.parentDisplay.slice(0,41))}</CompanyName>`:''}${personDetails(s)}<SalesTaxCodeRef><FullName>${xml(taxCode)}</FullName></SalesTaxCodeRef><AccountNumber>CCC-USER-${s.userId}</AccountNumber>${currency(ticket)}</CustomerAdd></CustomerAddRq>`);}
export async function profileRequest(job:QuickBooksExport,ticket:QuickBooksTicket,taxCode:string){
 const s=await checked(job),phase=mode(job,ticket,s),c=numberingContext(ticket) as any;
 if(phase==='profile-company-add')return qbRequest(`<CustomerAddRq><CustomerAdd><Name>${xml(s.parentName)}</Name><CompanyName>${xml(s.parentDisplay!.slice(0,41))}</CompanyName><SalesTaxCodeRef><FullName>${xml(taxCode)}</FullName></SalesTaxCodeRef>${currency(ticket)}</CustomerAdd></CustomerAddRq>`);
 if(phase==='profile-person-add')return profileAddXml(s,ticket,taxCode,job.parentListId||undefined);
 if(phase==='profile-person-mod')return qbRequest(`<CustomerModRq><CustomerMod><ListID>${xml(c.match.id)}</ListID><EditSequence>${xml(c.match.editSequence)}</EditSequence>${personDetails(s)}</CustomerMod></CustomerModRq>`);
 if(phase==='profile-person'&&job.txnId)return qbRequest(`<CustomerQueryRq><ListID>${xml(job.txnId)}</ListID></CustomerQueryRq>`);
 return qbRequest(`<CustomerQueryRq iterator="${c.profileIterator?'Continue':'Start'}"${c.profileIterator?` iteratorID="${xml(c.profileIterator)}"`:''}><MaxReturned>100</MaxReturned><ActiveStatus>All</ActiveStatus>${['ListID','FullName','Name','CompanyName','Email','Phone','ParentRef','EditSequence','CurrencyRef','IsActive','AccountNumber'].map(n=>`<IncludeRetElement>${n}</IncludeRetElement>`).join('')}</CustomerQueryRq>`);
}
export function profileMatch($:ReturnType<typeof parseXml>,el:any,s:CustomerProfile,parentId:string|null,company:boolean):Match|null{
 const e=$(el),id=e.children('ListID').text(),fullName=e.children('FullName').text(),parent=e.find('ParentRef ListID').text(),email=e.children('Email').text().trim().toLowerCase();if(!id||!fullName)return null;let score=0;
 if(company){if(parent&&!s.department)return null;const normalized=new Set(companyNameKeys(s.parentDisplay||''));const fullMatch=companyNameKeys(fullName).some(k=>normalized.has(k)),companyMatch=companyNameKeys(e.children('CompanyName').text()).some(k=>normalized.has(k));score=fullName.toLowerCase()===s.parentName?.toLowerCase()?4:fullMatch?3:companyMatch?2:s.domains.includes(companyEmailDomain(email)||'')?1:0;}
 else{if(parent!==(parentId||''))return null;const expected=(parentId?fullName.split(':').at(-1):fullName)||'';score=e.children('AccountNumber').text()===`CCC-USER-${s.userId}`?5:email===s.email?4:!email&&key(expected)===key(personName(s))?3:!email&&key(expected)===key(s.name)&&s.phone&&s.phone.replace(/\D/g,'').length>=7&&e.children('Phone').text().replace(/\D/g,'')===s.phone.replace(/\D/g,'')?2:0;}
 return score?{id,fullName,parentId:parent,editSequence:e.children('EditSequence').text(),currencyId:e.find('CurrencyRef ListID').text(),currency:e.find('CurrencyRef FullName').text(),email,score,active:e.children('IsActive').text()!=='false'}:null;
}
function checkCurrency(m:Match,ticket:QuickBooksTicket){if(!m.active||(ticket.kydCurrencyId?m.currencyId!==ticket.kydCurrencyId:Boolean(m.currency&&!/^(KYD|Cayman Islands Dollars?)$/i.test(m.currency.trim()))))throw Error('The matched QuickBooks customer is inactive or is not in KYD. Review the match; no duplicate will be created.');}
export async function profileResponse(job:QuickBooksExport,ticket:QuickBooksTicket,raw:string){
 const s=await checked(job),phase=mode(job,ticket,s),$=parseXml(raw),rs=$('QBXMLMsgsRs').children().first(),code=rs.attr('statusCode'),c=numberingContext(ticket) as any;
 if(code!=='0'&&!(['profile-company','profile-person'].includes(phase)&&emptyQuickBooksQuery(code,$('CustomerRet').length)))throw Error(quickBooksReplyError('customer synchronization',code,rs.attr('statusMessage')));
 const rets=$('CustomerRet');let next='pick',context:any={...c,profileIterator:undefined,matches:undefined,match:undefined};
 if(['profile-company','profile-person'].includes(phase)){
  const company=phase==='profile-company';const candidates=[...(c.matches||[]),...rets.map((_,e)=>profileMatch($,e,s,job.parentListId,company)).toArray().filter(Boolean)] as Match[];
  // A stored ListID is an established website identity, not a new fuzzy match.
  if(!company&&job.txnId){const e=rets.first();if(rets.length!==1||e.children('ListID').text()!==job.txnId||e.find('ParentRef ListID').text()!==(job.parentListId||''))throw Error('The linked QuickBooks customer or company changed. Review it before updating.');candidates.splice(0,candidates.length,{id:job.txnId,fullName:e.children('FullName').text(),parentId:e.find('ParentRef ListID').text(),editSequence:e.children('EditSequence').text(),currencyId:e.find('CurrencyRef ListID').text(),currency:e.find('CurrencyRef FullName').text(),email:e.children('Email').text(),score:10,active:e.children('IsActive').text()!=='false'});}
  const maximum=Math.max(0,...candidates.map(m=>m.score));const best=[...new Map(candidates.filter(m=>m.score===maximum).map(m=>[m.id,m])).values()].slice(0,3);
  const remaining=Number(rs.attr('iteratorRemainingCount')||0);if(!Number.isSafeInteger(remaining)||remaining<0)throw Error('QuickBooks returned invalid customer pagination.');if(remaining>0){const iterator=rs.attr('iteratorID');if(!iterator||iterator.length>255)throw Error('Customer matching pagination is incomplete.');next=phase;context={...context,profileIterator:iterator,matches:best};}
  else if(best.length>1)throw Error('More than one QuickBooks customer matches this company/email. Review the matches; no duplicate customer will be created.');
  else if(best.length){const match=best[0];checkCurrency(match,ticket);if(company){await prisma.quickBooksExport.update({where:{id:job.id},data:{parentListId:match.id}});next='profile-person';}else{if(!match.editSequence)throw Error('QuickBooks did not return the customer edit sequence.');await prisma.quickBooksExport.update({where:{id:job.id},data:{txnId:match.id,editSequence:match.editSequence}});next='profile-person-mod';context.match=match;}}
  else next=company?'profile-company-add':'profile-person-add';
 }else if(phase==='profile-company-add'){
  const e=rets.first();if(rets.length!==1||!e.children('ListID').text()||(e.children('Name').text()||e.children('FullName').text()).toLowerCase()!==s.parentName!.toLowerCase())throw Error('QuickBooks did not confirm the new company customer. Retry to look it up safely.');
  checkCurrency({id:e.children('ListID').text(),fullName:e.children('FullName').text(),parentId:'',editSequence:e.children('EditSequence').text(),currencyId:e.find('CurrencyRef ListID').text(),currency:e.find('CurrencyRef FullName').text(),email:'',score:1,active:e.children('IsActive').text()!=='false'},ticket);await prisma.quickBooksExport.update({where:{id:job.id},data:{parentListId:e.children('ListID').text()}});next='profile-person';
 }else{
  const e=rets.first();if(rets.length!==1||!e.children('ListID').text()||e.find('ParentRef ListID').text()!==(job.parentListId||'')||e.children('Email').text().trim().toLowerCase()!==s.email)throw Error('QuickBooks did not confirm this verified customer under the expected company.');
  checkCurrency({id:e.children('ListID').text(),fullName:e.children('FullName').text(),parentId:job.parentListId||'',editSequence:e.children('EditSequence').text(),currencyId:e.find('CurrencyRef ListID').text(),currency:e.find('CurrencyRef FullName').text(),email:s.email,score:1,active:e.children('IsActive').text()!=='false'},ticket);await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'SYNCED',txnId:e.children('ListID').text(),editSequence:e.children('EditSequence').text(),exportedAt:new Date(),error:null}});
 }
 await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase:next,context:json(context),...(next==='pick'?{jobId:null,customerId:null}:{})}});return next==='pick';
}
export async function billingCustomerId(s:{email:string;company:string|null}){
 const u=await prisma.user.findUnique({where:{email:s.email.toLowerCase()},select:{id:true,emailVerifiedAt:true}});if(!u?.emailVerifiedAt)return null;
 const job=await prisma.quickBooksExport.findUnique({where:{key:'CUSTOMER-'+u.id}});if(job?.status!=='SYNCED')return null;const p=job.snapshot as unknown as CustomerProfile;
 if(s.company){if(!p.parentDisplay||!companyNameKeys(s.company).some(k=>companyNameKeys(p.parentDisplay!).includes(k)))return null;return job.parentListId;}
 return !p.parentDisplay?job.txnId:null;
}
