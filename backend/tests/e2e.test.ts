/**
 * Studia backend — end-to-end suite.
 *
 * Run:  npx tsx tests/e2e.test.ts
 *
 * Imports `src/app.ts` directly (composition root) and listens on an
 * ephemeral port, so no dev server / fixed port is needed. Email sending is
 * stubbed at the prototype so OTP flows can be exercised for real without a
 * mailbox; everything else (DB, Supabase Storage, JWT, rate limits) is the
 * real thing.
 *
 * Rate limiting is per-IP, so every case gets its own `X-Forwarded-For`
 * identity (`app.set("trust proxy", 1)`); the rate-limit cases opt into a
 * fixed IP on purpose.
 */

import "dotenv/config";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { StorageClient } from "@supabase/storage-js";

import { app } from "../src/app.js";
import { EmailService } from "../src/auth/services/email.service.js";
import { prisma } from "../src/lib/prisma.js";

// ————————————————————————————————————————————————————————————————
// Email stub — capture OTP codes instead of mailing them
// ————————————————————————————————————————————————————————————————

const verifyOtps = new Map<string, string>();
const resetOtps = new Map<string, string>();

EmailService.prototype.sendVerificationEmail = async function (to, _fullName, code) {
    verifyOtps.set(to, code);
};
EmailService.prototype.sendPasswordResetEmail = async function (to, _fullName, code) {
    resetOtps.set(to, code);
};

// ————————————————————————————————————————————————————————————————
// Tiny test framework
// ————————————————————————————————————————————————————————————————

type Case = { section: string; name: string; fn: () => Promise<void>; needsStorage: boolean };
const cases: Case[] = [];
let currentSection = "boot";

// Cases that actually talk to Supabase Storage (sign PUT confirm stat sweep).
const STORAGE_CASES = new Set([
    "sign mints server-controlled paths under the caller's folder",
    "full course upload flow: sign -> PUT -> confirm -> list -> view -> download",
    "confirm rejects paths that were never uploaded or never minted",
    "the same object cannot be attached twice (409)",
    "task attachments: sign/confirm/list with taskId parent",
    "deleting a task sweeps its files (row + storage)",
    "deleting a course sweeps its files and, with ?tasks=delete, its tasks' files",
    "deleting a course with the default policy keeps tasks and their files",
]);

const section = (name: string) => { currentSection = name; };
const test = (name: string, fn: () => Promise<void>) =>
    cases.push({ section: currentSection, name, fn, needsStorage: STORAGE_CASES.has(name) });

/** True when Supabase Storage answers — otherwise storage cases are blocked, not failed. */
let storageReachable = false;
async function probeStorage(): Promise<boolean> {
    try {
        const res = await fetch(`${process.env.SUPABASE_URL}/storage/v1/bucket`, {
            headers: {
                apikey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
                Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY!}`,
            },
            signal: AbortSignal.timeout(6000),
        });
        return res.ok;
    } catch {
        return false;
    }
}

const eq = (actual: unknown, expected: unknown, label: string) => {
    if (actual !== expected)
        throw new Error(`${label}\n        expected: ${JSON.stringify(expected)}\n        actual:   ${JSON.stringify(actual)}`);
};
const ok = (cond: unknown, label: string) => { if (!cond) throw new Error(label); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ————————————————————————————————————————————————————————————————
// HTTP helper
// ————————————————————————————————————————————————————————————————

// Pointed at the ephemeral port once the app is listening.
let BASE = "";

interface CallOpts {
    body?: unknown;
    raw?: string;
    token?: string;
    ip?: string;
    cookie?: string;
    headers?: Record<string, string>;
}
interface Result {
    status: number;
    body: any;
    headers: Headers;
    text: string;
    setCookies: string[];
}

// One fresh identity per request so no case can trip another's bucket.
let ipCounter = 0;
const nextIp = () => {
    ipCounter += 1;
    return `10.77.${Math.floor(ipCounter / 240)}.${(ipCounter % 240) + 1}`;
};

async function api(method: string, path: string, opts: CallOpts = {}): Promise<Result> {
    const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? nextIp() };
    if (opts.headers) Object.assign(headers, opts.headers);
    if (opts.token) headers["authorization"] = `Bearer ${opts.token}`;
    if (opts.cookie) headers["cookie"] = opts.cookie;

    let payload: string | undefined;
    if (opts.raw !== undefined) {
        payload = opts.raw;
        headers["content-type"] = "application/json";
    } else if (opts.body !== undefined) {
        payload = JSON.stringify(opts.body);
        headers["content-type"] = "application/json";
    }

    const res = await fetch(`${BASE}${path}`, { method, headers, body: payload, redirect: "manual" });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers, text, setCookies: res.headers.getSetCookie() };
}

const cookieOf = (r: Result) => r.setCookies.map((c) => c.split(";")[0]).join("; ");
const cookieAttr = (r: Result, name: string) => r.setCookies.join(" ").toLowerCase().includes(name.toLowerCase());

// ————————————————————————————————————————————————————————————————
// Fixtures
// ————————————————————————————————————————————————————————————————

const PASSWORD = "Str0ng!Passw0rd";
const NEW_PASSWORD = "N3w!Password9";

type TestUser = { id: string; email: string; password: string };
const createdUsers: TestUser[] = [];
const registeredIds: string[] = [];

/** register -> verify (captured OTP) -> login. One IP for the whole flow. */
async function makeUser(label: string) {
    const ip = nextIp();
    const email = `${label}-${++ipCounter}-${randomUUID().slice(0, 8)}@studia-e2e.test`;

    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: `E2E ${label}`, email, password: PASSWORD } });
    eq(reg.status, 201, `${label}: register status`);
    ok(reg.body?.user?.id, `${label}: register returns user.id`);
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });
    registeredIds.push(reg.body.user.id);

    const code = verifyOtps.get(email);
    ok(code, `${label}: verification OTP captured by the email stub`);
    const ver = await api("POST", "/api/auth/verify-email", { ip, body: { email, code } });
    eq(ver.status, 200, `${label}: verify-email status`);

    const login = await api("POST", "/api/auth/login", { ip, body: { email, password: PASSWORD } });
    eq(login.status, 200, `${label}: login status`);
    ok(login.body?.accessToken, `${label}: login returns accessToken`);

    return { id: reg.body.user.id, email, password: PASSWORD, token: login.body.accessToken as string, ip };
}

const storage = new StorageClient(`${process.env.SUPABASE_URL}/storage/v1`, {
    apikey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
    Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY!}`,
});

async function sweepUserFolder(userId: string) {
    const { data } = await storage.from("attachments").list(userId, { limit: 1000 });
    if (data?.length) await storage.from("attachments").remove(data.map((f) => `${userId}/${f.name}`));
}

const objectExists = async (path: string) => {
    const slash = path.lastIndexOf("/");
    const { data } = await storage.from("attachments").list(path.slice(0, slash), { search: path.slice(slash + 1), limit: 100 });
    return !!data?.find((f) => f.name === path.slice(slash + 1));
};

/** sign -> PUT bytes -> confirm; returns the created File row. */
async function uploadFile(opts: {
    parent: "courses" | "tasks";
    parentId: string;
    token: string;
    ip?: string;
    name?: string;
    mime?: string;
    bytes?: Uint8Array;
    claimSize?: number;
}) {
    const name = opts.name ?? "notes.txt";
    const mime = opts.mime ?? "text/plain";
    const bytes = opts.bytes ?? new TextEncoder().encode("hello studia\n");
    const sign = await api("POST", `/api/${opts.parent}/${opts.parentId}/files/urls`, {
        ip: opts.ip, token: opts.token,
        body: { files: [{ name, size: opts.claimSize ?? bytes.byteLength, mime }] },
    });
    eq(sign.status, 201, `sign ${name}`);
    const { path, uploadUrl } = sign.body.uploads[0];

    const put = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "content-type": mime, "x-upsert": "false" },
        body: bytes,
    });
    ok(put.status >= 200 && put.status < 300, `PUT bytes to Supabase for ${name} (got ${put.status})`);

    const confirm = await api("POST", `/api/${opts.parent}/${opts.parentId}/files`, {
        ip: opts.ip, token: opts.token,
        body: { files: [{ path, name, mime }] },
    });
    eq(confirm.status, 201, `confirm ${name}`);
    return { file: confirm.body.files[0], path, uploadUrl };
}

// ————————————————————————————————————————————————————————————————
// 1. Platform: middleware, errors, headers, CORS
// ————————————————————————————————————————————————————————————————

section("platform");

test("GET /api responds", async () => {
    const r = await api("GET", "/api");
    eq(r.status, 200, "status");
    eq(r.body, "hello world!", "body");
});

test("security headers are set and x-powered-by is hidden", async () => {
    const r = await api("GET", "/api");
    ok(r.headers.get("x-content-type-options") === "nosniff", "x-content-type-options: nosniff");
    ok(!!r.headers.get("strict-transport-security"), "HSTS present");
    ok(!!r.headers.get("content-security-policy"), "CSP present");
    ok(!!r.headers.get("x-frame-options"), "x-frame-options present");
    ok(!r.headers.get("x-powered-by"), "x-powered-by removed");
    ok(!!r.headers.get("ratelimit"), "RateLimit draft-7 header present");
});

test("unknown route -> 404 JSON envelope", async () => {
    const r = await api("GET", "/api/definitely-not-a-route");
    eq(r.status, 404, "status");
    eq(r.body?.message, "Not found", "message");
});

test("malformed JSON body -> 400", async () => {
    const r = await api("POST", "/api/courses", { raw: '{"name": ' });
    eq(r.status, 400, "status");
    eq(r.body?.message, "Invalid JSON body", "message");
});

test("body larger than 10 KB -> 413", async () => {
    const r = await api("POST", "/api/courses", { raw: JSON.stringify({ name: "x".repeat(20_000) }) });
    eq(r.status, 413, "status");
    eq(r.body?.message, "Request body too large", "message");
});

test("CORS: allowed origin echoed, foreign origin ignored", async () => {
    const allowed = await api("GET", "/api", { headers: { origin: "http://localhost:5173" } });
    eq(allowed.headers.get("access-control-allow-origin"), "http://localhost:5173", "allowed origin");
    ok(allowed.headers.get("access-control-allow-credentials") === "true", "credentials allowed");

    const foreign = await api("GET", "/api", { headers: { origin: "http://evil.example" } });
    ok(!foreign.headers.get("access-control-allow-origin"), "foreign origin gets no ACAO");
});

test("CORS preflight advertises the allowed methods", async () => {
    const r = await api("OPTIONS", "/api/courses", { headers: { origin: "http://localhost:5173", "access-control-request-method": "POST" } });
    const methods = r.headers.get("access-control-allow-methods") ?? "";
    for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"]) ok(methods.includes(m), `allow-methods includes ${m}`);
});

// ————————————————————————————————————————————————————————————————
// 2. Authentication (FR-01–FR-05)
// ————————————————————————————————————————————————————————————————

section("auth");

test("register creates an unverified user without leaking the hash", async () => {
    const email = `reg-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const r = await api("POST", "/api/auth/register", { body: { fullName: "Reg User", email, password: PASSWORD } });
    eq(r.status, 201, "status");
    const user = r.body.user;
    ok(user.id, "id");
    eq(user.email, email, "email");
    eq(user.fullName, "Reg User", "fullName");
    eq(user.emailVerifiedAt, null, "emailVerifiedAt null");
    ok(user.createdAt && user.updatedAt, "timestamps");
    ok(!("passwordHash" in user), "no passwordHash in the response");
    eq(Object.keys(user).sort().join(","), "createdAt,email,emailVerifiedAt,fullName,id,updatedAt", "exact user shape");
    createdUsers.push({ id: user.id, email, password: PASSWORD });
    registeredIds.push(user.id);
});

test("register rejects a duplicate email with 409", async () => {
    const email = `dup-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const body = { fullName: "Dup User", email, password: PASSWORD };
    eq((await api("POST", "/api/auth/register", { body })).status, 201, "first register");
    const second = await api("POST", "/api/auth/register", { body });
    eq(second.status, 409, "second register status");
    eq(second.body?.message, "Email already in use", "message");
});

test("register rejects weak passwords with a joined 400", async () => {
    const r = await api("POST", "/api/auth/register", {
        body: { fullName: "Weak", email: `weak-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: "short" },
    });
    eq(r.status, 400, "status");
    ok(r.body.message.startsWith("password: "), `field-prefixed message (got "${r.body.message}")`);
    ok(r.body.message.includes("at least 8 characters"), "names the policy");
});

test("register rejects a missing name and unknown fields (strict DTO)", async () => {
    const noName = await api("POST", "/api/auth/register", { body: { email: `n-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: PASSWORD } });
    eq(noName.status, 400, "missing name status");
    ok(noName.body.message.startsWith("fullName: "), `fullName-prefixed (got "${noName.body.message}")`);

    const extra = await api("POST", "/api/auth/register", {
        body: { fullName: "X", email: `x-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: PASSWORD, role: "admin" },
    });
    eq(extra.status, 400, "unknown field status");
});

test("verify-email: wrong code 400, correct code 200, unknown email 400", async () => {
    const ip = nextIp();
    const email = `ver-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: "Verify", email, password: PASSWORD } });
    eq(reg.status, 201, "register");
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });

    const wrong = await api("POST", "/api/auth/verify-email", { ip, body: { email, code: "000000" } });
    eq(wrong.status, 400, "wrong code status");

    const unknown = await api("POST", "/api/auth/verify-email", { ip, body: { email: `nope-${randomUUID().slice(0, 8)}@studia-e2e.test`, code: "123456" } });
    eq(unknown.status, 400, "unknown email status");
    eq(unknown.body?.message, "Invalid verification request", "unknown email message");

    const code = verifyOtps.get(email)!;
    const good = await api("POST", "/api/auth/verify-email", { ip, body: { email, code } });
    eq(good.status, 200, "correct code status");
    ok(good.body.user.emailVerifiedAt, "emailVerifiedAt set");

    // idempotent: verifying again is a no-op, even with a bogus code
    const again = await api("POST", "/api/auth/verify-email", { ip, body: { email, code: "000000" } });
    eq(again.status, 200, "already verified -> 200");
    eq(again.body.user.emailVerifiedAt, good.body.user.emailVerifiedAt, "verification stamp unchanged");
});

test("verify-email locks out after 5 bad attempts", async () => {
    const ip = nextIp();
    const email = `lock-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: "Lock", email, password: PASSWORD } });
    eq(reg.status, 201, "register");
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });

    for (let i = 0; i < 5; i++) {
        const r = await api("POST", "/api/auth/verify-email", { ip, body: { email, code: "000000" } });
        eq(r.status, 400, `bad attempt ${i + 1} status`);
    }
    const sixth = await api("POST", "/api/auth/verify-email", { ip, body: { email, code: "000000" } });
    eq(sixth.status, 400, "6th attempt status");
    ok(sixth.body.message.includes("max attempts exceeded"), `lockout message (got "${sixth.body.message}")`);

    // the code row is gone, so even the real code no longer works
    const code = verifyOtps.get(email)!;
    const real = await api("POST", "/api/auth/verify-email", { ip, body: { email, code } });
    eq(real.status, 400, "real code after lockout");
});

test("resend-verification does not enumerate accounts", async () => {
    const ip = nextIp();
    const email = `res-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: "Resend", email, password: PASSWORD } });
    eq(reg.status, 201, "register");
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });

    const known = await api("POST", "/api/auth/resend-verification", { ip, body: { email } });
    eq(known.status, 200, "known email status");

    const unknown = await api("POST", "/api/auth/resend-verification", { ip, body: { email: `ghost-${randomUUID().slice(0, 8)}@studia-e2e.test` } });
    eq(unknown.status, 200, "unknown email status");
    eq(unknown.body?.message, known.body?.message, "identical message for both");

    const verified = await api("POST", "/api/auth/resend-verification", { ip, body: { email } });
    ok(verifyOtps.get(email), "a new code was issued for the unverified account");

    // now verify and expect 403 on resend
    const code = verifyOtps.get(email)!;
    await api("POST", "/api/auth/verify-email", { ip, body: { email, code } });
    const after = await api("POST", "/api/auth/resend-verification", { ip, body: { email } });
    eq(after.status, 403, "already verified -> 403");
    eq(after.body?.message, "Email already verified", "message");
    eq(verified.status, 200, "resend before verification -> 200");
});

test("login is blocked until the email is verified", async () => {
    const ip = nextIp();
    const email = `unver-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: "Unverified", email, password: PASSWORD } });
    eq(reg.status, 201, "register");
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });

    const r = await api("POST", "/api/auth/login", { ip, body: { email, password: PASSWORD } });
    eq(r.status, 403, "status");
    eq(r.body?.message, "Email not verified", "message");
});

test("login failures are indistinguishable (no user enumeration)", async () => {
    const ip = nextIp();
    const email = `enum-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: "Enum", email, password: PASSWORD } });
    eq(reg.status, 201, "register");
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });

    const wrongPassword = await api("POST", "/api/auth/login", { ip, body: { email, password: "Wr0ng!Passw0rd" } });
    const unknownEmail = await api("POST", "/api/auth/login", { ip, body: { email: `ghost-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: PASSWORD } });
    eq(wrongPassword.status, 401, "wrong password status");
    eq(unknownEmail.status, 401, "unknown email status");
    eq(wrongPassword.body?.message, unknownEmail.body?.message, "identical 401 message");
});

test("login returns a scoped, signed 15-minute access token", async () => {
    const user = await makeUser("login");
    const r = await api("POST", "/api/auth/login", { body: { email: user.email, password: PASSWORD } });
    eq(r.status, 200, "status");
    ok(r.body.accessToken, "accessToken");
    eq(r.body.user.id, user.id, "user id");

    const setCookie = r.setCookies.join(" ");
    ok(setCookie.toLowerCase().includes("refreshtoken="), "refreshToken cookie set");
    ok(setCookie.toLowerCase().includes("httponly"), "cookie is httpOnly");
    ok(setCookie.toLowerCase().includes("samesite=strict"), "cookie is sameSite=strict");
    ok(setCookie.toLowerCase().includes("path=/api/auth"), "cookie path scoped to /api/auth");

    const payload = jwt.verify(r.body.accessToken, process.env.JWT_SECRET!) as jwt.JwtPayload;
    eq(payload.sub, user.id, "sub = user id");
    ok((payload.exp! - payload.iat) === 900, `token TTL is 15 min (got ${payload.exp! - payload.iat}s)`);
});

test("GET /me requires a valid bearer token", async () => {
    const user = await makeUser("me");

    const missing = await api("GET", "/api/auth/me");
    eq(missing.status, 401, "missing token");
    eq(missing.body?.message, "Missing access token", "message");

    const garbage = await api("GET", "/api/auth/me", { token: "not.a.jwt" });
    eq(garbage.status, 401, "garbage token");
    eq(garbage.body?.message, "Invalid or expired access token", "message");

    const okRes = await api("GET", "/api/auth/me", { token: user.token });
    eq(okRes.status, 200, "valid token");
    eq(okRes.body.user.id, user.id, "same user");
    ok(!("passwordHash" in okRes.body.user), "no passwordHash");
    eq(okRes.body.user.email, user.email, "email");
});

test("refresh rotates the token and revokes on reuse (theft detection)", async () => {
    const user = await makeUser("refresh");
    const ip = nextIp();

    const noCookie = await api("POST", "/api/auth/refresh", { ip });
    eq(noCookie.status, 401, "no cookie");
    eq(noCookie.body?.message, "Missing refresh token", "message");

    const login = await api("POST", "/api/auth/login", { ip, body: { email: user.email, password: PASSWORD } });
    eq(login.status, 200, "login");
    const first = cookieOf(login);

    const rotated = await api("POST", "/api/auth/refresh", { ip, cookie: first });
    eq(rotated.status, 200, "refresh with valid cookie");
    ok(rotated.body.accessToken, "new access token");
    const second = cookieOf(rotated);
    ok(second && second !== first, "cookie rotated");
    ok((await api("GET", "/api/auth/me", { token: rotated.body.accessToken })).status === 200, "new access token works");

    // replaying the consumed token = theft signal -> every session dies
    const reuse = await api("POST", "/api/auth/refresh", { ip, cookie: first });
    eq(reuse.status, 401, "reuse detected");
    eq(reuse.body?.message, "Refresh token reuse detected", "message");

    const afterTheft = await api("POST", "/api/auth/refresh", { ip, cookie: second });
    eq(afterTheft.status, 401, "sibling session revoked too");
});

test("logout revokes the session and clears the cookie", async () => {
    const user = await makeUser("logout");
    const ip = nextIp();

    const login = await api("POST", "/api/auth/login", { ip, body: { email: user.email, password: PASSWORD } });
    const cookie = cookieOf(login);

    const out = await api("POST", "/api/auth/logout", { ip, cookie });
    eq(out.status, 200, "status");
    eq(out.body?.message, "Logged out", "message");
    ok(out.setCookies.some((c) => /^refreshToken=;/.test(c)), `cookie cleared (got ${JSON.stringify(out.setCookies)})`);

    const after = await api("POST", "/api/auth/refresh", { ip, cookie });
    eq(after.status, 401, "refresh after logout fails");
});

test("forgot-password answers identically for known and unknown emails", async () => {
    const ip = nextIp();
    const email = `forgot-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const reg = await api("POST", "/api/auth/register", { ip, body: { fullName: "Forgot", email, password: PASSWORD } });
    eq(reg.status, 201, "register");
    createdUsers.push({ id: reg.body.user.id, email, password: PASSWORD });

    const known = await api("POST", "/api/auth/forgot-password", { ip, body: { email } });
    const unknown = await api("POST", "/api/auth/forgot-password", { ip, body: { email: `ghost-${randomUUID().slice(0, 8)}@studia-e2e.test` } });
    eq(known.status, 200, "known status");
    eq(unknown.status, 200, "unknown status");
    eq(unknown.body?.message, known.body?.message, "identical message");
    ok(resetOtps.get(email), "reset code captured for the known account");
});

test("password reset: check -> reset -> old password dies, tokens revoked", async () => {
    const user = await makeUser("reset");

    // The strict limiter allows 5 requests / 15 min per IP, and this flow
    // makes 9 credential calls — so each call gets its own IP identity
    // (nothing here is IP-bound: the OTP is per user, not per client).
    // a live session that must die with the reset
    const login = await api("POST", "/api/auth/login", { body: { email: user.email, password: PASSWORD } });
    const staleCookie = cookieOf(login);

    await api("POST", "/api/auth/forgot-password", { body: { email: user.email } });
    const code = resetOtps.get(user.email)!;
    ok(code, "reset code captured");

    const bad = await api("POST", "/api/auth/verify-reset-code", { body: { email: user.email, code: "000000" } });
    eq(bad.status, 400, "wrong code");

    const good = await api("POST", "/api/auth/verify-reset-code", { body: { email: user.email, code } });
    eq(good.status, 200, "correct code");
    eq(good.body?.message, "Code valid", "message");

    // checkOtp must not consume the code
    const again = await api("POST", "/api/auth/verify-reset-code", { body: { email: user.email, code } });
    eq(again.status, 200, "code still valid after check (not consumed)");

    const weak = await api("POST", "/api/auth/reset-password", { body: { email: user.email, code, newPassword: "12345678" } });
    eq(weak.status, 400, "weak new password rejected");

    const reset = await api("POST", "/api/auth/reset-password", { body: { email: user.email, code, newPassword: NEW_PASSWORD } });
    eq(reset.status, 200, "reset status");
    eq(reset.body?.message, "Password updated", "message");

    const oldLogin = await api("POST", "/api/auth/login", { body: { email: user.email, password: PASSWORD } });
    eq(oldLogin.status, 401, "old password no longer works");

    const newLogin = await api("POST", "/api/auth/login", { body: { email: user.email, password: NEW_PASSWORD } });
    eq(newLogin.status, 200, "new password works");

    const stale = await api("POST", "/api/auth/refresh", { cookie: staleCookie });
    eq(stale.status, 401, "pre-reset refresh token revoked");
});

test("reset-password rejects a wrong code and a weak code shape", async () => {
    const user = await makeUser("resetbad");
    const ip = nextIp();
    await api("POST", "/api/auth/forgot-password", { ip, body: { email: user.email } });

    const wrong = await api("POST", "/api/auth/reset-password", { ip, body: { email: user.email, code: "000000", newPassword: NEW_PASSWORD } });
    eq(wrong.status, 400, "wrong code");

    const shape = await api("POST", "/api/auth/reset-password", { ip, body: { email: user.email, code: "abc", newPassword: NEW_PASSWORD } });
    eq(shape.status, 400, "malformed code");

    const stillOld = await api("POST", "/api/auth/login", { ip, body: { email: user.email, password: PASSWORD } });
    eq(stillOld.status, 200, "password unchanged after failed resets");
});

// ————————————————————————————————————————————————————————————————
// 3. Rate limits
// ————————————————————————————————————————————————————————————————

section("rate limits");

test("general ceiling: 300 requests / 15 min per IP", async () => {
    const ip = "10.99.1.10";
    let last = 0;
    for (let i = 1; i <= 300; i++) last = (await api("GET", "/api", { ip })).status;
    eq(last, 200, "request #300 still allowed");

    const blocked = await api("GET", "/api", { ip });
    eq(blocked.status, 429, "request #301 is rate limited");
    eq(blocked.body?.message, "Too many requests, please try again later", "message");
    ok(!!blocked.headers.get("ratelimit"), "RateLimit header on the 429");
});

test("/api/auth ceiling: 30 requests / 15 min per IP", async () => {
    const ip = "10.99.1.11";
    let last = 0;
    for (let i = 1; i <= 30; i++) last = (await api("POST", "/api/auth/refresh", { ip })).status;
    eq(last, 401, "request #30 reaches the handler (missing cookie)");

    const blocked = await api("POST", "/api/auth/refresh", { ip });
    eq(blocked.status, 429, "request #31 is rate limited");
});

test("strict ceiling: 5 login attempts / 15 min per IP", async () => {
    const ip = "10.99.1.12";
    const body = { email: `brute-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: PASSWORD };
    let last = 0;
    for (let i = 1; i <= 5; i++) last = (await api("POST", "/api/auth/login", { ip, body })).status;
    eq(last, 401, "attempt #5 still reaches the handler");

    const blocked = await api("POST", "/api/auth/login", { ip, body });
    eq(blocked.status, 429, "attempt #6 is rate limited");
});

// ————————————————————————————————————————————————————————————————
// 4. Courses (FR-06–FR-09)
// ————————————————————————————————————————————————————————————————

section("courses");

test("course CRUD + list envelope + ownership", async () => {
    const a = await makeUser("coursesA");
    const b = await makeUser("coursesB");

    const created = await api("POST", "/api/courses", { token: a.token, body: { name: "Linear Algebra", courseCode: "MATH-101", instructor: "Dr. Noor" } });
    eq(created.status, 201, "create status");
    const course = created.body.course;
    ok(course.id, "id");
    eq(course.userId, a.id, "owned by caller");
    eq(course.name, "Linear Algebra", "name");
    eq(course.courseCode, "MATH-101", "courseCode");
    eq(course.instructor, "Dr. Noor", "instructor");
    eq(course._count?.tasks, 0, "task count starts at 0");

    const listA = await api("GET", "/api/courses", { token: a.token });
    eq(listA.status, 200, "list status");
    ok(Array.isArray(listA.body.courses), "envelope {courses}");
    ok(listA.body.courses.some((c: any) => c.id === course.id), "created course listed");
    ok(listA.body.courses.every((c: any) => c.userId === a.id), "only own courses");

    const listB = await api("GET", "/api/courses", { token: b.token });
    ok(!listB.body.courses.some((c: any) => c.id === course.id), "other user cannot see it");
    eq(listB.body.courses.length, 0, "other user's list is empty");
});

test("course list is ordered by createdAt desc and carries _count.tasks", async () => {
    const user = await makeUser("coursesOrder");
    for (const name of ["Alpha", "Beta", "Gamma"]) {
        const r = await api("POST", "/api/courses", { token: user.token, body: { name } });
        eq(r.status, 201, `create ${name}`);
        await sleep(10);
    }
    const list = await api("GET", "/api/courses", { token: user.token });
    eq(list.body.courses.map((c: any) => c.name).join(","), "Gamma,Beta,Alpha", "createdAt desc order");
    ok(list.body.courses.every((c: any) => typeof c._count?.tasks === "number"), "_count.tasks present");

    // link one task and confirm the count moves
    const task = await api("POST", "/api/tasks", { token: user.token, body: { title: "Read ch.1", courseId: list.body.courses[0].id } });
    eq(task.status, 201, "task create");
    const after = await api("GET", "/api/courses", { token: user.token });
    eq(after.body.courses[0]._count.tasks, 1, "_count.tasks updated");
});

test("course create validation (Zod strict, joined 400 messages)", async () => {
    const user = await makeUser("coursesVal");

    const missingName = await api("POST", "/api/courses", { token: user.token, body: {} });
    eq(missingName.status, 400, "missing name");
    ok(missingName.body.message.startsWith("name: "), `field prefix (got "${missingName.body.message}")`);

    const blankName = await api("POST", "/api/courses", { token: user.token, body: { name: "   " } });
    eq(blankName.status, 400, "blank name");

    const longName = await api("POST", "/api/courses", { token: user.token, body: { name: "x".repeat(201) } });
    eq(longName.status, 400, "name > 200");

    const longCode = await api("POST", "/api/courses", { token: user.token, body: { name: "ok", courseCode: "y".repeat(51) } });
    eq(longCode.status, 400, "courseCode > 50");

    const unknownField = await api("POST", "/api/courses", { token: user.token, body: { name: "ok", color: "red" } });
    eq(unknownField.status, 400, "unknown field rejected");

    const noAuth = await api("POST", "/api/courses", { body: { name: "ok" } });
    eq(noAuth.status, 401, "unauthenticated create");
});

test("course patch: partial update, null clears, empty body and bad params rejected", async () => {
    const user = await makeUser("coursesPatch");
    const created = await api("POST", "/api/courses", { token: user.token, body: { name: "Physics" } });
    const id = created.body.course.id;

    const partial = await api("PATCH", `/api/courses/${id}`, { token: user.token, body: { courseCode: "PHY-202" } });
    eq(partial.status, 200, "partial update");
    eq(partial.body.course.name, "Physics", "untouched field kept");
    eq(partial.body.course.courseCode, "PHY-202", "updated field");

    const cleared = await api("PATCH", `/api/courses/${id}`, { token: user.token, body: { courseCode: null, instructor: null } });
    eq(cleared.status, 200, "null clears");
    eq(cleared.body.course.courseCode, null, "courseCode cleared");

    const empty = await api("PATCH", `/api/courses/${id}`, { token: user.token, body: {} });
    eq(empty.status, 400, "empty body");
    ok(empty.body.message.startsWith("body: "), `body-prefixed (got "${empty.body.message}")`);

    const unknown = await api("PATCH", `/api/courses/${id}`, { token: user.token, body: { name: "x", bogus: 1 } });
    eq(unknown.status, 400, "unknown field");

    const badUuid = await api("PATCH", "/api/courses/not-a-uuid", { token: user.token, body: { name: "x" } });
    eq(badUuid.status, 400, "bad uuid param");

    const notFound = await api("PATCH", `/api/courses/${randomUUID()}`, { token: user.token, body: { name: "x" } });
    eq(notFound.status, 404, "unknown course");
});

test("course ownership: foreign courses are 404, never 403", async () => {
    const a = await makeUser("coursesOwnA");
    const b = await makeUser("coursesOwnB");
    const created = await api("POST", "/api/courses", { token: a.token, body: { name: "Secret Course" } });
    const id = created.body.course.id;

    const patch = await api("PATCH", `/api/courses/${id}`, { token: b.token, body: { name: "Hacked" } });
    eq(patch.status, 404, "foreign PATCH -> 404");
    eq(patch.body?.message, "Course not found", "message");

    const del = await api("DELETE", `/api/courses/${id}`, { token: b.token });
    eq(del.status, 404, "foreign DELETE -> 404");

    const untouched = await api("GET", "/api/courses", { token: a.token });
    eq(untouched.body.courses[0].name, "Secret Course", "course unchanged");
});

test("course delete keeps linked tasks by default (FR-09)", async () => {
    const user = await makeUser("coursesKeep");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Keep Course" } })).body.course;
    for (const title of ["Task 1", "Task 2"]) {
        eq((await api("POST", "/api/tasks", { token: user.token, body: { title, courseId: course.id } })).status, 201, `create ${title}`);
    }

    const del = await api("DELETE", `/api/courses/${course.id}`, { token: user.token });
    eq(del.status, 200, "delete status");
    eq(del.body?.message, "Course deleted", "message");
    eq(del.body?.deletedTasks, 0, "deletedTasks 0");

    const tasks = await api("GET", "/api/tasks", { token: user.token });
    eq(tasks.body.tasks.length, 2, "tasks survive");
    ok(tasks.body.tasks.every((t: any) => t.courseId === null), "tasks are unlinked");
    const list = await api("GET", "/api/courses", { token: user.token });
    eq(list.body.courses.length, 0, "course gone");
});

test("course delete with ?tasks=delete removes linked tasks too", async () => {
    const user = await makeUser("coursesDelete");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Delete Course" } })).body.course;
    for (const title of ["Task A", "Task B", "Task C"]) {
        eq((await api("POST", "/api/tasks", { token: user.token, body: { title, courseId: course.id } })).status, 201, `create ${title}`);
    }

    const del = await api("DELETE", `/api/courses/${course.id}?tasks=delete`, { token: user.token });
    eq(del.status, 200, "delete status");
    eq(del.body?.deletedTasks, 3, "deletedTasks 3");

    const tasks = await api("GET", "/api/tasks", { token: user.token });
    eq(tasks.body.tasks.length, 0, "tasks removed");
});

test("course delete policy query is strict", async () => {
    const user = await makeUser("coursesPolicy");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Policy" } })).body.course;

    const bad = await api("DELETE", `/api/courses/${course.id}?tasks=maybe`, { token: user.token });
    eq(bad.status, 400, "invalid enum -> 400");

    const unknownKey = await api("DELETE", `/api/courses/${course.id}?force=1`, { token: user.token });
    eq(unknownKey.status, 400, "unknown query key -> 400 (strict DTO)");

    const still = await api("GET", "/api/courses", { token: user.token });
    eq(still.body.courses.length, 1, "course not deleted by rejected requests");

    const gone = await api("DELETE", `/api/courses/${course.id}`, { token: user.token });
    eq(gone.status, 200, "default policy works");
    const twice = await api("DELETE", `/api/courses/${course.id}`, { token: user.token });
    eq(twice.status, 404, "second delete -> 404");
});

// ————————————————————————————————————————————————————————————————
// 5. Tasks (FR-10–FR-17)
// ————————————————————————————————————————————————————————————————

section("tasks");

test("task create defaults and dueDate serialization", async () => {
    const user = await makeUser("tasksCreate");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Task Course" } })).body.course;

    const minimal = await api("POST", "/api/tasks", { token: user.token, body: { title: "Bare minimum" } });
    eq(minimal.status, 201, "minimal create");
    const task = minimal.body.task;
    eq(task.priority, "MEDIUM", "priority defaults to MEDIUM");
    eq(task.completed, false, "completed defaults to false");
    eq(task.courseId, null, "no course");
    eq(task.description, null, "no description");
    eq(task.dueDate, null, "no due date");
    eq(task.userId, user.id, "owned by caller");

    const full = await api("POST", "/api/tasks", {
        token: user.token,
        body: { title: "Full task", description: "  details  ", courseId: course.id, dueDate: "2026-12-20", priority: "HIGH" },
    });
    eq(full.status, 201, "full create");
    eq(full.body.task.priority, "HIGH", "priority");
    eq(full.body.task.courseId, course.id, "course link");
    eq(full.body.task.description, "details", "description trimmed");
    ok(full.body.task.dueDate.startsWith("2026-12-20T00:00:00"), `dueDate is ISO midnight (got ${full.body.task.dueDate})`);

    const blankDesc = await api("POST", "/api/tasks", { token: user.token, body: { title: "Blank desc", description: "   " } });
    eq(blankDesc.status, 201, "blank description accepted");
    eq(blankDesc.body.task.description, null, "blank description normalized to null");
});

test("task create validation", async () => {
    const user = await makeUser("tasksVal");

    const cases: [string, unknown][] = [
        ["missing title", {}],
        ["blank title", { title: "   " }],
        ["long title", { title: "x".repeat(201) }],
        ["long description", { title: "t", description: "x".repeat(2001) }],
        ["bad dueDate", { title: "t", dueDate: "20/12/2026" }],
        ["non-ISO dueDate", { title: "t", dueDate: "2026-12-20T10:00:00Z" }],
        ["bad priority", { title: "t", priority: "URGENT" }],
        ["bad courseId", { title: "t", courseId: "nope" }],
        ["unknown field", { title: "t", owner: "me" }],
    ];
    for (const [label, body] of cases) {
        const r = await api("POST", "/api/tasks", { token: user.token, body });
        eq(r.status, 400, `${label} -> 400 (got ${r.status}: ${JSON.stringify(r.body)})`);
    }

    const noAuth = await api("POST", "/api/tasks", { body: { title: "t" } });
    eq(noAuth.status, 401, "unauthenticated create");
});

test("linking a task to a foreign course is 404", async () => {
    const a = await makeUser("tasksLinkA");
    const b = await makeUser("tasksLinkB");
    const course = (await api("POST", "/api/courses", { token: a.token, body: { name: "A's course" } })).body.course;

    const create = await api("POST", "/api/tasks", { token: b.token, body: { title: "Sneaky", courseId: course.id } });
    eq(create.status, 404, "create with foreign course");
    eq(create.body?.message, "Course not found", "message");

    const own = (await api("POST", "/api/tasks", { token: b.token, body: { title: "Own task" } })).body.task;
    const relink = await api("PATCH", `/api/tasks/${own.id}`, { token: b.token, body: { courseId: course.id } });
    eq(relink.status, 404, "PATCH with foreign course");
});

test("task list filters (course / status / priority) and strict query", async () => {
    const user = await makeUser("tasksFilter");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Filter course" } })).body.course;

    const t1 = (await api("POST", "/api/tasks", { token: user.token, body: { title: "todo low", courseId: course.id, priority: "LOW" } })).body.task;
    const t2 = (await api("POST", "/api/tasks", { token: user.token, body: { title: "done high", priority: "HIGH" } })).body.task;
    await api("PATCH", `/api/tasks/${t2.id}`, { token: user.token, body: { completed: true } });
    await api("POST", "/api/tasks", { token: user.token, body: { title: "todo medium" } });

    const all = await api("GET", "/api/tasks", { token: user.token });
    eq(all.body.tasks.length, 3, "all tasks");

    const byCourse = await api("GET", `/api/tasks?courseId=${course.id}`, { token: user.token });
    eq(byCourse.body.tasks.length, 1, "courseId filter");
    eq(byCourse.body.tasks[0].id, t1.id, "right task");

    const done = await api("GET", "/api/tasks?status=done", { token: user.token });
    eq(done.body.tasks.length, 1, "status=done filter");
    eq(done.body.tasks[0].id, t2.id, "right task");

    const todo = await api("GET", "/api/tasks?status=todo", { token: user.token });
    eq(todo.body.tasks.length, 2, "status=todo filter");

    const high = await api("GET", "/api/tasks?priority=HIGH", { token: user.token });
    eq(high.body.tasks.length, 1, "priority=HIGH filter");

    const combo = await api("GET", `/api/tasks?courseId=${course.id}&status=todo&priority=LOW`, { token: user.token });
    eq(combo.body.tasks.length, 1, "combined filters");

    const emptyCombo = await api("GET", `/api/tasks?courseId=${course.id}&status=done`, { token: user.token });
    eq(emptyCombo.body.tasks.length, 0, "filters can combine to nothing");

    const badStatus = await api("GET", "/api/tasks?status=finished", { token: user.token });
    eq(badStatus.status, 400, "bad status enum");

    const badCourse = await api("GET", "/api/tasks?courseId=nope", { token: user.token });
    eq(badCourse.status, 400, "bad courseId");

    const unknownKey = await api("GET", "/api/tasks?sort=title", { token: user.token });
    eq(unknownKey.status, 400, "unknown query key (strict DTO)");

    const other = await makeUser("tasksFilterOther");
    const foreignCourse = await api("GET", `/api/tasks?courseId=${course.id}`, { token: other.token });
    eq(foreignCourse.status, 200, "foreign courseId filter is a scope, not an error");
    eq(foreignCourse.body.tasks.length, 0, "no cross-user leak");
});

test("task list order: dueDate asc (nulls last), then createdAt desc", async () => {
    const user = await makeUser("tasksOrder");
    const add = async (title: string, dueDate: string | null) => {
        const r = await api("POST", "/api/tasks", { token: user.token, body: dueDate ? { title, dueDate } : { title } });
        eq(r.status, 201, `create ${title}`);
        await sleep(12);
    };

    await add("late", "2026-12-31");
    await add("early", "2026-12-01");
    await add("no-due", null);
    await add("same-day-older", "2026-12-05");
    await add("same-day-newer", "2026-12-05");

    const list = await api("GET", "/api/tasks", { token: user.token });
    eq(list.body.tasks.map((t: any) => t.title).join(","),
        "early,same-day-newer,same-day-older,late,no-due",
        "ordering (due date asc, nulls last, newest first within a day)");
});

test("task patch: complete/reopen, edit, unlink, and guards", async () => {
    const user = await makeUser("tasksPatch");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Patch course" } })).body.course;
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "Patching", courseId: course.id, dueDate: "2026-12-20" } })).body.task;

    const done = await api("PATCH", `/api/tasks/${task.id}`, { token: user.token, body: { completed: true } });
    eq(done.status, 200, "complete");
    eq(done.body.task.completed, true, "completed true");
    eq(done.body.task.title, "Patching", "untouched field kept");

    const reopened = await api("PATCH", `/api/tasks/${task.id}`, { token: user.token, body: { completed: false } });
    eq(reopened.body.task.completed, false, "reopen");

    const edit = await api("PATCH", `/api/tasks/${task.id}`, { token: user.token, body: { title: "Renamed", description: "new", priority: "LOW", dueDate: null } });
    eq(edit.status, 200, "edit");
    eq(edit.body.task.title, "Renamed", "title");
    eq(edit.body.task.priority, "LOW", "priority");
    eq(edit.body.task.dueDate, null, "dueDate cleared");

    const unlink = await api("PATCH", `/api/tasks/${task.id}`, { token: user.token, body: { courseId: null } });
    eq(unlink.body.task.courseId, null, "course unlinked");

    const empty = await api("PATCH", `/api/tasks/${task.id}`, { token: user.token, body: {} });
    eq(empty.status, 400, "empty body -> 400");

    const badUuid = await api("PATCH", "/api/tasks/not-a-uuid", { token: user.token, body: { title: "x" } });
    eq(badUuid.status, 400, "bad uuid -> 400");

    const unknownTask = await api("PATCH", `/api/tasks/${randomUUID()}`, { token: user.token, body: { title: "x" } });
    eq(unknownTask.status, 404, "unknown task -> 404");
});

test("task ownership: foreign tasks are 404", async () => {
    const a = await makeUser("tasksOwnA");
    const b = await makeUser("tasksOwnB");
    const task = (await api("POST", "/api/tasks", { token: a.token, body: { title: "Private task" } })).body.task;

    const patch = await api("PATCH", `/api/tasks/${task.id}`, { token: b.token, body: { completed: true } });
    eq(patch.status, 404, "foreign PATCH");
    eq(patch.body?.message, "Task not found", "message");

    const del = await api("DELETE", `/api/tasks/${task.id}`, { token: b.token });
    eq(del.status, 404, "foreign DELETE");

    const still = await api("GET", "/api/tasks", { token: a.token });
    eq(still.body.tasks.length, 1, "task untouched");
});

test("task delete", async () => {
    const user = await makeUser("tasksDelete");
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "Doomed" } })).body.task;

    const del = await api("DELETE", `/api/tasks/${task.id}`, { token: user.token });
    eq(del.status, 200, "delete status");
    eq(del.body?.message, "Task deleted", "message");

    const twice = await api("DELETE", `/api/tasks/${task.id}`, { token: user.token });
    eq(twice.status, 404, "second delete -> 404");
});

// ————————————————————————————————————————————————————————————————
// 6. Files (FR-18–FR-23)
// ————————————————————————————————————————————————————————————————

section("files");

test("sign mints server-controlled paths under the caller's folder", async () => {
    const user = await makeUser("filesSign");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Sign course" } })).body.course;

    const r = await api("POST", `/api/courses/${course.id}/files/urls`, {
        token: user.token,
        body: { files: [{ name: "lecture.pdf", size: 1024, mime: "application/pdf" }, { name: "notes.txt", size: 10, mime: "text/plain" }] },
    });
    eq(r.status, 201, "status");
    eq(r.body.uploads.length, 2, "one entry per file");
    for (const up of r.body.uploads) {
        ok(up.path.startsWith(`${user.id}/`), `path minted under the user folder (${up.path})`);
        ok(/\.(pdf|txt)$/.test(up.path), `extension preserved (${up.path})`);
        ok(up.uploadUrl.startsWith("https://"), "signed upload URL");
        ok(up.token, "upload token");
    }
    ok(!r.body.uploads[0].path.includes("lecture.pdf"), "client filename never becomes the path");
});

test("file metadata validation (FR-20)", async () => {
    const user = await makeUser("filesVal");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Validation course" } })).body.course;
    const url = `/api/courses/${course.id}/files/urls`;

    const badExt = await api("POST", url, { token: user.token, body: { files: [{ name: "virus.exe", size: 10, mime: "text/plain" }] } });
    eq(badExt.status, 400, "bad extension");
    ok(badExt.body.message.includes("Allowed types: PDF, PNG, JPG, DOCX, TXT"), `names allowed types (got "${badExt.body.message}")`);

    const badMime = await api("POST", url, { token: user.token, body: { files: [{ name: "ok.txt", size: 10, mime: "application/x-msdownload" }] } });
    eq(badMime.status, 400, "bad mime");

    const tooBig = await api("POST", url, { token: user.token, body: { files: [{ name: "big.pdf", size: 11 * 1024 * 1024, mime: "application/pdf" }] } });
    eq(tooBig.status, 400, "claimed size > 10 MB");
    ok(tooBig.body.message.includes("10 MB"), `mentions the limit (got "${tooBig.body.message}")`);

    const eleven = await api("POST", url, {
        token: user.token,
        body: { files: Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, size: 5, mime: "text/plain" })) },
    });
    eq(eleven.status, 400, "11 files rejected");
    ok(eleven.body.message.includes("10 files"), `mentions the cap (got "${eleven.body.message}")`);

    const none = await api("POST", url, { token: user.token, body: { files: [] } });
    eq(none.status, 400, "empty array");

    const noFiles = await api("POST", url, { token: user.token, body: {} });
    eq(noFiles.status, 400, "missing files key");

    const foreign = await makeUser("filesValOther");
    const otherCourse = (await api("POST", "/api/courses", { token: foreign.token, body: { name: "Other" } })).body.course;
    const foreignSign = await api("POST", `/api/courses/${otherCourse.id}/files/urls`, { token: user.token, body: { files: [{ name: "a.txt", size: 1, mime: "text/plain" }] } });
    eq(foreignSign.status, 404, "sign for a foreign course -> 404");
    eq(foreignSign.body?.message, "Course not found", "message");

    const badUuid = await api("POST", "/api/courses/not-a-uuid/files/urls", { token: user.token, body: { files: [{ name: "a.txt", size: 1, mime: "text/plain" }] } });
    eq(badUuid.status, 400, "bad uuid param");

    const noAuth = await api("POST", url, { body: { files: [{ name: "a.txt", size: 1, mime: "text/plain" }] } });
    eq(noAuth.status, 401, "unauthenticated sign");
});

test("full course upload flow: sign -> PUT -> confirm -> list -> view -> download", async () => {
    const user = await makeUser("filesFlow");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Flow course" } })).body.course;
    const bytes = new TextEncoder().encode("hello from studia\n");
    const name = "lecture-notes.txt";

    const sign = await api("POST", `/api/courses/${course.id}/files/urls`, {
        token: user.token, body: { files: [{ name, size: 1234, mime: "text/plain" }] },
    });
    eq(sign.status, 201, "sign");
    const { path, uploadUrl } = sign.body.uploads[0];

    const put = await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "text/plain", "x-upsert": "false" }, body: bytes });
    ok(put.status >= 200 && put.status < 300, `bytes accepted by storage (got ${put.status})`);

    // confirm echoes exactly what sign returned; the real size comes from storage
    const confirm = await api("POST", `/api/courses/${course.id}/files`, {
        token: user.token, body: { files: [{ path, name, mime: "text/plain" }] },
    });
    eq(confirm.status, 201, "confirm");
    const file = confirm.body.files[0];
    eq(file.originalName, name, "originalName kept");
    eq(file.storagePath, path, "storagePath echoed");
    eq(file.mimeType, "text/plain", "mimeType");
    eq(file.sizeBytes, bytes.byteLength, "sizeBytes measured, not claimed");
    eq(file.courseId, course.id, "attached to the course");
    eq(file.taskId, null, "no task parent");
    eq(file.userId, user.id, "owned by caller");
    ok(file.id, "id");

    const list = await api("GET", `/api/courses/${course.id}/files`, { token: user.token });
    eq(list.status, 200, "list status");
    eq(list.body.files.length, 1, "one file listed");
    eq(list.body.files[0].id, file.id, "same file");

    const view = await api("GET", `/api/files/${file.id}/url`, { token: user.token });
    eq(view.status, 200, "view url status");
    ok(view.body.url.startsWith("https://"), "signed read URL");
    const ttl = new Date(view.body.expiresAt).getTime() - Date.now();
    ok(ttl > 9 * 60_000 && ttl < 11 * 60_000, `expiresAt ~10 min out (got ${Math.round(ttl / 1000)}s)`);

    const fetched = await fetch(view.body.url);
    eq(fetched.status, 200, "signed URL serves the object");
    eq(await fetched.text(), "hello from studia\n", "content round-trips");

    const download = await api("GET", `/api/files/${file.id}/url?download=1`, { token: user.token });
    eq(download.status, 200, "download url status");
    const dl = await fetch(download.body.url);
    eq(dl.status, 200, "download fetch");
    const disposition = dl.headers.get("content-disposition") ?? "";
    ok(disposition.includes("attachment"), `served as an attachment (got "${disposition}")`);
    ok(disposition.includes("lecture-notes.txt"), `original filename preserved (got "${disposition}")`);

    const badQuery = await api("GET", `/api/files/${file.id}/url?download=2`, { token: user.token });
    eq(badQuery.status, 400, "strict download enum");

    const missing = await api("GET", `/api/files/${randomUUID()}/url`, { token: user.token });
    eq(missing.status, 404, "unknown file -> 404");

    const badUuid = await api("GET", "/api/files/nope/url", { token: user.token });
    eq(badUuid.status, 400, "bad uuid -> 400");

    // delete removes both the row and the object
    const del = await api("DELETE", `/api/files/${file.id}`, { token: user.token });
    eq(del.status, 200, "delete status");
    eq(del.body?.message, "File deleted", "message");

    const afterDelete = await api("GET", `/api/files/${file.id}/url`, { token: user.token });
    eq(afterDelete.status, 404, "no URL for a deleted row");
    const emptyList = await api("GET", `/api/courses/${course.id}/files`, { token: user.token });
    eq(emptyList.body.files.length, 0, "list is empty");
    ok(!(await objectExists(path)), "storage object swept");
});

test("confirm rejects paths that were never uploaded or never minted", async () => {
    const user = await makeUser("filesConfirm");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Confirm course" } })).body.course;
    const base = `/api/courses/${course.id}/files`;

    // 1. minted but the browser never PUT the bytes
    const signed = await api("POST", `${base}/urls`, { token: user.token, body: { files: [{ name: "ghost.txt", size: 5, mime: "text/plain" }] } });
    const ghost = signed.body.uploads[0].path;
    const notUploaded = await api("POST", base, { token: user.token, body: { files: [{ path: ghost, name: "ghost.txt", mime: "text/plain" }] } });
    eq(notUploaded.status, 400, "never uploaded -> 400");
    ok(notUploaded.body.message.includes("not found"), `message (got "${notUploaded.body.message}")`);

    // 2. a path outside this user's folder — never minted for this caller
    const foreignFolder = await api("POST", base, { token: user.token, body: { files: [{ path: `attacker/${randomUUID()}.txt`, name: "x.txt", mime: "text/plain" }] } });
    eq(foreignFolder.status, 400, "path outside own folder -> 400");
    ok(foreignFolder.body.message.includes("Invalid upload path"), `message (got "${foreignFolder.body.message}")`);

    // 3. own folder but a basename this service would never mint
    const notMinted = await api("POST", base, { token: user.token, body: { files: [{ path: `${user.id}/notes.txt`, name: "x.txt", mime: "text/plain" }] } });
    eq(notMinted.status, 400, "non-minted basename -> 400");
    ok(notMinted.body.message.includes("Invalid upload path"), `message (got "${notMinted.body.message}")`);

    // 4. another user's folder
    const other = await makeUser("filesConfirmOther");
    const foreignPath = await api("POST", base, { token: user.token, body: { files: [{ path: `${other.id}/${randomUUID()}.txt`, name: "steal.txt", mime: "text/plain" }] } });
    eq(foreignPath.status, 400, "foreign folder path -> 400");
    ok(foreignPath.body.message.includes("Invalid upload path"), `message (got "${foreignPath.body.message}")`);

    // 5. path traversal
    const malformed = await api("POST", base, { token: user.token, body: { files: [{ path: `${user.id}/../../etc/passwd`, name: "trav.txt", mime: "text/plain" }] } });
    eq(malformed.status, 400, "path traversal -> 400");
    ok(malformed.body.message.includes("Invalid upload path"), `message (got "${malformed.body.message}")`);

    const list = await api("GET", base, { token: user.token });
    eq(list.body.files.length, 0, "nothing attached");
});

test("the same object cannot be attached twice (409)", async () => {
    const user = await makeUser("filesDupe");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Dupe course" } })).body.course;
    const { path } = await uploadFile({ parent: "courses", parentId: course.id, token: user.token, name: "shared.txt" });

    const again = await api("POST", `/api/courses/${course.id}/files`, {
        token: user.token, body: { files: [{ path, name: "shared.txt", mime: "text/plain" }] },
    });
    eq(again.status, 409, "second attach -> 409");
    eq(again.body?.message, "One of these files is already attached", "message");

    const list = await api("GET", `/api/courses/${course.id}/files`, { token: user.token });
    eq(list.body.files.length, 1, "still only one row");
});

test("task attachments: sign/confirm/list with taskId parent", async () => {
    const user = await makeUser("filesTask");
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "Attach to me" } })).body.task;

    const { file, path } = await uploadFile({ parent: "tasks", parentId: task.id, token: user.token, name: "task-file.txt" });
    eq(file.taskId, task.id, "taskId set");
    eq(file.courseId, null, "courseId null");

    const list = await api("GET", `/api/tasks/${task.id}/files`, { token: user.token });
    eq(list.status, 200, "list status");
    eq(list.body.files.length, 1, "one file");

    const other = await makeUser("filesTaskOther");
    const foreignSign = await api("POST", `/api/tasks/${task.id}/files/urls`, { token: other.token, body: { files: [{ name: "a.txt", size: 1, mime: "text/plain" }] } });
    eq(foreignSign.status, 404, "sign for a foreign task -> 404");
    eq(foreignSign.body?.message, "Task not found", "message");

    const foreignList = await api("GET", `/api/tasks/${task.id}/files`, { token: other.token });
    eq(foreignList.status, 404, "list foreign task files -> 404");

    const foreignUrl = await api("GET", `/api/files/${file.id}/url`, { token: other.token });
    eq(foreignUrl.status, 404, "foreign file URL -> 404");
    const foreignDelete = await api("DELETE", `/api/files/${file.id}`, { token: other.token });
    eq(foreignDelete.status, 404, "foreign file DELETE -> 404");

    ok(await objectExists(path), "object still there after failed foreign ops");
});

test("deleting a task sweeps its files (row + storage)", async () => {
    const user = await makeUser("filesTaskDelete");
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "With attachment" } })).body.task;
    const { file, path } = await uploadFile({ parent: "tasks", parentId: task.id, token: user.token, name: "doomed.txt" });

    const del = await api("DELETE", `/api/tasks/${task.id}`, { token: user.token });
    eq(del.status, 200, "task deleted");

    const url = await api("GET", `/api/files/${file.id}/url`, { token: user.token });
    eq(url.status, 404, "file row cascaded");
    ok(!(await objectExists(path)), "storage object swept");
});

test("deleting a course sweeps its files and, with ?tasks=delete, its tasks' files", async () => {
    const user = await makeUser("filesCourseDelete");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Sweep course" } })).body.course;
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "Child task", courseId: course.id } })).body.task;

    const courseFile = await uploadFile({ parent: "courses", parentId: course.id, token: user.token, name: "course.txt" });
    const taskFile = await uploadFile({ parent: "tasks", parentId: task.id, token: user.token, name: "task.txt" });

    const del = await api("DELETE", `/api/courses/${course.id}?tasks=delete`, { token: user.token });
    eq(del.status, 200, "course deleted");
    eq(del.body.deletedTasks, 1, "child task removed");

    eq((await api("GET", `/api/files/${courseFile.file.id}/url`, { token: user.token })).status, 404, "course file row gone");
    eq((await api("GET", `/api/files/${taskFile.file.id}/url`, { token: user.token })).status, 404, "task file row gone");
    ok(!(await objectExists(courseFile.path)), "course object swept");
    ok(!(await objectExists(taskFile.path)), "task object swept");
});

test("deleting a course with the default policy keeps tasks and their files", async () => {
    const user = await makeUser("filesCourseKeep");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Keep sweep" } })).body.course;
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "Survivor", courseId: course.id } })).body.task;
    const kept = await uploadFile({ parent: "tasks", parentId: task.id, token: user.token, name: "survivor.txt" });

    const del = await api("DELETE", `/api/courses/${course.id}`, { token: user.token });
    eq(del.status, 200, "course deleted");
    eq(del.body.deletedTasks, 0, "no tasks deleted");

    eq((await api("GET", `/api/tasks`, { token: user.token })).body.tasks.length, 1, "task survived");
    eq((await api("GET", `/api/files/${kept.file.id}/url`, { token: user.token })).status, 200, "task file survived with its task");
    ok(await objectExists(kept.path), "object untouched");
});

// ————————————————————————————————————————————————————————————————
// Runner
// ————————————————————————————————————————————————————————————————

async function main() {
    app.set("trust proxy", 1);
    const server = app.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    BASE = `http://127.0.0.1:${port}`;

    storageReachable = await probeStorage();
    console.log(`\nStudia backend E2E — ${BASE}`);
    console.log(`database: ${new URL(process.env.DATABASE_URL!).hostname}:${new URL(process.env.DATABASE_URL!).port}`);
    console.log(`storage:  ${storageReachable ? "reachable" : `UNREACHABLE (${process.env.SUPABASE_URL}) — storage cases will be reported as blocked`}\n`);

    let passed = 0;
    let blocked = 0;
    const failures: { section: string; name: string; error: any }[] = [];
    let lastSection = "";

    for (const c of cases) {
        if (c.section !== lastSection) {
            console.log(`\n── ${c.section.toUpperCase()} ${"─".repeat(Math.max(0, 60 - c.section.length))}`);
            lastSection = c.section;
        }
        if (c.needsStorage && !storageReachable) {
            blocked += 1;
            console.log(`SKIP ${c.name}  (blocked: Supabase Storage unreachable)`);
            continue;
        }
        try {
            await c.fn();
            passed += 1;
            console.log(`   ok  ${c.name}`);
        } catch (error: any) {
            failures.push({ section: c.section, name: c.name, error });
            console.log(`  FAIL ${c.name}`);
            console.log(`       ${(error?.message ?? String(error)).split("\n").join("\n       ")}`);
        }
    }

    console.log(`\n${"=".repeat(64)}`);
    console.log(`${passed} passed, ${failures.length} failed, ${blocked} blocked (storage), ${cases.length} total`);
    if (failures.length) {
        console.log("\nFailures:");
        for (const f of failures) console.log(`  [${f.section}] ${f.name}`);
    }
    console.log("=".repeat(64));

    return failures.length === 0;
}

let okRun = false;
try {
    okRun = await main();
} finally {
    // Always leave the database and storage as we found them.
    try {
        if (storageReachable)
            for (const user of createdUsers) await sweepUserFolder(user.id).catch(() => {});
        const ids = [...new Set(createdUsers.map((u) => u.id))];
        if (ids.length) await prisma.user.deleteMany({ where: { id: { in: ids } } });
        const strays = registeredIds.filter((id) => !ids.includes(id));
        if (strays.length) await prisma.user.deleteMany({ where: { id: { in: strays } } });
        console.log(`cleaned up ${new Set([...ids, ...strays]).size} test user(s) and their storage objects`);
    } catch (err) {
        console.error("cleanup failed:", err);
    } finally {
        await prisma.$disconnect().catch(() => {});
        process.exit(okRun ? 0 : 1);
    }
}
