import {emptyQuickBooksQuery,quickBooksReplyError} from './quickbooks-errors.js';
import {prisma} from './db.js';
import {digest,xml,qbRequest,parseXml} from './quickbooks.js';
import type {Prisma,QuickBooksExport,QuickBooksTicket} from './generated/prisma/client.js';
import {numberingContext} from './quickbooks-numbering.js';
type LoyaltyItem={name:string;tier:string;percent:number};
export {loyaltyItems,rowRewardPercent} from './quickbooks-reward-definitions.js';
import {loyaltyItems} from './quickbooks-reward-definitions.js';
export async function collectLoyaltyItems(){const config=await prisma.quickBooksConnection.findUnique({where:{id:1}});if(!config?.loyaltySync)return;for(const s of loyaltyItems)await prisma.quickBooksExport.upsert({where:{key:'LOYALTY-'+s.percent},create:{key:'LOYALTY-'+s.percent,kind:'LOYALTY',number:s.percent,snapshot:s as unknown as Prisma.InputJsonValue,hash:digest(JSON.stringify(s))},update:{}});}
export function loyaltyRequest(job:QuickBooksExport,ticket:QuickBooksTicket,taxCode:string){
 const s=job.snapshot as unknown as LoyaltyItem;if(ticket.phase==='loyalty-add'){
  const accountId=numberingContext(ticket).incomeAccountId;if(!accountId)throw Error('The configured Service item must have an income account before reward discount items can be created.');
  return qbRequest(`<ItemDiscountAddRq><ItemDiscountAdd><Name>${xml(s.name)}</Name><IsActive>true</IsActive><ItemDesc>${xml(`${s.tier} customer rewards — ${s.percent}%. Website supplies the exact approved discount amount.`)}</ItemDesc><SalesTaxCodeRef><FullName>${xml(taxCode)}</FullName></SalesTaxCodeRef><DiscountRatePercent>${s.percent}</DiscountRatePercent><AccountRef><ListID>${xml(accountId)}</ListID></AccountRef></ItemDiscountAdd></ItemDiscountAddRq>`);
 }
 return qbRequest(`<ItemDiscountQueryRq><FullName>${xml(s.name)}</FullName></ItemDiscountQueryRq>`);
}
export async function loyaltyResponse(job:QuickBooksExport,ticket:QuickBooksTicket,raw:string){
 const s=job.snapshot as unknown as LoyaltyItem,$=parseXml(raw),rs=$('QBXMLMsgsRs').children().first(),code=rs.attr('statusCode');if(code!=='0'&&!(ticket.phase!=='loyalty-add'&&emptyQuickBooksQuery(code,$('ItemDiscountRet').length)))throw Error(quickBooksReplyError(`${s.tier} reward item`,code,rs.attr('statusMessage')));
 const ret=$('ItemDiscountRet');let phase='pick';if(!ret.length&&ticket.phase!=='loyalty-add')phase='loyalty-add';else{
  const item=ret.first(),account=numberingContext(ticket).incomeAccountId;
  if(ret.length!==1||!item.children('ListID').text()||item.children('FullName').text()!==s.name||item.children('IsActive').text()==='false'||Number(item.children('DiscountRatePercent').text())!==s.percent||!account||item.find('AccountRef ListID').text()!==account)throw Error('An existing reward item has a different definition or income account. Review it; no duplicate or overwrite was made.');
  await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'SYNCED',txnId:item.children('ListID').text(),editSequence:item.children('EditSequence').text(),exportedAt:new Date(),error:null}});
 }
 await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase,...(phase==='pick'?{jobId:null,customerId:null}:{})}});return phase==='pick';
}
export async function rewardItemIds(){const jobs=await prisma.quickBooksExport.findMany({where:{kind:'LOYALTY',status:'SYNCED',txnId:{not:null}},select:{number:true,txnId:true}});return Object.fromEntries(jobs.map(j=>[j.number,j.txnId!]));}
