(() => {
  if (window.cccSeasonalGreeting?.() !== 'christmas') return;
  if (window.top !== window.self || document.getElementById('christmasGreeting')) return;
  const image = new Image();
  image.src = '/assets/christmas/customer-greeting-2026.webp';
  image.alt = 'Merry Christmas to our valued customers. Thank you for your continued trust and support. Wishing you and your families a joyful Christmas season and a happy, prosperous New Year. From all of us at Cayman Crane Company.';
  image.onload = () => {
    // Do not interrupt a booking, sign-in or another dialog already in progress.
    if (document.querySelector('dialog[open]')) return;
    const previousFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.id = 'christmasGreeting';
    dialog.className = 'christmas-greeting';
    dialog.setAttribute('aria-label', 'Christmas wishes from Cayman Crane Company');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'christmas-greeting-close';
    close.setAttribute('aria-label', 'Close Christmas greeting');
    close.textContent = '×';
    close.autofocus = true;
    close.onclick = () => dialog.close();
    const logoPanel = document.createElement('div');
    logoPanel.className = 'christmas-logo-panel';
    const logo = new Image();
    logo.src = '/assets/seasonal/christmas-popup-logo-dark-2026.png';
    logo.alt = 'Cayman Crane Company Christmas logo';
    logo.width = 1368;
    logo.height = 1150;
    logoPanel.append(logo);
    dialog.append(close, image, logoPanel);
    document.body.append(dialog);
    const plate = new Image();
    plate.onload = () => {
      if (!dialog.isConnected) return;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 1536 1024');
      svg.setAttribute('aria-hidden', 'true');
      svg.classList.add('christmas-hoist');
      // Use a clean background plate and the original ornament pixels as a moving layer.
      svg.innerHTML = `<defs>
        <clipPath id="christmasLoad"><ellipse cx="770.5" cy="483" rx="104" ry="109"/><path d="M740 354 Q770 346 802 354 L805 381 Q770 392 737 381 Z"/><rect x="758" y="282" width="28" height="47"/><ellipse cx="772" cy="337" rx="13" ry="21"/></clipPath>
      </defs>
      <image href="/assets/christmas/animation-plate-2026.webp" width="1536" height="1024"/>
      <line class="christmas-hoist-rope" x1="774" y1="65" x2="774" y2="287" stroke="#665b49" stroke-width="1.6"/>
      <g class="christmas-hoist-load"><image href="/assets/christmas/customer-greeting-2026.webp" width="1536" height="1024" clip-path="url(#christmasLoad)"/></g>`;
      dialog.append(svg);
    };
    plate.src = '/assets/christmas/animation-plate-2026.webp';
    const overflow = document.documentElement.style.overflow;
    dialog.addEventListener('close', () => {
      document.documentElement.style.overflow = overflow;
      dialog.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus({preventScroll:true});
    }, {once:true});
    dialog.addEventListener('click', event => { if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    }});
    dialog.showModal();
    document.documentElement.style.overflow = 'hidden';
  };
})();
