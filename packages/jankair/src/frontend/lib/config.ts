import { createContext, useContext } from "react";
import type { AppConfig } from "./api.js";

/** Trap configuration fetched once per page load from `/api/config`.
 * Components read it to decide whether their trap is armed. */
export const ConfigContext = createContext<AppConfig | null>(null);

export function useConfig(): AppConfig {
  const config = useContext(ConfigContext);
  if (!config) throw new Error("ConfigContext is not mounted");
  return config;
}
