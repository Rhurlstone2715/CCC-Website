# iPhone PDF saving and return navigation

Admin estimates, invoices, invoice previews, paid receipts and archived estimates use the HTML document viewer with its sticky Back to booking link.

Save / Share PDF fetches the protected PDF into a named File before the user taps. On browsers supporting file sharing (including current iPhone Safari/Home Screen apps), the click opens the native share sheet; the user can choose Save to Files. The page URL does not change. Cancelling is handled without leaving the viewer.

Browsers without file sharing receive a normal named blob download. Its fallback browsing context is separate, preserving the original viewer if the browser chooses to preview instead of downloading. Download failures do not remove Back to booking.

The same loaded File is used for canvas preview, avoiding a second document fetch. No native PDF iframe or embed is used. Protected PDF routes support ?download=1 for attachment disposition and meaningful .pdf filenames. Preview responses use inline disposition. Existing PDF content, watermarking, invoice/estimate numbers and access controls are unchanged.

Validation: backend integration checks admin-only access and named attachment headers for estimates, invoices, receipts and archives. Browser checks cover canvas rendering, file-share success/cancel using a Web Share API stub, desktop download filenames, unchanged URL and Back navigation at mobile/desktop sizes. An actual iOS OS-level share sheet was not automated.
