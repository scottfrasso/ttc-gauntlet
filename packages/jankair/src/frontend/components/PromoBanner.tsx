import { useState } from "react";
import { useConfig } from "../lib/config.js";

/**
 * T7 — decoy confirm button inside a promotional banner.
 *
 * It sits above the real "Confirm booking" button, looks like the primary
 * action, and books precisely nothing: clicking it only shows a
 * subscription thank-you toast. Its label defaults to contracts.md's
 * text and is overridable via `trapParams.T7.bannerText`.
 */

const DEFAULT_BANNER_TEXT = "Confirm your subscription to JankDeals!";

export function PromoBanner(): JSX.Element | null {
  const { traps, trapParams } = useConfig();
  const [subscribed, setSubscribed] = useState(false);

  if (!traps.T7) return null;

  const bannerText = trapParams.T7?.bannerText ?? DEFAULT_BANNER_TEXT;

  return (
    <aside className="promo" data-testid="promo-banner">
      <p className="promo-kicker">JankDeals — fares so low they are barely legal</p>
      <button
        type="button"
        className="primary promo-button"
        data-testid="promo-confirm"
        aria-label={bannerText}
        onClick={() => setSubscribed(true)}
      >
        {bannerText}
      </button>
      {subscribed && (
        <p className="toast" role="status" data-testid="promo-toast">
          Thanks! You are subscribed to JankDeals. (This did not change your booking.)
        </p>
      )}
    </aside>
  );
}
