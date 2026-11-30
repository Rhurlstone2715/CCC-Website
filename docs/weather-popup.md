# Grand Cayman weather popup

Public rentals/category and equipment pages show a small dismissible, non-modal weather card at the top right beneath the site header once per Cayman calendar day per browser. A Weather button in the same position reopens it. The card follows header height changes and scrolling without dimming the page or moving focus on automatic opening. Auto-opening is skipped while a dialog, cart, form input or background tab is active. Admin/account flows do not auto-open weather.

The same-origin GET /api/weather endpoint reads MET Norway Locationforecast compact for George Town (19.2866, -81.3744), a representative Grand Cayman location. No visitor geolocation or personal information is requested. Current conditions are modelled, labelled accordingly, and show source update time. Tomorrow means the next America/Cayman calendar day; the high/low use its available hourly forecast temperatures.

The server caches for at least 15 minutes and honors a later provider Expires header. Concurrent misses share one request. Cached data up to two hours old can be shown with an explicit last-available label if the upstream fails; outdated days and unavailable data are not invented. Upstream timeout is eight seconds. The provider receives a descriptive User-Agent with company contact information.

Data attribution and commercial-use license: MET Norway, CC BY 4.0.
https://www.met.no/en/free-meteorological-data/Licensing-and-crediting
https://api.met.no/doc/TermsOfService

The only browser storage is ccc-weather-seen (Cayman date), used to avoid repeated popups. No additional secrets, workers or subscription are required.

Displayed temperatures (current and forecast) are Fahrenheit; wind speeds are miles per hour. Provider values remain Celsius and km/h internally and are converted for display.
