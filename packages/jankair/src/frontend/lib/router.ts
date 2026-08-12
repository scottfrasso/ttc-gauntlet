import { useEffect, useState } from "react";

/**
 * ~30-line history router — enough for five pages, and one less
 * dependency between a browser agent and the DOM it has to read.
 * Fastify falls back to index.html for these paths (src/app.ts).
 */

const NAVIGATE_EVENT = "jank:navigate";

export function navigate(to: string): void {
  window.history.pushState({}, "", to);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

function currentLocation(): { path: string; query: URLSearchParams } {
  return {
    path: window.location.pathname,
    query: new URLSearchParams(window.location.search),
  };
}

export function useLocation(): { path: string; query: URLSearchParams } {
  const [location, setLocation] = useState(currentLocation);

  useEffect(() => {
    const update = () => setLocation(currentLocation());
    window.addEventListener("popstate", update);
    window.addEventListener(NAVIGATE_EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(NAVIGATE_EVENT, update);
    };
  }, []);

  return location;
}
