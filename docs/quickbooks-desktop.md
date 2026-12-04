# QuickBooks Desktop connector

Admin setup: `/admin/quickbooks`. Website endpoint: `/api/quickbooks` (QBWC SOAP 1.1, qbXML 13). This is a one-way export of current numbered estimates, numbered invoices and optionally confirmed KYD payments. Intuit Web Connector runs on the Windows computer with the Desktop company file; the website cannot install or authorize it remotely. Use the installed Desktop 2024 company file; real compatibility requires a local test. No successful Windows pairing or live financial transfer has been claimed by the website setup.

## Pairing

1. Back up the QuickBooks file. Confirm its home currency is KYD. Do not change an accounting file's currency just to make setup pass: review the file with the accountant if its actual home currency differs.
2. In QuickBooks, identify/create a non-taxable **Service** item (for example Website Rentals) mapped to the correct income account. Identify its non-taxable sales tax code (often NON). These accounting choices are made in QuickBooks by the owner/accountant, not created by the website.
3. In admin QuickBooks setup, enter the exact company name, service item full name and tax code; confirm KYD and save. Copy the one-time random connector password, then download the .qwc file. The website stores only a scrypt password hash.
4. Open the company file as QuickBooks administrator. In File → Update Web Services / Intuit Web Connector, add the .qwc file, authorize this application, and enter its connector password. Allow access when QuickBooks is closed if unattended running is wanted and supported. The connector learns the authorized file path on its first run and uses that path for later unattended sessions. A different file path pauses transfers; do not switch to a test/other company file after starting this connection. The Windows computer must remain awake and connected, with Web Connector running in the user's session.
5. Run Update Selected **while transfers remain paused**. This verifies company name, KYD home currency, Service item, and non-taxable sales tax code. Check last contact and setup error in the website admin page.
6. Enable future estimates/invoices in website admin. Verify a single real document's customer, date, currency, line charges, discount and total in QuickBooks before queuing existing history. Turn on Auto-Run (15 minutes) on Windows. Avoid other accounting imports of these same documents.

Pairing grants write access to create customers/estimates/invoices. The .qwc file contains no password. Saving setup again rotates its username/password, pauses transfers and invalidates tickets; update/re-add the application on Windows with the new file/password. Pausing stops new transfers. Do not point an already-used connection at another company/test file: transfer records are associated with the original accounting file. Contact the maintainer to plan a new-file migration rather than clearing statuses.

## Data and behavior

- Future current estimates and non-superseded invoices created after activation queue at the next connector poll. Existing history queues only by an explicit admin action. Archived/replaced estimate revisions are not separately exported.
- Original document numbers are kept as RefNumber. Exact document date and KYD amounts are used. USD amounts printed on website PDFs are for reference and are not exported as another transaction.
- Line descriptions include equipment/service details, original quantity/duration and original rate. The connector posts each exact line amount with quantity 1 to the configured Service item, including negative loyalty discounts. This preserves totals across the website's mixed hours/days/crew quantities, rather than guessing QuickBooks inventory items. It does not create or decrement QuickBooks inventory.
- Customers use the exact company name where it fits QuickBooks' 41-character limit; longer names and individuals use a stable suffix. It queries before creating. Existing differently named records must be reconciled before enabling history; there is no fuzzy/automatic merge of accounting customers. Existing records are not overwritten with website contact details.
- Confirmed prices are required and the signed line sum must equal the saved document total. Company, currency and non-taxable-code checks precede transaction creation.
- Each document queues once, with a persistent checksum. QuickBooks is queried by number before an Add, even after a lost acknowledgement. A matching website marker/customer/total acknowledges the existing transaction. A conflict is marked REVIEW and is never overwritten automatically. ERROR can retry; REVIEW needs accounting/maintainer attention.
- Website changes to a queued or synced snapshot flag REVIEW. Already-exported accounting documents are not silently edited/deleted; revised invoices have their own website numbers. Current source/hash are checked immediately before creating a transaction.
- Optional ReceivePayment transfers record admin-confirmed KYD receipts against the already-synced booking invoice. Payment transfers start paused and require an exact existing active KYD Bank account name. USD receipts and historical receipts without a confirmed currency remain held. No bank transfers, card charges, deposits, journal entries, tax settings, inventory writes, or QuickBooks-to-website changes. Loyalty remains controlled by website admin payment confirmation.
- Website PDFs, emails, bookings and loyalty balances are unchanged. The connection starts absent/paused in production. No env secrets are required; use the existing PUBLIC_URL HTTPS origin.

## Validation and limitations

Automated tests cover amount preservation, signed discounts, XML escaping and DTD rejection, authentication/admin boundaries, company/currency rejection, source changes, persisted duplicate prevention and recovery after a lost acknowledgement. End-to-end qbXML acceptance still requires the actual installed QuickBooks/Web Connector version and company file. This integration does not promise vendor support for Desktop 2023.

SOAP bodies are capped at 512 KB. Tickets are random, stored hashed, expire after 15 minutes and allow only one active connector session. Expired sessions can retry with reference lookup. Invalid passwords are rate limited, and errors do not log credentials, customer payloads or raw QuickBooks responses. Admin routes use existing authentication and same-origin-write protection.

## Registration troubleshooting

A supplied December 2 Windows log showed a null registry key name before QBWC1022/QBWC1039, even after upgrading Web Connector. Generated QWC files now explicitly supply stable AppUniqueName and AppDisplayName values matching AppName, as supported by Intuit. The OwnerID, FileID and connector credentials remain unchanged. Download the QWC again without saving/resetting setup. This addresses the missing-name registration input; it does not establish that the separate local FileID-query XML parse error is resolved. Do not upgrade a company file or clear registry/FileID stamps as a speculative fix.

## Manual payment setup

Use QuickBooks Desktop 2024 with the upgraded company file. Keep the pre-upgrade backup separately; do not open the upgraded file in 2023.

After verifying estimate/invoice syncing, open Admin → QuickBooks → Manual payment syncing. Enter the exact KYD Account Name (not a separate account number) and enable future KYD payments. This does not reset the connector password. Confirm each receipt’s actual currency in the booking payment form. Amounts on the website remain KYD; for a USD receipt enter the agreed KYD equivalent for the invoice balance and rewards. USD receipts are never transferred to the KYD bank and remain held pending a separately approved foreign-exchange workflow.

Payments wait for an issued, synced invoice. Each booking exports one cumulative payment with a stable P-booking-ID reference. The connector queries the invoice and payment reference before creating money; retries after a lost response adopt the matching existing payment. An existing invoice payment/credit, changed source, conflicting reference or incorrect bank account holds the transfer for review. An overpayment is applied up to the invoice total and the remainder stays as an unused customer payment.

This is not an incremental payment ledger: after a payment has entered the transfer queue or synced, changing its amount, currency, date, customer, or marking it unpaid requires accounting reconciliation. It never automatically creates a second receipt or refund. Payments still waiting for an invoice/currency confirmation can be corrected before transfer. Queue payment history only after reconciling prior QuickBooks receipts; confirm historical receipt currencies first. Revisions and history are not automatically overwritten. Actual QuickBooks acceptance and bank allocation must be checked on the Windows computer before wider use.

When Desktop omits HomeCurrencyRef from a valid PreferencesRet, setup’s mandatory administrator KYD confirmation is used. Missing metadata alone does not pause transfers. An explicit non-KYD home currency still requires appropriate KYD accounting configuration; customer and bank currency checks remain in force. Website receipt amounts are the KYD equivalents entered by the administrator; no automatic FX conversion is performed.
