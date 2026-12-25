import { buildApp } from "./app.js";
import { buildDbPool } from "./db/pool.js";
import { runMigrations } from "./db/migrate.js";
import { PostgresSeminarsRepository } from "./seminars/postgres-repository.js";
import { HttpUserClient } from "./users/client.js";
import { HttpPaymentClient } from "./payments/client.js";
import { HttpMeetingClient } from "./meetings/client.js";
import { HttpNotificationClient } from "./notifications/client.js";
import { HttpAiNotesClient } from "./ainotes/client.js";
import { HttpAuditLogClient } from "./admin/audit-log-client.js";
import { logger } from "./logger.js";

const port = Number(process.env.PORT ?? 3011);

if (!process.env.INTERNAL_SERVICE_TOKEN) {
  logger.fatal("INTERNAL_SERVICE_TOKEN is not set, refusing to start");
  process.exit(1);
}

const dbPool = buildDbPool();
const seminarsRepository = new PostgresSeminarsRepository(dbPool);

runMigrations(dbPool)
  .then(() => {
    const app = buildApp(
      seminarsRepository,
      new HttpUserClient(),
      new HttpPaymentClient(),
      new HttpMeetingClient(),
      new HttpNotificationClient(),
      new HttpAiNotesClient(),
      process.env.INTERNAL_SERVICE_TOKEN,
      new HttpAuditLogClient(),
    );
    // seminars go live and finish on their own
    setInterval(() => {
      app
        .inject({
          method: "POST",
          url: "/internal/seminars/sweep",
          headers: { "x-internal-service-token": process.env.INTERNAL_SERVICE_TOKEN ?? "" },
        })
        .catch((err) => logger.error({ err }, "seminar lifecycle sweep failed"));
    }, 60_000);

    return app.listen({ port, host: "0.0.0.0" }).then(() => app.log.info({ port }, "seminar-service listening"));
  })
  .catch((err) => {
    logger.error({ err }, "seminar-service failed to start");
    process.exit(1);
  });
