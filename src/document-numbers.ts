// Historical website document keys are stored outside the new live sequence.
// Their original (or owner-supplied QuickBooks) number remains the display value.
export const documentNumber=(document:{number:number;legacyNumber?:number|null;numberPending?:boolean})=>document.legacyNumber??(document.numberPending?0:document.number);

import type {Prisma} from './generated/prisma/client.js';
export async function privateDocumentNumber(tx:Prisma.TransactionClient,kind:'ESTIMATE'|'INVOICE'){
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ccc-private-${kind}`}))`;
 if(kind==='INVOICE'){const current=await tx.finalInvoice.aggregate({_min:{number:true}});return Math.min(current._min.number??0,0)-1;}
 const [current,archived,jobs]=await Promise.all([tx.estimate.aggregate({_min:{number:true}}),tx.estimateArchive.aggregate({_min:{number:true}}),tx.quickBooksExport.aggregate({where:{kind:'ESTIMATE'},_min:{documentId:true}})]);return Math.min(current._min.number??0,archived._min.number??0,jobs._min.documentId??0,0)-1;
}
