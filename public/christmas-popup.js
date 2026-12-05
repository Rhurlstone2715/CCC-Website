(() => {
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
    dialog.append(close, image);
    document.body.append(dialog);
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
