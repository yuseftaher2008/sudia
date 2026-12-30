import { randomUUID } from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import { CORS_ORIGINS } from "./lib/env.js";
import { securityHeaders, apiRateLimit } from "./lib/security.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { AuthRepository } from "./auth/repositorys/auth.repository.js";
import { RefreshTokenRepository } from "./auth/repositorys/refresh-token.repository.js";
import { OtpRepository } from "./auth/repositorys/otp.repository.js";
import { OtpService } from "./auth/services/otp.service.js";
import { EmailService } from "./auth/services/email.service.js";
import { TokenService } from "./auth/services/token.service.js";
import { AuthService } from "./auth/services/auth.service.js";
import { createAuthRouter } from "./auth/routes/auth.routes.js";
import { CourseRepository } from "./courses/repositorys/course.repository.js";
import { CourseService } from "./courses/services/course.service.js";
import { createCourseRouter } from "./courses/routes/course.routes.js";
import { TaskRepository } from "./tasks/repositorys/task.repository.js";
import { TaskService } from "./tasks/services/task.service.js";
import { createTaskRouter } from "./tasks/routes/task.routes.js";
import { FileRepository } from "./files/repositorys/file.repository.js";
import { FileService } from "./files/services/file.service.js";
import { createCourseFileRouter, createTaskFileRouter, createFileRouter } from "./files/routes/file.routes.js";
import { AppError } from "./lib/errors.js";

const authRepository = new AuthRepository();
const refreshTokenRepository = new RefreshTokenRepository();
const otpRepository = new OtpRepository();
const otpService = new OtpService(otpRepository);
const emailService = new EmailService();
const tokenService = new TokenService();
const authService = new AuthService(
    authRepository,
    refreshTokenRepository,
    otpService,
    emailService,
    tokenService
);

const courseRepository = new CourseRepository();

const taskRepository = new TaskRepository();
const fileRepository = new FileRepository();

const courseService = new CourseService(courseRepository, fileRepository);
const taskService = new TaskService(taskRepository, courseRepository, fileRepository);
const fileService = new FileService(fileRepository, courseRepository);

export const app = express();

app.disable("x-powered-by");
if (process.env.TRUST_PROXY)
    app.set("trust proxy", Number(process.env.TRUST_PROXY) || 1);
else if (process.env.NODE_ENV === "production")
    logger.warn(
        "TRUST_PROXY is not set: behind a proxy/ALB every client shares the proxy's "
        + "IP, so rate limits apply globally (the API would 429 after 300 requests/15 min "
        + "for ALL users) and logs show the proxy address. Set TRUST_PROXY=1."
    );

app.use(securityHeaders);

// One line per request: method, path, status, duration, request id.
// Bodies are never logged (they contain passwords); the id is echoed back
// as x-request-id so a client report can be matched to server logs.
app.use((req, res, next) => {
    const incoming = req.headers["x-request-id"];
    const reqId = typeof incoming === "string" && /^[\w.-]{1,64}$/.test(incoming)
        ? incoming
        : randomUUID();
    res.setHeader("x-request-id", reqId);
    const start = process.hrtime.bigint();
    res.on("finish", () => {
        const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1e4) / 100;
        logger.info({
            reqId,
            method: req.method,
            path: req.originalUrl.split("?")[0],
            status: res.statusCode,
            durationMs,
            ...(req.userId ? { userId: req.userId } : {}),
        }, "request");
    });
    next();
});

// Health: unauthenticated and mounted BEFORE the rate limiter, so uptime
// monitors and orchestrators can never burn the shared request budget.
// Liveness by default; ?deep=1 also pings the database (readiness).
app.get("/api/health", async (req, res) => {
    const body: Record<string, unknown> = { status: "ok", uptime: Math.round(process.uptime()) };
    if (req.query.deep === undefined) {
        res.json(body);
        return;
    };
    try {
        await prisma.$queryRaw`SELECT 1`;
        body.db = "ok";
        res.json(body);
    } catch (err) {
        logger.error({ err }, "health check: database unreachable");
        res.status(503).json({ status: "degraded", db: "down" });
    };
});

app.use(apiRateLimit);
app.use(express.json({ limit:"10kb" }));
app.use(cookieParser());
app.use(cors({
    origin:CORS_ORIGINS,
    credentials:true,
    methods:["GET","POST","PUT","PATCH","DELETE"],
    allowedHeaders:["Content-Type","Authorization"],
    maxAge:86400,
}));

app.get("/api",(_req,res) => {
    res.json("hello world!")
});

app.use("/api/auth", createAuthRouter(authService, tokenService));
app.use("/api/courses", createCourseRouter(courseService, tokenService));
app.use("/api/tasks", createTaskRouter(taskService, tokenService));
app.use("/api/courses", createCourseFileRouter(fileService, tokenService));
app.use("/api/tasks", createTaskFileRouter(fileService, tokenService));
app.use("/api/files", createFileRouter(fileService, tokenService));

app.use((_req,res) => {
    res.status(404).json({message:"Not found"});
});

app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction) => {
    if (err instanceof AppError){
        res.status(err.status).json({message:err.message});
        return;
    };
    const e = err as {type?:string};
    if (e?.type === "entity.parse.failed"){
        res.status(400).json({message:"Invalid JSON body"});
        return;
    };
    if (e?.type === "entity.too.large"){
        res.status(413).json({message:"Request body too large"});
        return;
    };
    logger.error({ err, msg: "unhandled error" }, "request failed");
    res.status(500).json({message:"Internal server error"});
});
