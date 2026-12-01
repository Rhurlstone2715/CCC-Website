// The public 404 page: the CCC hook with its load already lifted away.
// Served by app.notFound for page requests; API requests get JSON instead.
// Plain HTML (no user input is interpolated) so it renders without a database.

export const notFoundHtml = (year = new Date().getFullYear()) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#a3070b">
  <link rel="icon" href="/favicon.ico?v=ccc-hook-2" sizes="any">
  <link rel="icon" type="image/png" sizes="32x32" href="/assets/ccc-icon-32.png?v=hook-2">
  <link rel="icon" type="image/png" sizes="192x192" href="/assets/ccc-icon-192.png?v=hook-2">
  <link rel="apple-touch-icon" sizes="180x180" href="/assets/ccc-icon-180.png?v=hook-2">
  <title>Page not found | Cayman Crane Company</title>
  <link rel="stylesheet" href="/styles.css">
  <link rel="stylesheet" href="/rentals-nav.css">
  <link rel="stylesheet" href="/404.css">
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="utility"><div class="wrap utility-inner"><span>Serving Grand Cayman</span><span><a href="tel:+13459160816">(345) 916-0816</a><i></i><a href="https://wa.me/13459160816" target="_blank" rel="noopener">WhatsApp</a></span></div></div>
    <div class="wrap nav-row">
      <a class="brand" href="/rentals" aria-label="Cayman Crane Company home"><img src="/assets/optimized/company-logo.webp" alt="Cayman Crane Company"><span class="brand-copy"><b>Cayman Crane Company</b><small>Services • Rentals • Rigging</small></span></a>
      <nav aria-label="Main navigation">
        <a href="/rentals#catalog">Equipment</a><a href="/rentals#services">Services</a><a href="/rentals#terms">Rental terms</a><a href="/rentals#rewards">Rewards</a><a href="/rentals#gallery">Gallery</a><a href="/rentals#contact">Contact</a>
      </nav>
      <a class="account-button" href="/account">Sign up / Log in</a>
      <button class="menu-button" id="menuButton" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="mobileNav"><span class="menu-icon" aria-hidden="true"></span><span class="menu-label">Menu</span></button>
    </div>
    <div class="mobile-nav" id="mobileNav"><a href="/rentals#catalog">Equipment</a><a href="/rentals#services">Services</a><a href="/rentals#terms">Rental terms</a><a href="/rentals#rewards">Rewards</a><a href="/rentals#gallery">Gallery</a><a href="/rentals#contact">Contact</a><a href="/account">Sign up / Log in</a></div>
  </header>

  <main id="main">
    <section class="nf nf-1" aria-labelledby="nf-title">
      <div class="wrap">
        <div class="copy">
          <p class="eyebrow">Page not found <span class="nf-code">404</span></p>
          <h1 id="nf-title">This page has been <em>lifted out of reach.</em></h1>
          <p class="nf-lede">The hook’s still here, but whatever was on it has gone up and away. Let’s set you back down somewhere useful.</p>
          <div class="nf-actions">
            <a class="button primary" href="/rentals">Back to home</a>
            <a class="button ghost" href="/rentals#catalog">Browse equipment</a>
          </div>
          <ul class="nf-links">
            <li><a href="/rentals#contact">Contact the team <span aria-hidden="true">→</span></a></li>
            <li><a href="tel:+13459160816">Call (345) 916-0816 <span aria-hidden="true">→</span></a></li>
            <li><a href="https://wa.me/13459160816" target="_blank" rel="noopener">WhatsApp <span aria-hidden="true">→</span></a></li>
          </ul>
        </div>

        <div class="nf-1-art" aria-hidden="true">
          <svg viewBox="0 0 600 640" focusable="false">
            <defs>
              <linearGradient id="nf1-steel" x1="0" x2="1"><stop offset="0" stop-color="#e6e7e9"/><stop offset=".55" stop-color="#b9bbc0"/><stop offset="1" stop-color="#8d9096"/></linearGradient>
              <linearGradient id="nf1-block" x1="0" x2="1"><stop offset="0" stop-color="#cf151a"/><stop offset="1" stop-color="#8e0609"/></linearGradient>
            </defs>

            <!-- the missing load, already hoisted out of frame -->
            <g opacity=".9">
              <line x1="70" y1="-10" x2="96" y2="-60" stroke="#6e7177" stroke-width="2"/>
              <line x1="166" y1="-10" x2="140" y2="-60" stroke="#6e7177" stroke-width="2"/>
              <rect x="56" y="-70" width="124" height="74" rx="3" fill="#1d1f22" stroke="#3a3d42" stroke-width="2"/>
              <path d="M56 -12h124" stroke="#3a3d42" stroke-width="2"/>
              <text x="118" y="-20" text-anchor="middle" fill="#a9abb0" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="900" letter-spacing="3">PAGE</text>
            </g>
            <path d="M150 552 C 150 420, 118 230, 118 18" fill="none" stroke="#df1f25" stroke-width="2" stroke-dasharray="2 10" stroke-linecap="round" opacity=".7"/>
            <path d="M110 34 l8 -14 l8 14" fill="none" stroke="#df1f25" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".8"/>

            <!-- lattice boom running in from the top right -->
            <g stroke="#3d4046" stroke-width="5" stroke-linecap="round" fill="none">
              <line x1="252" y1="82" x2="660" y2="-62"/>
              <line x1="270" y1="112" x2="680" y2="-6"/>
            </g>
            <g stroke="#3d4046" stroke-width="2.5" fill="none">
              <path d="M290 69 L300 99 L330 58 L340 88 L370 47 L380 77 L410 36 L420 66 L450 25 L460 55 L490 14 L500 44 L530 3 L540 33 L570 -8 L580 22 L610 -19"/>
            </g>
            <rect x="244" y="74" width="36" height="44" rx="4" fill="#2a2c30" stroke="#4a4d53" stroke-width="2"/>
            <circle cx="262" cy="96" r="15" fill="#121315" stroke="#a9abb0" stroke-width="3"/>
            <circle cx="262" cy="96" r="4" fill="#a9abb0"/>

            <!-- hoist rope, block and empty hook (swings gently) -->
            <g class="nf-swing">
              <line x1="255" y1="104" x2="255" y2="334" stroke="#9ea1a6" stroke-width="2.5"/>
              <line x1="269" y1="104" x2="269" y2="334" stroke="#9ea1a6" stroke-width="2.5"/>
              <rect x="230" y="330" width="64" height="88" rx="9" fill="url(#nf1-block)"/>
              <rect x="230" y="330" width="64" height="14" rx="7" fill="#df1f25" opacity=".55"/>
              <circle cx="262" cy="362" r="11" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="2.5"/>
              <circle cx="262" cy="362" r="3" fill="#fff" fill-opacity=".7"/>
              <rect x="246" y="390" width="32" height="5" rx="2" fill="#fff" opacity=".25"/>
              <text x="262" y="409" text-anchor="middle" fill="#fff" fill-opacity=".75" font-family="Inter,system-ui,sans-serif" font-size="8" font-weight="900" letter-spacing="1.5">CCC</text>
              <rect x="252" y="418" width="20" height="16" rx="3" fill="#6e7177"/>
              <path d="M262 432 V474 a33 33 0 1 1 -62 -8" fill="none" stroke="url(#nf1-steel)" stroke-width="15" stroke-linecap="round"/>
              <path d="M200 466 l-6 -10" stroke="#b9bbc0" stroke-width="9" stroke-linecap="round"/>
              <line x1="262" y1="452" x2="203" y2="460" stroke="#e6e7e9" stroke-width="2.5" stroke-linecap="round"/>
            </g>

            <!-- ground, with the chalk outline where the load used to sit -->
            <line x1="0" y1="600" x2="640" y2="600" stroke="#2c2e33" stroke-width="2"/>
            <rect x="80" y="560" width="140" height="40" fill="none" stroke="#6e7177" stroke-width="2" stroke-dasharray="7 6"/>
            <text x="150" y="586" text-anchor="middle" fill="#6e7177" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="900" letter-spacing="4">404</text>
            <g fill="#2c2e33"><rect x="0" y="604" width="640" height="40"/></g>
          </svg>
        </div>
      </div>
    </section>
  </main>

  <footer><div class="wrap footer-grid"><a class="brand footer-brand" href="/rentals"><img src="/assets/optimized/company-logo.webp" alt=""><span>Cayman Crane Company</span></a><p>Proudly locally owned and operated. Safe, dependable lifting and equipment rental solutions across the Cayman Islands.</p><div><a href="/rentals#catalog">Rentals</a><a href="/rentals#terms">Terms</a><a href="/privacy">Privacy</a><a href="/rentals#contact">Contact</a></div></div><div class="wrap copyright foot-bottom"><span class="foot-copy">© ${year} Cayman Crane Company Ltd. All rights reserved.</span><a class="foot-by" href="https://gannonrutty.com" rel="noopener">Designed by: <span class="gr-mark" role="img" aria-label="GR Studio"></span></a></div></footer>
  <script src="/404.js"></script>
</body></html>
`;

// API clients get JSON: anything under /api/, or a request that asks for JSON
// and not HTML (fetch() calls from the portal pages).
export const wantsJson = (path: string, accept: string | undefined) => {
  if (path === "/api" || path.startsWith("/api/")) return true;
  const a = (accept || "").toLowerCase();
  return a.includes("application/json") && !a.includes("text/html");
};
