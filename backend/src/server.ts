import { app } from "./app.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";

const Port: number = Number(process.env.PORT) || 3000;

const server = app.listen(Port, () => {
    logger.info({ port: Port, env: process.env.NODE_ENV ?? "development" }, "server listening");
});

// Behind load balancers the idle timeout must exceed the LB's (ALB = 60s),
// otherwise the LB reuses a connection the server is already closing.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;

/** Drain in-flight requests, close the pool, exit. 10s hard deadline. */
const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down");

    const force = setTimeout(() => {
        logger.error("shutdown timed out after 10s — forcing exit");
        process.exit(1);
    }, 10_000);
    force.unref();

    server.close(async (closeErr) => {
        try {
            await prisma.$disconnect();
        } catch (dbErr) {
            logger.error({ err: dbErr }, "prisma disconnect failed");
        };
        clearTimeout(force);
        if (closeErr) {
            logger.error({ err: closeErr }, "server close reported an error");
            process.exit(1);
        };
        logger.info("shutdown complete");
        process.exit(0);
    });
    // Node 18.2+: drop idle keep-alive connections immediately instead of
    // waiting for their keepAliveTimeout.
    server.closeIdleConnections?.();
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Crash loudly and let the orchestrator restart us — a half-broken process
// must never keep serving.
process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "uncaughtException");
    process.exit(1);
});
process.on("unhandledRejection", (reason) => {
    logger.fatal({ err: reason }, "unhandledRejection");
    process.exit(1);
});
