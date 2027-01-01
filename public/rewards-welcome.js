(() => {
  if (window.top !== window.self || !/^\/rentals\/?$/.test(location.pathname)) return;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let installPrompt;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt=e; const b=document.querySelector('#cccInstallApp'); if(b)b.hidden=false; });
  addEventListener('appinstalled',()=>{installPrompt=null;const b=document.querySelector('#cccInstallApp');if(b)b.hidden=true;});
  if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('/customer-sw.js',{scope:'/rentals'}).catch(()=>{});
  const key='ccc-rewards-welcome-v1',week=7*24*60*60*1000;
  try {if(Date.now()-Number(localStorage.getItem(key)||0)<week)return;}catch{}
  let ready=false,shown=false;
  fetch('/api/rewards',{cache:'no-store',credentials:'same-origin'}).then(r=>{ready=r.status===401;}).catch(()=>{});
  function show(){
    if(!ready||shown||document.hidden||document.querySelector('dialog[open]')||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName))return;
    shown=true;
    const previous=document.activeElement,overflow=document.documentElement.style.overflow,d=document.createElement('dialog');
    d.id='rewardsWelcome';d.className='rewards-welcome';d.setAttribute('aria-labelledby','rewardsWelcomeTitle');
    d.innerHTML=`<button type="button" class="rw-close" aria-label="Close rewards invitation" autofocus>×</button>
      <div class="rw-top"><img src="/assets/site-logo.png" width="82" height="70" alt="Cayman Crane Company"><span>FREE ACCOUNT. MORE REWARDING RENTALS.</span></div>
      <div class="rw-copy"><p class="rw-eyebrow">CAYMAN CRANE REWARDS</p><h2 id="rewardsWelcomeTitle">Your next rental.<br><em>Your next reward.</em></h2>
      <p>Join for free and earn rewards points on your rentals and services.</p>
      <div class="rw-points"><strong>CI$1 <span>→</span> 1 point</strong><span>Points are credited when payment is confirmed.<br>Build towards Silver, Gold and Platinum savings.</span></div>
      <a class="rw-signup" href="/account#signup-title">Create my free account <span aria-hidden="true">→</span></a><a class="rw-login" href="/account">Already a member? Sign in</a>
      <section class="rw-phone" ${standalone()?'hidden':''}><h3>Keep CCC on your home screen</h3><p>Open rentals and your account in a tap. No app store download needed. An internet connection is required.</p>
      <button type="button" id="cccInstallApp" class="rw-install" ${installPrompt?'':'hidden'}>Add CCC to my phone</button>
      <div class="rw-tabs" role="group" aria-label="Choose your phone"><button type="button" data-phone="ios" aria-pressed="true">iPhone / iPad</button><button type="button" data-phone="android" aria-pressed="false">Android</button></div>
      <div id="rw-ios"><ol><li>Open <b>caymancrane.com</b> in <b>Safari</b>.</li><li>Tap <b>Share</b> (the square with an upward arrow), then <b>Add to Home Screen</b>. You may need to scroll.</li><li>Turn on <b>Open as Web App</b> if shown, then tap <b>Add</b>.</li></ol></div>
      <div id="rw-android" hidden><ol><li>Open <b>caymancrane.com</b> in <b>Chrome</b>.</li><li>Tap the <b>⋮ menu</b>, then <b>Add to Home screen</b> or <b>Install app</b>.</li><li>Tap <b>Install</b> or <b>Add</b> to confirm. Options vary by phone and browser.</li></ol></div></section>
      <button type="button" class="rw-later">Maybe later</button></div>`;
    document.body.append(d);
    function select(phone){for(const b of d.querySelectorAll('[data-phone]'))b.setAttribute('aria-pressed',String(b.dataset.phone===phone));for(const p of ['ios','android'])d.querySelector('#rw-'+p).hidden=p!==phone;}
    select(/Android/i.test(navigator.userAgent)?'android':'ios');
    for(const b of d.querySelectorAll('[data-phone]'))b.onclick=()=>select(b.dataset.phone);
    d.querySelector('#cccInstallApp').onclick=async()=>{const p=installPrompt;if(!p)return;installPrompt=null;d.querySelector('#cccInstallApp').hidden=true;try{await p.prompt();await p.userChoice;}catch{}};
    const close=()=>d.close();d.querySelector('.rw-close').onclick=close;d.querySelector('.rw-later').onclick=close;
    d.addEventListener('click',e=>{if(e.target!==d)return;const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();});
    d.addEventListener('close',()=>{try{localStorage.setItem(key,String(Date.now()));}catch{}document.documentElement.style.overflow=overflow;d.remove();if(previous instanceof HTMLElement)previous.focus({preventScroll:true});},{once:true});
    d.showModal();document.documentElement.style.overflow='hidden';
  }
  setTimeout(show,3500);
  document.addEventListener('close',()=>setTimeout(show,400),true);
  document.addEventListener('visibilitychange',show);
  const retry=setInterval(show,5000);setTimeout(()=>clearInterval(retry),60000);
})();
