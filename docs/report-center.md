# Report Center

Admin navigation > Reports, /admin/reports. Default last 30 Cayman days; Today, 7/30/90-day shortcuts, custom inclusive date ranges up to 366 days, and daily CSV export. The report is server-rendered and admin-only.

## Measurements

- Visits: daily browser-tab sessions, renewed after 30 minutes between tracked activity events.
- Visitors: estimated daily unique browsers, summed across dates, not distinct people across the entire selected range.
- Page views: catalogue, category navigation, equipment detail, account/login/profile/recovery and privacy pages. Only whitelisted labels/categories and real public equipment IDs are stored; no arbitrary query strings, verification tokens or customer booking URLs.
- Contact actions: company phone, WhatsApp and email link/button clicks. These are not connected calls or completed messages. Repeated actions are not unique leads.
- Equipment interest: Add to Booking/choose-accessories clicks, not confirmed cart additions.
- Website booking submissions: incremented server-side after booking persistence, even if the subsequent staff alert email fails. Later cancellation/deletion does not erase the submission event. Reporting errors never fail a booking.
- All-channel business section: saved non-quote booking records by creation date/status, currently verified customer accounts by registration date, and current PAID amounts by payment confirmation date. This is not revenue attribution or an accounting ledger.
- Sources: broad referrer categories only (Direct/unknown, Google, Bing, Facebook, Instagram, other websites). Screen-size categories are viewport size, not a claim about physical device type.

Tracking begins at deployment; no historical visitor statistics are invented. The CSV marks pre-tracking dates Not tracked and leaves their traffic cells blank. Charts show covered dates only, and group long periods into seven-day buckets. Existing dated business records remain queryable independently.

## Privacy and reliability

No external analytics provider or subscription. Browser IDs rotate daily; browser-tab session IDs use sessionStorage. Daily hashed IDs in TrafficSeen deduplicate visitors, sessions and repeated deliveries; records older than 35 days are periodically deleted during traffic collection. Aggregate TrafficMetric counts are retained, without visitor IDs, account IDs, IP addresses, names, contact details, full referrers or message contents.

Do Not Track and Global Privacy Control are honored in the browser and via request headers. Logged-in admins and recognizable crawler/headless user agents are excluded. Browser blocking, cookie/storage restrictions, network loss, undetected bots and new devices affect counts.

The public endpoint is same-origin-write protected, size-limited, rate-limited and validates allowed event names, pages and product IDs. Duplicate event delivery cannot increment twice. Hashes are never returned in reports. CSV contains dates, fixed labels and numeric counts, not user-authored formulas.

Deployment requires the additive TrafficMetric/TrafficSeen migration. No customer accounts, company ownership, booking inventory, loyalty points or payment records are changed by analytics collection.
