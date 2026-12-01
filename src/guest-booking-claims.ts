import type{Prisma}from'./generated/prisma/client.js';
import{companyAllowsEmail,companyNameKey,subCompanyIssue}from'./companies.js';
import{lockInventory}from'./availability.js';
// Verified mailbox owners acquire unlinked admin records, never copied points credits.
export async function claimGuestBookings(tx:Prisma.TransactionClient,userId:number){
 await lockInventory(tx);
 const user=await tx.user.findUnique({where:{id:userId},include:{companyAccount:{include:{emailDomains:true,subCompanies:true}}}});
 if(!user||user.role!=='CUSTOMER'||!user.emailVerifiedAt)return 0;
 const company=user.companyAccount,valid=company&&companyAllowsEmail(company,user.email)&&!subCompanyIssue(company,user.email,user.subCompanyId)&&companyNameKey(user.company||'')===company.nameKey;
 const result=await tx.booking.updateMany({where:{OR:[{userId:null},...(valid?[{userId:user.id}]:[])],adminEditedAt:{not:null},customerEmail:{equals:user.email,mode:'insensitive'},companyAccountId:null},data:{userId:user.id,...(valid?{companyAccountId:company!.id,subCompanyId:user.subCompanyId}:{})}});
 return result.count;
}
