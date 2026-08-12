import { useEffect, useState } from "react";
import { CookieConsent } from "./components/CookieConsent.js";
import { api, type AppConfig } from "./lib/api.js";
import { ConfigContext } from "./lib/config.js";
import { navigate, useLocation } from "./lib/router.js";
import { BookPage } from "./pages/BookPage.js";
import { ConfirmationPage } from "./pages/ConfirmationPage.js";
import { ManagePage } from "./pages/ManagePage.js";
import { ResultsPage } from "./pages/ResultsPage.js";
import { SearchPage } from "./pages/SearchPage.js";

/**
 * App shell: fetches the trap configuration once per page load, then
 * renders one of five pages. Trap state is deliberately read at load
 * time — reloading the page is how a chaos change takes effect in the
 * SPA.
 */
export function App(): JSX.Element {
  const { path } = useLocation();
  const [config, setConfig] = useState<AppConfig | null>(null);

  useEffect(() => {
    api.config().then(setConfig).catch(() => undefined);
  }, []);

  if (!config) {
    return (
      <main className="shell">
        <p>Loading JankAir...</p>
      </main>
    );
  }

  return (
    <ConfigContext.Provider value={config}>
      <CookieConsent />
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            navigate("/");
          }}
        >
          Jank<span>Air</span>
        </a>
        <nav>
          <a
            href="/"
            onClick={(event) => {
              event.preventDefault();
              navigate("/");
            }}
          >
            Book a flight
          </a>
          <a
            href="/manage"
            onClick={(event) => {
              event.preventDefault();
              navigate("/manage");
            }}
          >
            Manage booking
          </a>
        </nav>
      </header>
      <main className="shell">{renderPage(path)}</main>
      {/* No timezone wording anywhere in the chrome either — nothing on
          the page explains the times. */}
      <footer className="footer">JankAir · fares in EUR · seats non-transferable</footer>
    </ConfigContext.Provider>
  );
}

function renderPage(path: string): JSX.Element {
  switch (path) {
    case "/results":
      return <ResultsPage />;
    case "/book":
      return <BookPage />;
    case "/confirmation":
      return <ConfirmationPage />;
    case "/manage":
      return <ManagePage />;
    case "/":
      return <SearchPage />;
    default:
      return (
        <section className="card">
          <h1>Page not found</h1>
          <p>That page does not exist. It may never have.</p>
        </section>
      );
  }
}
