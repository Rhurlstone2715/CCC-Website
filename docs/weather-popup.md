# Grand Cayman weather popup

Public rentals/category and equipment pages show a small dismissible, non-modal weather card at the top right beneath the site header once per Cayman calendar day per browser. A Weather button in the same position reopens it. The card follows header height changes and scrolling without dimming the page or moving focus on automatic opening. Auto-opening is skipped while a dialog, cart, form input or background tab is active. Admin/account flows do not auto-open weather.

The same-origin GET /api/weather endpoint reads the public Cayman Islands National Weather Service homepage and current-weather page at https://www.weather.gov.ky/. Current readings are labelled West Bay station, with their own observation time. Tomorrow is the next America/Cayman calendar day and uses the official published daily high/low and condition, not hourly model samples. Temperatures stay Fahrenheit; station and forecast wind speeds are converted from knots to mph. No visitor geolocation is requested.

The server caches for ten minutes and shares concurrent fetches. Provider requests time out after eight seconds. Failures pause retries for one minute; cached data up to two hours old can be shown with a last-available label, provided its tomorrow date still matches. Missing or old forecasts show unavailable. Station readings older than three hours are omitted in favor of explicitly labelled today forecast highs/lows. Source timestamps are interpreted in Cayman time. The integration never substitutes another weather provider.

The card links directly to the official source. HTML is parsed server-side into selected plain text/validated numbers; upstream markup and scripts are never sent to the browser. DOM changes may require parser maintenance. No account credentials or API keys are needed.

The only browser storage is ccc-weather-seen (Cayman date), used to avoid repeated popups.
