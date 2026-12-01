import{readFileSync}from'node:fs';import{runInNewContext}from'node:vm';
import{createHash}from'node:crypto';import{prisma}from'./db.js';import type{Prisma}from'./generated/prisma/client.js';
const scope={window:{}};runInNewContext(readFileSync(new URL('../public/catalog-layout.js',import.meta.url),'utf8'),scope,{timeout:1000});
export const reportCategories=new Map<string,string>(((scope.window as any).CCC_BROWSE.categories as {id:string;name:string}[]).map(c=>[c.id,c.name]));
export const trafficDay=(now=Date.now())=>new Date(now-5*3600000).toISOString().slice(0,10);
export const TRAFFIC_EVENTS=['page','phone','whatsapp','email','checkout','equipment'] as const;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9-]{20,80}$/.test(v);
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const sources=['direct','google','bing','facebook','instagram','other'];
export function cleanTrafficEvent(body:any){
 if(!body||!TRAFFIC_EVENTS.includes(body.event)||!id(body.visitor)||!id(body.session)||!id(body.id))return null;
 if(body.event==='equipment'&&(typeof body.product!=='string'||! /^[a-zA-Z0-9_-]{1,80}$/.test(body.product)))return null;
 let page=typeof body.page==='string'?body.page:'';
 if(page.length>140||! /^(\/rentals(?:\?category=[a-z-]{1,50})?|\/equipment\/[a-zA-Z0-9_-]{1,80}|\/account(?:\/profile|\/forgot)?|\/privacy)$/.test(page))return null;
 if(page.startsWith('/rentals?category=')&&!reportCategories.has(page.split('=')[1]))page='/rentals';
 return{event:body.event as typeof TRAFFIC_EVENTS[number],visitor:body.visitor,session:body.session,id:body.id,page,product:body.event==='equipment'?body.product as string:undefined,source:sources.includes(body.source)?body.source:'direct',screen:body.screen==='mobile'?'mobile':'desktop'};
}
async function increment(tx:Prisma.TransactionClient,day:string,key:string){await tx.trafficMetric.upsert({where:{day_key:{day,key}},create:{day,key,count:1},update:{count:{increment:1}}});}
let cleanedDay='';
export async function recordTraffic(event:NonNullable<ReturnType<typeof cleanTrafficEvent>>){
 const day=trafficDay();
 await prisma.$transaction(async tx=>{
  const fresh=await tx.trafficSeen.createMany({data:{day,kind:'event',hash:hash(event.id)},skipDuplicates:true});if(!fresh.count)return;
  const keys:string[]=[];
  if(event.event==='page'){
   const visitor=await tx.trafficSeen.createMany({data:{day,kind:'visitor',hash:hash(day+':'+event.visitor)},skipDuplicates:true});
   const session=await tx.trafficSeen.createMany({data:{day,kind:'session',hash:hash(day+':'+event.session)},skipDuplicates:true});
   if(visitor.count)keys.push('visitors');if(session.count)keys.push('visits','source:'+event.source,'screen:'+event.screen);
   keys.push('views','page:'+event.page);
  }else{keys.push('action:'+event.event);if(event.event==='equipment'&&event.product)keys.push('equipment:'+event.product);}
  for(const key of keys.sort())await increment(tx,day,key);
 });
 if(cleanedDay!==day){cleanedDay=day;void prisma.trafficSeen.deleteMany({where:{day:{lt:trafficDay(Date.now()-35*86400000)}}}).catch(()=>{cleanedDay='';});}
}
export async function recordWebBooking(){try{await prisma.$transaction(tx=>increment(tx,trafficDay(),'booking:web'),{timeout:1500,maxWait:1500});}catch{console.error('Website booking report counter unavailable.');}}
export function reportRange(from?:string,to?:string,now=Date.now()){
 const today=trafficDay(now),end=to||today,start=from||trafficDay(now-29*86400000);
 const valid=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
 if(!valid(start)||!valid(end)||start>end||end>today||(Date.parse(end)-Date.parse(start))/86400000>365)return null;
 return{from:start,to:end,start:new Date(start+'T00:00:00-05:00'),end:new Date(Date.parse(end+'T00:00:00-05:00')+86400000)};
}
