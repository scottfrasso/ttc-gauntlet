import { buildApp } from "./app.js";

const port = Number(process.env.JANKAIR_PORT ?? 7002);

const app = buildApp();

app
  .listen({ port, host: "0.0.0.0" })
  .then(() => {
    app.log.info(`jankair listening on :${port}`);
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
