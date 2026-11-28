# CCC Rental Assistant

Public entry: /rentals#open-assistant. Also available on equipment and account pages.
Admin insights: /admin/assistant (admin authentication required).

This is a deterministic catalogue/policy assistant, not a generative model or live chat.
No external AI service, API key, subscription or chat transcript database is required.

## Sources and behavior

- Current visible products, images, rates, add-ons and stock: buildCatalog().
- Availability: existing assertAvailability() rules in a read-only transaction. No reservations or booking mutations. Whole-hour Cayman times, offered terms, quantity and actual duration semantics are validated.
- Delivery area prices: DELIVERY_FEES. Rewards: TIERS and the existing verified customer's rewards service.
- Lift questions: handoff to the existing reviewed crane selector, with bounded numeric prefill only. Never calculate or approve a lift in chat.
- Own booking status and rewards: verified session, ownership-filtered database query. No company-wide booking lookup.
- CCC phone/WhatsApp: +1 345 916 0816. WhatsApp opens a draft for customer review and manual sending.
- Emergency service number 911 verified against https://gov.ky/web/hmci/emergency-service-numbers .
- Payment, email verification, rental changes, fuel, delivery grouping and reminders reflect the owner's site instructions. Update src/rental-assistant.ts alongside future policy changes.

## Privacy and operations

Conversation history exists in page memory only. No local storage, transcript persistence, model training or automatic outbound messaging.
AssistantMetric stores Cayman date, whitelisted topic/action or existing product key, and aggregate count. Counters contain no visitor IDs, IPs, names or email addresses.
Topic and click totals are not unique visitors, completed bookings or revenue attribution.

POST endpoints are same-origin protected, body-limited and rate-limited. User and assistant messages render as text, not HTML.
Private responses are no-store. Admin insights use requireAdmin.

Apply normal Prisma migration deployment before serving the release. There are no additional secrets or workers.
Verification covers fresh pricing, no booking/email side effects, domain and authentication protection, private ownership, capacity conflicts and next slots, numeric selector prefill, typo search and Cayman dates.
