import {companyAllowsEmail,companyNameKey,subCompanyIssue} from './companies.js';
import type {Prisma} from './generated/prisma/client.js';
type RecipientBooking={customerEmail:string;customerName:string;companyAccountId:number|null;subCompanyId:number|null;documentRecipientEmail?:string|null};
export class InvalidDocumentRecipient extends Error{}
export async function documentRecipients(tx:Pick<Prisma.TransactionClient,'user'>,b:RecipientBooking){
 const choices=[{email:b.customerEmail.toLowerCase(),name:b.customerName}];
 if(b.companyAccountId){const members=await tx.user.findMany({where:{role:'CUSTOMER',emailVerifiedAt:{not:null},companyAccountId:b.companyAccountId,subCompanyId:b.subCompanyId,companyAccount:{archivedAt:null}},orderBy:[{name:'asc'},{id:'asc'}],include:{companyAccount:{include:{emailDomains:true,subCompanies:true}}}});choices.push(...members.filter(m=>m.companyAccount&&companyAllowsEmail(m.companyAccount,m.email)&&!subCompanyIssue(m.companyAccount,m.email,m.subCompanyId)&&companyNameKey(m.company||'')===m.companyAccount.nameKey).map(m=>({name:m.name,email:m.email.toLowerCase()})));}
 return [...new Map(choices.map(c=>[c.email,c])).values()];
}
export async function documentRecipient(tx:Pick<Prisma.TransactionClient,'user'>,b:RecipientBooking,requested?:string){
 const email=(requested||b.documentRecipientEmail||b.customerEmail).trim().toLowerCase();
 if(email.length>254||!/^\S+@\S+\.\S+$/.test(email)||!(await documentRecipients(tx,b)).some(c=>c.email===email))throw new InvalidDocumentRecipient('Choose the booking customer or a verified contact from the same company and department.');
 return email;
}
