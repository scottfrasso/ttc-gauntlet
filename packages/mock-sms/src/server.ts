import { buildApp } from "./app.js";

const port = Number(process.env.MOCK_SMS_PORT ?? 7001);

const app = buildApp();

app
  .listen({ port, host: "0.0.0.0" })
  .then(() => {
    app.log.info(`mock-sms listening on :${port}`);
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
