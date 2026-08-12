import { useEffect, useRef, useState } from "react";
import { api, type Flight } from "./api.js";

/**
 * Client half of T4: run a search, render batch 1, then wait the
 * server-dictated `restAfterMs` (seeded 2-6s) before appending batch 2 —
 * the batch the cheapest fare hides in.
 *
 * Shared by /results and the /manage reschedule flow so both surfaces
 * behave identically (T8 reuses the results component).
 */
export interface FlightSearchQuery {
  origin: string;
  destination: string;
  date: string;
  passengers: number;
}

export interface FlightSearchState {
  flights: Flight[];
  loading: boolean;
  /** True while batch 2 is still outstanding. */
  pending: boolean;
  error: string | null;
}

export function useFlightSearch(query: FlightSearchQuery | null): FlightSearchState {
  const [state, setState] = useState<FlightSearchState>({
    flights: [],
    loading: query !== null,
    pending: false,
    error: null,
  });
  const restTimer = useRef<number | undefined>(undefined);

  const { origin, destination, date, passengers } = query ?? {
    origin: "",
    destination: "",
    date: "",
    passengers: 1,
  };
  const active = query !== null;

  useEffect(() => {
    if (!active) {
      setState({ flights: [], loading: false, pending: false, error: null });
      return;
    }

    let cancelled = false;
    setState({ flights: [], loading: true, pending: false, error: null });

    api
      .search({ origin, destination, date, passengers })
      .then((response) => {
        if (cancelled) return;
        const pending = response.pending && Boolean(response.restToken);
        setState({ flights: response.flights, loading: false, pending, error: null });
        if (!pending) return;

        restTimer.current = window.setTimeout(() => {
          api
            .searchRest(response.restToken!)
            .then((rest) => {
              if (cancelled) return;
              setState((current) => ({
                ...current,
                flights: [...current.flights, ...rest.flights],
                pending: false,
              }));
            })
            .catch(() => {
              if (!cancelled) setState((current) => ({ ...current, pending: false }));
            });
        }, response.restAfterMs ?? 2000);
      })
      .catch(() => {
        if (cancelled) return;
        setState({ flights: [], loading: false, pending: false, error: "Search failed. Try again." });
      });

    return () => {
      cancelled = true;
      window.clearTimeout(restTimer.current);
    };
  }, [active, origin, destination, date, passengers]);

  return state;
}
