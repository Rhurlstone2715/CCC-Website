import {prisma} from './db.js';
export async function markCustomerForQuickBooks(userId:number){const u=await prisma.user.findUnique({where:{id:userId},select:{role:true,emailVerifiedAt:true}});if(u?.role==='CUSTOMER')await prisma.user.update({where:{id:userId},data:{quickBooksSyncReadyAt:u.emailVerifiedAt?new Date():null}});}
