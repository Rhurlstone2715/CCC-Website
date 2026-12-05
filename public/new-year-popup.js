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
    let width=960,height=640,raf=0,previous=0,elapsed=0,nextLaunch=1.3,paused=false,disposed=false,particles=[],rockets=[],clouds=[],burstCount=0;
    const random=(a,b)=>a+Math.random()*(b-a);
    const colors=['255,201,100','145,190,255','255,108,145','151,239,173','215,160,255','255,239,204'];
    function burst(x,y,size=1){
      const color=colors[burstCount++%colors.length],scale=width/960,count=Math.round(100+size*42);
      clouds.push({x,y,life:.48,max:.48,color,size:30*size*scale});
      // A spherical shell has a dense outer crown and a smaller, slower core.
      for(let i=0;i<count;i++){const angle=i/count*Math.PI*2+random(-.025,.025),shell=i%5!==0,speed=(shell?random(90,135):random(28,85))*size*scale,life=random(2.2,3.8)*(color===colors[0]?1.2:1);
        particles.push({x,y,px:x,py:y,vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed*.88,life,max:life,color,size:random(.7,1.6)*scale,trail:[],gold:color===colors[0]});}
      if(particles.length>850)particles.splice(0,particles.length-850);
    }
    function resize(){const r=canvas.getBoundingClientRect(),ratio=Math.min(devicePixelRatio||1,1.5);width=r.width;height=r.height;canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);ctx.setTransform(ratio,0,0,ratio,0,0);particles=[];rockets=[];clouds=[];if(!reduce.matches){burst(width*.78,height*.22,.9);burst(width*.58,height*.37,.55);}}
    function tick(time){raf=0;if(disposed||paused||reduce.matches||document.hidden)return;const dt=previous?Math.min((time-previous)/1000,.045):.016;previous=time;elapsed+=dt;
      ctx.clearRect(0,0,width,height);ctx.globalCompositeOperation='lighter';
      if(elapsed>=nextLaunch){rockets.push({x:random(.55,.91)*width,y:height*.92,target:random(.17,.40)*height,speed:height*random(.32,.42),size:random(.55,1.25),trail:[]});nextLaunch=elapsed+random(1.7,2.8);}
      rockets=rockets.filter(r=>{r.trail.push({x:r.x,y:r.y});if(r.trail.length>14)r.trail.shift();r.y-=r.speed*dt;
        for(let i=1;i<r.trail.length;i++){ctx.strokeStyle=`rgba(255,205,135,${i/r.trail.length*.65})`;ctx.lineWidth=width/960*1.5;ctx.beginPath();ctx.moveTo(r.trail[i-1].x,r.trail[i-1].y);ctx.lineTo(r.trail[i].x,r.trail[i].y);ctx.stroke();}
        ctx.fillStyle='#fff2cf';ctx.beginPath();ctx.arc(r.x,r.y,Math.max(1,width/600),0,Math.PI*2);ctx.fill();if(r.y<=r.target){burst(r.x,r.y,r.size);return false;}return true;});
      clouds=clouds.filter(c=>{c.life-=dt;if(c.life<=0)return false;const alpha=c.life/c.max,glow=ctx.createRadialGradient(c.x,c.y,0,c.x,c.y,c.size);glow.addColorStop(0,`rgba(${c.color},${alpha*.20})`);glow.addColorStop(.4,`rgba(${c.color},${alpha*.07})`);glow.addColorStop(1,`rgba(${c.color},0)`);ctx.fillStyle=glow;ctx.fillRect(c.x-c.size,c.y-c.size,c.size*2,c.size*2);return true;});
      particles=particles.filter(p=>{p.life-=dt;if(p.life<=0)return false;p.trail.push({x:p.x,y:p.y});if(p.trail.length>(p.gold?30:21))p.trail.shift();
        const drag=Math.pow(.993,dt*60);p.vx*=drag;p.vy=p.vy*drag+height*.036*dt;p.x+=p.vx*dt;p.y+=p.vy*dt;
        const alpha=Math.pow(Math.min(1,p.life/2.5),.85),age=1-p.life/p.max;
        for(let i=1;i<p.trail.length;i++){ctx.strokeStyle=`rgba(${p.color},${alpha*i/p.trail.length*.9})`;ctx.lineWidth=Math.max(.65,p.size);ctx.beginPath();ctx.moveTo(p.trail[i-1].x,p.trail[i-1].y);ctx.lineTo(p.trail[i].x,p.trail[i].y);ctx.stroke();}
        // Soft colored halos and hot white cores; the embers fade under gravity.
        ctx.fillStyle=`rgba(${p.color},${alpha*.16})`;ctx.beginPath();ctx.arc(p.x,p.y,p.size*3.1,0,Math.PI*2);ctx.fill();ctx.fillStyle=`rgba(${p.color},${alpha})`;ctx.beginPath();ctx.arc(p.x,p.y,Math.max(.7,p.size*1.15),0,Math.PI*2);ctx.fill();if(age<.55){ctx.fillStyle=`rgba(255,249,230,${alpha*(.55-age)})`;ctx.fillRect(p.x-.5,p.y-.5,1,1);}return true;});
      raf=requestAnimationFrame(tick);
    }
    function sync(){cancelAnimationFrame(raf);raf=0;previous=0;button.disabled=reduce.matches;button.textContent=reduce.matches?'Fireworks off · reduced motion':paused?'Resume fireworks':'Pause fireworks';if(reduce.matches)ctx.clearRect(0,0,width,height);if(!disposed&&!paused&&!reduce.matches&&!document.hidden)raf=requestAnimationFrame(tick);}
    button.onclick=()=>{paused=!paused;sync();};
    const observer=new ResizeObserver(resize);observer.observe(canvas);resize();reduce.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);sync();
    return()=>{disposed=true;cancelAnimationFrame(raf);observer.disconnect();reduce.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync);particles=[];rockets=[];clouds=[];};
  }
})();
