import{Hono}from'hono';
import{load as parse}from'cheerio';
const day=(time:number)=>new Date(time-5*3600000).toISOString().slice(0,10);
const clean=(s:string)=>s.replace(/\s+/g,' ').trim();
function timestamp(s:string){const m=clean(s).match(/(\d{1,2}) ([A-Za-z]+) (\d{4}) (\d{1,2}):(\d{2}) (AM|PM)/i);if(!m)throw Error('Missing weather timestamp');const month=['january','february','march','april','may','june','july','august','september','october','november','december'].indexOf(m[2].toLowerCase());if(month<0)throw Error('Invalid month');return new Date(Date.UTC(+m[3],month,+m[1],+m[4]%12+(/pm/i.test(m[6])?12:0)+5,+m[5])).toISOString();}
function number(s:string){const n=Number.parseFloat(s);if(!Number.isFinite(n))throw Error('Missing weather value');return n;}
export function weatherSummary(forecastHtml:string,currentHtml:string,now=Date.now()){
 const $=parse(forecastHtml),station=parse(currentHtml),updatedAt=timestamp($('#forecastDate').text());
 if(day(Date.parse(updatedAt))!==day(now)||Date.parse(updatedAt)>now+15*60000)throw Error('Outdated forecast');
 const tomorrowDate=day(now+86400000),date=new Date(tomorrowDate+'T12:00:00Z'),label=date.toLocaleDateString('en-US',{month:'short',timeZone:'UTC'})+' '+String(date.getUTCDate()).padStart(2,'0');
 const card=$('#pill-weekly .items').filter((_,el)=>clean($(el).text()).includes(label)).first();
 if(!card.length)throw Error('Tomorrow forecast unavailable');
 const temps=card.find('.temp-unit-f');const high=number(temps.eq(0).text()),low=number(temps.eq(1).text());if(low>high||low<30||high>120)throw Error('Invalid forecast temperatures');
 const condition=card.find('i[title]').not('[title="Winds"],[title="Sea Conditions"]').first().attr('title')||'';
 if(!condition)throw Error('Missing forecast conditions');
 const wind=clean(card.find('[title="Winds"]').next('span').text()).replace(/(\d+(?:\.\d+)?)(?=\s*(?:to\s*\d+(?:\.\d+)?\s*)?knots)/g,n=>String(Math.round(+n*1.150779))).replace(/knots/g,'mph');
 let current:null|{time:string;temperature:number;windMph:number;humidity:number;station:string}=null;
 try{const time=timestamp(station('#cw-last-updated').text()),name=clean(station('#cw-station-select option[selected]').text());if(name!=='West Bay'||Math.abs(now-Date.parse(time))>3*3600000)throw Error('Station unavailable');const temperature=number(station('#cw-temperature').text()),humidity=number(station('#cw-humidity').text()),windMph=number(station('#cw-wind-speed').text())*1.150779;if(!/°\s*F/.test(station('#cw-temperature').text())||temperature<30||temperature>120||humidity<0||humidity>100||windMph<0||windMph>200)throw Error('Invalid observation');current={time,temperature,windMph:Math.round(windMph),humidity,station:name};}catch{/* Forecast remains available when station readings are unavailable. */}
 return{location:'Grand Cayman',area:'Grand Cayman · Cayman time',timezone:'America/Cayman',updatedAt,current,today:{high:number($('#pill-today .max-temp').text()),low:number($('#pill-today .min-temp').text()),condition:clean($('#pill-today .morning-thunderstorms').first().text())},tomorrow:{date:tomorrowDate,low,high,condition,wind},source:'Cayman Islands National Weather Service',sourceUrl:'https://www.weather.gov.ky/',stale:false};
}
let cached:ReturnType<typeof weatherSummary>|null=null,loaded=0,freshUntil=0,failedUntil=0,inflight:Promise<ReturnType<typeof weatherSummary>>|null=null;
async function load(){
 const pages=await Promise.all(['https://www.weather.gov.ky/','https://www.weather.gov.ky/current-weather'].map(async url=>{const response=await fetch(url,{headers:{'User-Agent':'CaymanCraneWeather/1.0 https://www.caymancrane.com'},signal:AbortSignal.timeout(8000)});if(!response.ok)throw Error('Weather provider unavailable');return response.text();}));
 const result=weatherSummary(pages[0],pages[1]);cached=result;loaded=Date.now();freshUntil=loaded+10*60000;return result;
}
export const weather=new Hono();
weather.get('/',async c=>{
 if(cached&&Date.now()<freshUntil&&cached.tomorrow.date===day(Date.now()+86400000))return c.json(cached);
 try{if(Date.now()<failedUntil)throw Error('Weather feed retry pause');inflight??=load().catch(e=>{failedUntil=Date.now()+60000;throw e;}).finally(()=>{inflight=null;});return c.json(await inflight);}catch{
 if(cached&&Date.now()-loaded<2*3600000&&cached.tomorrow.date===day(Date.now()+86400000))return c.json({...cached,stale:true});
 return c.json({error:'Weather is temporarily unavailable. Please try again shortly.'},503);
 }
});
