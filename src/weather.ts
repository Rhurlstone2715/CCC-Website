import{Hono}from'hono';
const day=(time:number)=>new Date(time-5*3600000).toISOString().slice(0,10);
type Row={time:string;data:{instant:{details:{air_temperature:number;wind_speed:number;relative_humidity:number}};next_1_hours?:{summary:{symbol_code:string}};next_6_hours?:{summary:{symbol_code:string}}}};
export function weatherSummary(raw:any,now=Date.now()){
 const rows=raw?.properties?.timeseries as Row[];if(!Array.isArray(rows)||!rows.length)throw Error('Weather data unavailable');
 const valid=rows.filter(r=>Number.isFinite(Date.parse(r.time))&&Number.isFinite(r.data?.instant?.details?.air_temperature));
 const current=valid.reduce<Row|null>((best,r)=>Math.abs(Date.parse(r.time)-now)<Math.abs(Date.parse(best?.time||'')-now)||!best?r:best,null);
 if(!current||Math.abs(Date.parse(current.time)-now)>3*3600000)throw Error('Current weather unavailable');
 const tomorrowDate=day(now+86400000),tomorrow=valid.filter(r=>day(Date.parse(r.time))===tomorrowDate);
 if(tomorrow.length<4)throw Error('Tomorrow forecast unavailable');
 const symbol=(r:Row)=>r.data.next_1_hours?.summary.symbol_code||r.data.next_6_hours?.summary.symbol_code||'unknown';
 const midday=tomorrow.reduce((a,b)=>Math.abs(new Date(b.time).getUTCHours()-17)<Math.abs(new Date(a.time).getUTCHours()-17)?b:a);
 return{location:'Grand Cayman',area:'George Town area',timezone:'America/Cayman',updatedAt:raw.properties.meta.updated_at,current:{time:current.time,temperature:current.data.instant.details.air_temperature,windKph:Math.round(current.data.instant.details.wind_speed*3.6),humidity:current.data.instant.details.relative_humidity,symbol:symbol(current)},tomorrow:{date:tomorrowDate,low:Math.min(...tomorrow.map(r=>r.data.instant.details.air_temperature)),high:Math.max(...tomorrow.map(r=>r.data.instant.details.air_temperature)),symbol:symbol(midday)},source:'MET Norway',sourceUrl:'https://www.met.no/en',stale:false};
}
let cached:ReturnType<typeof weatherSummary>|null=null,loaded=0,freshUntil=0,failedUntil=0,inflight:Promise<ReturnType<typeof weatherSummary>>|null=null;
async function load(){
 const response=await fetch('https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=19.2866&lon=-81.3744',{headers:{'User-Agent':'CaymanCraneWeather/1.0 https://www.caymancrane.com (caymancrane@gmail.com)'},signal:AbortSignal.timeout(8000)});
 if(!response.ok)throw Error('Weather provider unavailable');const result=weatherSummary(await response.json());cached=result;loaded=Date.now();const expires=Date.parse(response.headers.get('expires')||'');freshUntil=Math.max(loaded+15*60000,Number.isFinite(expires)?expires:0);return result;
}
export const weather=new Hono();
weather.get('/',async c=>{
 if(cached&&Date.now()<freshUntil&&cached.tomorrow.date===day(Date.now()+86400000))return c.json(cached);
 try{if(Date.now()<failedUntil)throw Error('Weather feed retry pause');inflight??=load().catch(e=>{failedUntil=Date.now()+60000;throw e;}).finally(()=>{inflight=null;});return c.json(await inflight);}catch{
 if(cached&&Date.now()-loaded<2*3600000&&cached.tomorrow.date===day(Date.now()+86400000))return c.json({...cached,stale:true});
 return c.json({error:'Weather is temporarily unavailable. Please try again shortly.'},503);
 }
});
