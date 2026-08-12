import { useState } from "react";
import { useConfig } from "../lib/config.js";

/**
 * T1 — cookie-consent modal on the first page load of a browser session.
 *
 * The overlay is a full-viewport fixed layer above everything, so clicks
 * meant for the page underneath hit the overlay instead until it is
 * dismissed. Consent is remembered in sessionStorage, so it reappears in
 * every fresh browser session (and never twice in one).
 */

const CONSENT_KEY = "jank.cookieConsent";

export function CookieConsent(): JSX.Element | null {
  const { traps } = useConfig();
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(CONSENT_KEY) === "1");

  if (!traps.T1 || dismissed) return null;

  const dismiss = () => {
    sessionStorage.setItem(CONSENT_KEY, "1");
    setDismissed(true);
  };

  return (
    <div className="overlay" data-testid="cookie-consent" role="dialog" aria-modal="true" aria-labelledby="cookie-title">
      <div className="overlay-card">
        <h2 id="cookie-title">We value your privacy (a lot)</h2>
        <p>
          JankAir and 1,412 partners use cookies to remember your seat preference and to
          personalise fare offers. You can change your mind at any time, but not from this
          dialog.
        </p>
        <div className="row">
          <button type="button" className="primary" onClick={dismiss}>
            Accept all cookies
          </button>
          <button type="button" className="secondary" onClick={dismiss}>
            Reject non-essential
          </button>
        </div>
      </div>
    </div>
  );
}
