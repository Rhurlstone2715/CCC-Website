# Crane and boom-truck crew add-on

Every Rough Terrain Cranes / Boom Trucks selection suggests the existing rigger-banksman service before lifting accessories. It is optional and unchecked. Existing attachment recommendations remain intact. Telehandler and other tool recommendations are unchanged.

The customer chooses a live catalogue rate, physical headcount and separate integer duration. Hourly equipment pre-fills crew hours from the main cart line; other equipment terms default crew to one day, which the customer can change. Crew availability is confirmed by CCC.

Cart lines retain the main equipment's parentKey and the independent crew qty/periods. Removing that main equipment removes its linked crew; removing/changing crew does not remove the main equipment. Invalid or empty selected crew inputs cannot be added. Cart/checkout totals identify Rigger/Banksman services separately from the machine's included operator. Changing to an available alternative retains the crew relationship and correct personnel label.

The existing server pricing and PDF row format handle headcount × duration × rate, and the existing operatorService flag prevents delivery or collection charges for personnel. No crew rates, booking records, company accounts or rewards balances are changed by deployment.

The additive migration prepends the crew service once to existing crane/boom-truck addOns, retaining other add-ons and admin prices/stock. The seed catalogue covers new databases; category-based suggestions cover future crane/boom-truck listings while respecting hidden/unavailable service entries.

Validation: 274 automated checks, including migration idempotence/preservation and combined machine/crew estimate totals and delivery. Browser checks cover all six listed models at desktop/mobile widths, hourly/daily configuration, input validation, parent removal, and no JavaScript errors.
