import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles.css";

/**
 * SPA entry point. No StrictMode wrapper on purpose: its development
 * double-invocation of effects would fire the search / fare / verify
 * requests twice, and the event log those requests produce is compared
 * byte-for-byte across runs.
 */
createRoot(document.getElementById("root")!).render(<App />);
