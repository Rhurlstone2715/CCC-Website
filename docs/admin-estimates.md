# Admin estimates and prospective customers

Admin > Bookings & estimates > Create & send estimate, or Admin > Customers > Add prospect & create estimate.
Select a verified registered customer, reuse a saved prospect, or enter a new contact. Select/search actual catalogue equipment, rates, quantities and durations. Admin pricing overrides and existing delivery/collection/discount calculations are retained.

Save for review creates the existing branded, sequential PDF estimate with the red ESTIMATE watermark and banking details, without sending email. The admin document viewer retains its Back link. Send saved estimate queues the same PDF/number, with normal idempotent delivery and retries. Save & email sends immediately. Edits can remain silent or email a revised numbered PDF.

QUOTED is a distinct estimate-only status. Quotes do not reserve stock, create customer logins, award pending/confirmed points, enter the operational calendar or queue booking push notifications. Requested dates and delivery location can be unconfirmed. Accept estimate & approve booking requires the details and rechecks inventory using the existing transaction lock. Actual payment must be confirmed through the existing admin payment action before rewards count.

Prospective contacts are derived from admin-entered unlinked records, deduplicated by email, and shown separately from active registered customers. They are not marketing subscribers.

On successful email verification, unlinked admin-entered history with that exact email (case insensitive) is assigned to the verified customer. Eligible verified company membership assigns the history to the correct company/sub-company rewards pool. Records owned by other customers and records already attributed to a company are not reassigned. Previously linked personal admin history may join that same verified customer’s eligible company pool. Only actual PAID amounts count; quotes/unpaid estimates never unlock tiers. Repeated verification/linking cannot duplicate credits because records are linked, not copied. Successful verified customer login also catches previously unlinked admin history.

Deploy the additive QUOTED enum migration before the new server starts. Existing booking IDs, estimates, document numbers, payments and reward credits remain intact. No bulk outbound email, automatic customer account creation or default marketing opt-in is part of deployment.
