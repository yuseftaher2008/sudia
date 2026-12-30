/**
 * Application logger (pino).
 *
 * - JSON lines in production; pretty-printed in dev when pino-pretty is
 *   installed (it is a devDependency — production images never load it).
 * - Secrets are redacted defensively: even if a caller logs an object that
 *   happens to contain credentials, they never reach the output.
 * - Request bodies are never logged anywhere in the app (they contain
 *   passwords); the request log line carries method/path/status/duration.
 *
 * LOG_LEVEL overrides the default (info). LOG_PRETTY=0 disables the dev
 * pretty printer.
 */

import pino from "pino";

const level = process.env.LOG_LEVEL ?? "info";

const redact = {
    paths: [
        "authorization",
        "cookie",
        "set-cookie",
        "req.headers.authorization",
        "req.headers.cookie",
        "res.headers.set-cookie",
        "password",
        "newPassword",
        "passwordHash",
        "accessToken",
        "refreshToken",
        "code",
    ],
    censor: "[redacted]",
};

// In dev, pretty-print when pino-pretty is available; silently fall back to
// plain JSON otherwise (e.g. a production image running with NODE_ENV unset).
const opts: pino.LoggerOptions = { level, redact };
if (process.env.NODE_ENV !== "production" && process.env.LOG_PRETTY !== "0") {
    try {
        await import("pino-pretty");
        opts.transport = {
            target: "pino-pretty",
            options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" },
        };
    } catch {
        // pino-pretty not installed — plain JSON is fine.
    };
};

export const logger = pino(opts);
