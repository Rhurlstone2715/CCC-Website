(()=>{
 if(document.getElementById('ccc-weather-button'))return;
 const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
 const button=node('button','☀ Weather','ccc-weather-button');button.id='ccc-weather-button';button.type='button';button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls','ccc-weather-popup');
 const popup=node('dialog',null,'ccc-weather-popup');popup.id='ccc-weather-popup';popup.setAttribute('aria-labelledby','ccc-weather-title');
 const header=node('div',null,'ccc-weather-head'),title=node('h2','Grand Cayman weather');title.id='ccc-weather-title';const close=node('button','×','ccc-weather-close');close.type='button';close.setAttribute('aria-label','Close weather');header.append(title,close);
 const body=node('div',null,'ccc-weather-body');body.setAttribute('aria-live','polite');popup.append(header,body);document.body.append(button,popup);
 let fetching=false,loaded=false;const today=()=>new Date(Date.now()-5*3600000).toISOString().slice(0,10);
 const remember=()=>{try{localStorage.setItem('ccc-weather-seen',today());}catch{}};
 const description=s=>s.replace(/_(day|night|polartwilight)$/,'').replace(/clearsky/,'Clear sky').replace(/fair/,'Mostly clear').replace(/partlycloudy/,'Partly cloudy').replace(/lightrain/,'Light rain').replace(/heavyrain/,'Heavy rain').replace(/rainshowers/,'Rain showers').replace(/lightrainshowers/,'Light rain showers').replace(/heavyrainshowers/,'Heavy rain showers').replace(/andthunder/,' with thunder').replace(/_/g,' ').replace(/^./,c=>c.toUpperCase());
 const icon=s=>s==='unknown'?'🌡':/night/.test(s)&&/clearsky|fair/.test(s)?'🌙':/thunder/.test(s)?'⛈':/rain|sleet/.test(s)?'🌧':/snow/.test(s)?'🌨':/partly|fair/.test(s)?'🌤':/cloud|fog/.test(s)?'☁':'☀';
 const temp=n=>Math.round(n)+'°C';
 async function load(){if(fetching)return;fetching=true;body.replaceChildren(node('p','Loading current conditions and tomorrow’s forecast…'));try{const r=await fetch('/api/weather',{signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error();const w=await r.json();body.replaceChildren(node('p',w.area+' · Cayman time','ccc-weather-area'));
 const current=node('section',null,'ccc-weather-now');current.append(node('h3','Current conditions'),node('div',icon(w.current.symbol)+' '+temp(w.current.temperature),'ccc-weather-temp'),node('p',description(w.current.symbol)),node('p','Wind '+w.current.windKph+' km/h · Humidity '+Math.round(w.current.humidity)+'%'));body.append(current);
 const next=node('section',null,'ccc-weather-next'),date=new Date(w.tomorrow.date+'T12:00:00-05:00').toLocaleDateString('en-KY',{timeZone:'America/Cayman',weekday:'long',month:'short',day:'numeric'});next.append(node('h3','Tomorrow · '+date),node('p',icon(w.tomorrow.symbol)+' '+description(w.tomorrow.symbol)),node('p','High '+temp(w.tomorrow.high)+' · Low '+temp(w.tomorrow.low),'ccc-weather-range'));body.append(next);
 const stamp=new Date(w.updatedAt).toLocaleString('en-KY',{timeZone:'America/Cayman',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});body.append(node('p',(w.stale?'Last available forecast. ':'')+'Updated '+stamp+' · Modelled local conditions; weather may vary across the island.','ccc-weather-note'));
 const credit=node('a','Forecast: MET Norway · CC BY 4.0');credit.href='https://www.met.no/en/free-meteorological-data/Licensing-and-crediting';credit.target='_blank';credit.rel='noopener';body.append(credit);loaded=true;
 }catch{body.replaceChildren(node('p','Weather is temporarily unavailable. Please try again shortly.'));const retry=node('button','Try again');retry.type='button';retry.addEventListener('click',load);body.append(retry);}finally{fetching=false;}}
 function open(){if(document.querySelector('dialog[open]'))return;popup.showModal();remember();close.focus();if(!loaded)load();}
 button.addEventListener('click',()=>{loaded=false;open();});close.addEventListener('click',()=>popup.close());popup.addEventListener('close',()=>{remember();button.focus();});popup.addEventListener('click',e=>{if(e.target!==popup)return;const r=popup.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)popup.close();});
 let seen=false;try{seen=localStorage.getItem('ccc-weather-seen')===today();}catch{seen=true;}
 if(!seen)setTimeout(()=>{if(!document.hidden&&!document.querySelector('dialog[open],#cartDrawer.open')&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||''))open();},1800);
})();
