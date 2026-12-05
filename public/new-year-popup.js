(() => {
  if (window.top !== window.self || window.cccSeasonalGreeting?.() !== 'newyear' || document.getElementById('newYearGreeting')) return;
  const machine = new Image();
  machine.alt = 'Blue Genie telehandler with its boom raised';
  machine.className = 'new-year-machine';
  machine.onload = () => {
    if (document.querySelector('dialog[open]')) return;
    const focus = document.activeElement, overflow = document.documentElement.style.overflow;
    const dialog = document.createElement('dialog');
    dialog.id = 'newYearGreeting'; dialog.className = 'new-year-greeting';
    dialog.setAttribute('aria-labelledby', 'newYearTitle');
    dialog.innerHTML = `<div class="new-year-card"><canvas class="new-year-fireworks" aria-hidden="true"></canvas><div class="new-year-shade" aria-hidden="true"></div>
      <div class="new-year-copy"><img class="new-year-logo" src="/assets/cayman-crane-logo.png" alt="Cayman Crane Company" width="1368" height="1140"/>
      <p class="new-year-eyebrow">TO OUR VALUED CUSTOMERS</p><h2 id="newYearTitle">Happy<br/>New Year</h2><p class="new-year-number" aria-label="2027">2027</p>
      <p class="new-year-thanks">Thank you for your continued<br class="new-year-wide"/> trust and support.</p><p class="new-year-wishes">Wishing you and your families a year of happiness, good health and prosperity.</p>
      <p class="new-year-signature">Here’s to reaching new heights together.</p><p class="new-year-from">From all of us at Cayman Crane Company</p><p class="new-year-website">www.caymancrane.com</p></div>
      <button class="new-year-close" type="button" aria-label="Close New Year greeting" autofocus>×</button><button class="new-year-pause" type="button">Pause fireworks</button></div>`;
    dialog.querySelector('.new-year-card').append(machine);
    document.body.append(dialog);
    const close = dialog.querySelector('.new-year-close');
    close.onclick = () => dialog.close();
    dialog.addEventListener('click', e => {if(e.target === dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}});
    const cleanup = fireworks(dialog);
    dialog.addEventListener('close', () => {cleanup();document.documentElement.style.overflow=overflow;dialog.remove();if(focus instanceof HTMLElement)focus.focus({preventScroll:true});},{once:true});
    dialog.showModal();document.documentElement.style.overflow='hidden';close.focus({preventScroll:true});
  };
  machine.src = '/assets/new-year/telehandler.webp';

  function fireworks(dialog) {
    const canvas=dialog.querySelector('canvas'),ctx=canvas.getContext('2d'),button=dialog.querySelector('.new-year-pause');
    if(!ctx){button.hidden=true;return()=>{};}
    const reduce=matchMedia('(prefers-reduced-motion: reduce)');
    let width=960,height=640,raf=0,previous=0,elapsed=0,nextLaunch=1.8,paused=false,disposed=false,particles=[],rockets=[];
    const random=(a,b)=>a+Math.random()*(b-a);
    const colors=['255,210,133','255,235,185','247,175,107','168,203,255'];
    function burst(x,y){const color=colors[Math.floor(Math.random()*colors.length)];for(let i=0;i<105;i++){const angle=i/105*Math.PI*2+random(-.035,.035),speed=random(26,100)*width/960,life=random(1.8,3.2);particles.push({x,y,px:x,py:y,vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed,life,max:life,color});}if(particles.length>650)particles.splice(0,particles.length-650);}
    function resize(){const r=canvas.getBoundingClientRect(),ratio=Math.min(devicePixelRatio||1,1.5);width=r.width;height=r.height;canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);ctx.setTransform(ratio,0,0,ratio,0,0);particles=[];rockets=[];if(!reduce.matches)burst(width*.77,height*.22);}
    function tick(time){raf=0;if(disposed||paused||reduce.matches||document.hidden)return;const dt=previous?Math.min((time-previous)/1000,.045):.016;previous=time;elapsed+=dt;
      ctx.globalCompositeOperation='destination-out';ctx.fillStyle='rgba(0,0,0,.19)';ctx.fillRect(0,0,width,height);ctx.globalCompositeOperation='lighter';
      if(elapsed>=nextLaunch){rockets.push({x:random(.57,.92)*width,y:height*.88,target:random(.14,.41)*height,speed:height*random(.24,.33)});nextLaunch=elapsed+random(1.9,3);}
      rockets=rockets.filter(r=>{const old=r.y;r.y-=r.speed*dt;ctx.strokeStyle='rgba(255,215,145,.65)';ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(r.x,old+height*.025);ctx.lineTo(r.x,r.y);ctx.stroke();if(r.y<=r.target){burst(r.x,r.y);return false;}return true;});
      particles=particles.filter(p=>{p.life-=dt;if(p.life<=0)return false;p.px=p.x;p.py=p.y;p.vx*=Math.pow(.985,dt*60);p.vy+=height*.025*dt;p.x+=p.vx*dt;p.y+=p.vy*dt;const alpha=Math.pow(p.life/p.max,.75);ctx.strokeStyle=`rgba(${p.color},${alpha*.85})`;ctx.lineWidth=Math.max(.65,width/1100);ctx.beginPath();ctx.moveTo(p.px,p.py);ctx.lineTo(p.x,p.y);ctx.stroke();ctx.fillStyle=`rgba(${p.color},${alpha})`;ctx.fillRect(p.x,p.y,1,1);return true;});
      raf=requestAnimationFrame(tick);
    }
    function sync(){cancelAnimationFrame(raf);raf=0;previous=0;button.disabled=reduce.matches;button.textContent=reduce.matches?'Fireworks off · reduced motion':paused?'Resume fireworks':'Pause fireworks';if(reduce.matches)ctx.clearRect(0,0,width,height);if(!disposed&&!paused&&!reduce.matches&&!document.hidden)raf=requestAnimationFrame(tick);}
    button.onclick=()=>{paused=!paused;sync();};
    const observer=new ResizeObserver(resize);observer.observe(canvas);resize();reduce.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);sync();
    return()=>{disposed=true;cancelAnimationFrame(raf);observer.disconnect();reduce.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync);particles=[];rockets=[];};
  }
})();
