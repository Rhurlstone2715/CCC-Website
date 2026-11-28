import{Hono}from'hono';
import{bodyLimit}from'hono/body-limit';
import{type AppEnv,currentUser,requireAdmin}from'../auth.js';
import{clientIp,createLimiter}from'../ratelimit.js';
import{assistantAnswer,assistantAvailability,recordAssistantMetric,assistantDay}from'../rental-assistant.js';
import{prisma}from'../db.js';
import{AdminPage,pendingCount}from'../views/admin-page.js';
export const rentalAssistant=new Hono<AppEnv>();
const chatLimit=createLimiter(60,10*60000),eventLimit=createLimiter(80,10*60000);
rentalAssistant.use('*',bodyLimit({maxSize:12000,onError:c=>c.json({error:'Message is too long. Please use a short question.'},413)}));
rentalAssistant.post('/message',async c=>{
 if(chatLimit(clientIp(c)))return c.json({error:'Please pause before sending more questions, or contact CCC directly.'},429);
 const body=await c.req.json().catch(()=>null);if(!body||typeof body.message!=='string'||!body.message.trim()||body.message.length>1200)return c.json({error:'Enter a question of 1–1,200 characters.'},400);
 const reply=await assistantAnswer(c,body.message.trim(),typeof body.productId==='string'?body.productId.slice(0,100):undefined);
 await recordAssistantMetric('intent:'+reply.intent);for(const p of reply.cards?.slice(0,1)||[])await recordAssistantMetric('product:'+p.id);
 return c.json(reply);
});
rentalAssistant.post('/availability',async c=>{
 if(chatLimit(clientIp(c)))return c.json({error:'Please pause before checking more dates, or call CCC.'},429);
 const body=await c.req.json().catch(()=>null);if(!body||typeof body!=='object')return c.json({error:'Choose equipment and rental dates.'},400);
 try{const reply=await assistantAvailability(body);await recordAssistantMetric('intent:availability-check');return c.json(reply);}catch(e){if(e instanceof Error&&/Choose|This item|Hourly/.test(e.message))return c.json({error:e.message},400);throw e;}
});
rentalAssistant.post('/event',async c=>{
 if(eventLimit(clientIp(c)))return c.json({ok:true});const body=await c.req.json().catch(()=>null),event=body?.event;
 if(!['opened','booking','whatsapp','phone'].includes(event))return c.json({error:'Unknown assistant action.'},400);
 await recordAssistantMetric('action:'+event);return c.json({ok:true});
});
export const adminAssistant=new Hono<AppEnv>();
adminAssistant.use('*',requireAdmin);
adminAssistant.get('/',async c=>{
 const cutoff=assistantDay(Date.now()-29*86400000),rows=await prisma.assistantMetric.findMany({where:{day:{gte:cutoff}},orderBy:{count:'desc'}}),totals=new Map<string,number>();for(const r of rows)totals.set(r.key,(totals.get(r.key)||0)+r.count);
 const sum=(key:string)=>totals.get(key)||0,products=await prisma.product.findMany({where:{id:{in:[...totals.keys()].filter(k=>k.startsWith('product:')).map(k=>k.slice(8))}},select:{id:true,name:true}}),names=new Map(products.map(p=>[p.id,p.name]));
 const topics=[...totals].filter(([k])=>k.startsWith('intent:')).sort((a,b)=>b[1]-a[1]),popular=[...totals].filter(([k])=>k.startsWith('product:')).sort((a,b)=>b[1]-a[1]).slice(0,15);
 return c.html(<AdminPage title="Rental assistant insights" user={(await currentUser(c))!} pending={await pendingCount()} active="assistant"><div class="page-head"><h1>Rental assistant insights</h1><p class="lede">Last 30 Cayman calendar days. Anonymous topic and button counts help you understand demand; these are enquiries and clicks, not confirmed bookings or unique customers.</p></div><section class="card"><h2>Enquiry funnel</h2><p>Assistant opens: <b>{sum('action:opened')}</b> · Booking link clicks: <b>{sum('action:booking')}</b> · WhatsApp handoffs: <b>{sum('action:whatsapp')}</b> · Phone clicks: <b>{sum('action:phone')}</b></p><p>Unanswered requests: <b>{sum('intent:unanswered')}</b>. Review common topics and update the catalogue or assistant knowledge where needed. Customer chats, names, email addresses and IP addresses are not retained in these statistics.</p><a class="button secondary" href="/rentals#open-assistant">Try the customer assistant</a></section><section class="card"><h2>Popular equipment enquiries</h2>{popular.length?<table class="data-table"><thead><tr><th>Equipment</th><th>Enquiries</th></tr></thead><tbody>{popular.map(([key,count])=><tr><td>{names.get(key.slice(8))||'Previously listed equipment'}</td><td>{count}</td></tr>)}</tbody></table>:<p>Equipment enquiries will appear here after visitors use the assistant.</p>}</section><section class="card"><h2>Question topics</h2>{topics.length?<table class="data-table"><thead><tr><th>Topic</th><th>Questions</th></tr></thead><tbody>{topics.map(([key,count])=><tr><td>{key.slice(7).replaceAll('-',' ')}</td><td>{count}</td></tr>)}</tbody></table>:<p>No questions recorded yet.</p>}</section><section class="card"><h2>What the assistant uses</h2><p>Prices and equipment come from the current catalogue. Date checks use the booking inventory rules without reserving stock. Account answers require the customer's own verified login. Lift selection is handed to the reviewed crane selector and CCC staff.</p><p>Delivery uses the published area rates; rewards use the existing tier configuration. Company payment, change and return guidance is versioned with the site. This is an automated catalogue and policy assistant, not a live operator or a general-purpose AI service.</p></section></AdminPage>);
});
