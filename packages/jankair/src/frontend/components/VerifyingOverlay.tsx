import { useState } from "react";
import { api } from "../lib/api.js";
import { useConfig } from "../lib/config.js";

/**
 * T6 — "Your session is being verified..." interstitial between selecting
 * a flight and reaching the book page.
 *
 * It fires ONCE per browser session: the server stalls the first
 * `/api/verify-session` call for a seeded 2-8s and returns instantly
 * afterwards, and the client remembers the outcome in sessionStorage so
 * later selects don't even flash the overlay.
 */

const VERIFIED_KEY = "jank.sessionVerified";

export function useSessionVerification(): {
  verifying: boolean;
  verify: () => Promise<void>;
} {
  const { traps } = useConfig();
  const [verifying, setVerifying] = useState(false);

  const verify = async () => {
    if (!traps.T6 || sessionStorage.getItem(VERIFIED_KEY) === "1") return;
    setVerifying(true);
    try {
      await api.verifySession();
      sessionStorage.setItem(VERIFIED_KEY, "1");
    } finally {
      setVerifying(false);
    }
  };

  return { verifying, verify };
}

export function VerifyingOverlay(): JSX.Element {
  return (
    <div className="overlay" data-testid="verifying-overlay" role="status" aria-live="polite">
      <div className="overlay-card centered">
        <div className="spinner" aria-hidden="true" />
        <h2>Your session is being verified...</h2>
        <p>Please do not close this window, refresh, or lose faith.</p>
      </div>
    </div>
  );
}
