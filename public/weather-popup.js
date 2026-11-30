(()=>{
 if(document.getElementById('ccc-weather-button'))return;
 const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
 const button=node('button','☀ Weather','ccc-weather-button');button.id='ccc-weather-button';button.type='button';button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls','ccc-weather-popup');
 const popup=node('section',null,'ccc-weather-popup');popup.id='ccc-weather-popup';popup.hidden=true;popup.setAttribute('aria-labelledby','ccc-weather-title');
 const header=node('div',null,'ccc-weather-head'),title=node('h2','Grand Cayman weather');title.id='ccc-weather-title';const close=node('button','×','ccc-weather-close');close.type='button';close.setAttribute('aria-label','Close weather');header.append(title,close);
 const body=node('div',null,'ccc-weather-body');body.setAttribute('aria-live','polite');popup.append(header,body);document.body.append(button,popup);
 let fetching=false,loaded=false;const today=()=>new Date(Date.now()-5*3600000).toISOString().slice(0,10);
 const remember=()=>{try{localStorage.setItem('ccc-weather-seen',today());}catch{}};
 const description=s=>s.replace(/_(day|night|polartwilight)$/,'').replace(/clearsky/,'Clear sky').replace(/fair/,'Mostly clear').replace(/partlycloudy/,'Partly cloudy').replace(/lightrain/,'Light rain').replace(/heavyrain/,'Heavy rain').replace(/rainshowers/,'Rain showers').replace(/lightrainshowers/,'Light rain showers').replace(/heavyrainshowers/,'Heavy rain showers').replace(/andthunder/,' with thunder').replace(/_/g,' ').replace(/^./,c=>c.toUpperCase());
 const icon=s=>s==='unknown'?'🌡':/night/.test(s)&&/clearsky|fair/.test(s)?'🌙':/thunder/.test(s)?'⛈':/rain|sleet/.test(s)?'🌧':/snow/.test(s)?'🌨':/partly|fair/.test(s)?'🌤':/cloud|fog/.test(s)?'☁':'☀';
 const temp=n=>Math.round(n*9/5+32)+'°F';
 async function load(){if(fetching)return;fetching=true;body.replaceChildren(node('p','Loading current conditions and tomorrow’s forecast…'));try{const r=await fetch('/api/weather',{signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error();const w=await r.json();body.replaceChildren(node('p',w.area+' · Cayman time','ccc-weather-area'));
 const current=node('section',null,'ccc-weather-now');current.append(node('h3','Current conditions'),node('div',icon(w.current.symbol)+' '+temp(w.current.temperature),'ccc-weather-temp'),node('p',description(w.current.symbol)),node('p','Wind '+Math.round(w.current.windKph/1.609344)+' mph · Humidity '+Math.round(w.current.humidity)+'%'));body.append(current);
 const next=node('section',null,'ccc-weather-next'),date=new Date(w.tomorrow.date+'T12:00:00-05:00').toLocaleDateString('en-KY',{timeZone:'America/Cayman',weekday:'long',month:'short',day:'numeric'});next.append(node('h3','Tomorrow · '+date),node('p',icon(w.tomorrow.symbol)+' '+description(w.tomorrow.symbol)),node('p','High '+temp(w.tomorrow.high)+' · Low '+temp(w.tomorrow.low),'ccc-weather-range'));body.append(next);
 const stamp=new Date(w.updatedAt).toLocaleString('en-KY',{timeZone:'America/Cayman',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});body.append(node('p',(w.stale?'Last available forecast. ':'')+'Updated '+stamp+' · Modelled local conditions; weather may vary across the island.','ccc-weather-note'));
 const credit=node('a','Forecast: MET Norway · CC BY 4.0');credit.href='https://www.met.no/en/free-meteorological-data/Licensing-and-crediting';credit.target='_blank';credit.rel='noopener';body.append(credit);loaded=true;
 }catch{body.replaceChildren(node('p','Weather is temporarily unavailable. Please try again shortly.'));const retry=node('button','Try again');retry.type='button';retry.addEventListener('click',load);body.append(retry);}finally{fetching=false;}}
 function position(){const h=document.querySelector('.site-header,.seo-header');const top=Math.max(8,(h?.getBoundingClientRect().bottom||0)+8);document.documentElement.style.setProperty('--ccc-weather-top',Math.min(top,Math.max(8,innerHeight-160))+'px');}
 let frame;function schedulePosition(){cancelAnimationFrame(frame);frame=requestAnimationFrame(position);}position();addEventListener('resize',schedulePosition);addEventListener('scroll',schedulePosition,{passive:true});const siteHeader=document.querySelector('.site-header,.seo-header');if(siteHeader&&typeof ResizeObserver!=='undefined')new ResizeObserver(schedulePosition).observe(siteHeader);
 function open(manual=false){if(document.querySelector('dialog[open]'))return;position();popup.hidden=false;button.hidden=true;button.setAttribute('aria-expanded','true');remember();if(manual)close.focus();if(!loaded)load();}
 function dismiss(){const restore=popup.contains(document.activeElement);popup.hidden=true;button.hidden=false;button.setAttribute('aria-expanded','false');remember();if(restore)button.focus();}
 button.addEventListener('click',()=>{loaded=false;open(true);});close.addEventListener('click',dismiss);
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!popup.hidden&&!document.querySelector('dialog[open]'))dismiss();});
 let seen=false;try{seen=localStorage.getItem('ccc-weather-seen')===today();}catch{seen=true;}
 if(!seen)setTimeout(()=>{if(!document.hidden&&!document.querySelector('dialog[open],#cartDrawer.open')&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||''))open();},1800);
})();
