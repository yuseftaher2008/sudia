/**
 * Shared test harness for the Studia backend suites (e2e + security).
 *
 * Imports `src/app.ts` directly (composition root) and listens on an
 * ephemeral port, so no dev server / fixed port is needed. Email sending is
 * stubbed at the prototype so OTP flows can be exercised for real without a
 * mailbox; everything else (DB, Supabase Storage, JWT, rate limits) is the
 * real thing.
 *
 * Rate limiting is per-IP, so every case gets its own `X-Forwarded-For`
 * identity (`app.set("trust proxy", 1)`); the rate-limit cases opt into a
 * fixed IP on purpose. Cases that need many credential calls on one flow
 * should simply omit `ip` and let each request mint a fresh identity.
 *
 * Run a suite with:  npx tsx tests/<suite>.test.ts
 */

import "./setup-env.js"; // must run first: silences pino for suite output
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { StorageClient } from "@supabase/storage-js";

import { app } from "../src/app.js";
import { EmailService } from "../src/auth/services/email.service.js";
import { prisma } from "../src/lib/prisma.js";

// ————————————————————————————————————————————————————————————————
// Email stub — capture OTP codes instead of mailing them
// ————————————————————————————————————————————————————————————————

export const verifyOtps = new Map<string, string>();
export const resetOtps = new Map<string, string>();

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

export const section = (name: string) => { currentSection = name; };
export const test = (name: string, fn: () => Promise<void>) =>
    cases.push({ section: currentSection, name, fn, needsStorage: false });

/** Same as `test`, but skipped (not failed) when Supabase Storage is down. */
export const storageTest = (name: string, fn: () => Promise<void>) =>
    cases.push({ section: currentSection, name, fn, needsStorage: true });

/** True when Supabase Storage answers — otherwise storage cases are blocked, not failed. */
let storageReachable = false;
async function probeStorage(): Promise<boolean> {
    try {
        const res = await fetch(`${process.env.SUPABASE_URL}/storage/v1/bucket`, {
            headers: {
                apikey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
                Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY!}`,
            },
            signal: AbortSignal.timeout(10000),
        });
        return res.ok;
    } catch {
        return false;
    }
}

export const eq = (actual: unknown, expected: unknown, label: string) => {
    if (actual !== expected)
        throw new Error(`${label}\n        expected: ${JSON.stringify(expected)}\n        actual:   ${JSON.stringify(actual)}`);
};
export const ok = (cond: unknown, label: string) => { if (!cond) throw new Error(label); };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ————————————————————————————————————————————————————————————————
// HTTP helper
// ————————————————————————————————————————————————————————————————

// Pointed at the ephemeral port once the app is listening.
let BASE = "";

export interface CallOpts {
    body?: unknown;
    raw?: string;
    token?: string;
    ip?: string;
    cookie?: string;
    headers?: Record<string, string>;
}
export interface Result {
    status: number;
    body: any;
    headers: Headers;
    text: string;
    setCookies: string[];
}

// One fresh identity per request so no case can trip another's bucket.
let ipCounter = 0;
export const nextIp = () => {
    ipCounter += 1;
    return `10.77.${Math.floor(ipCounter / 240)}.${(ipCounter % 240) + 1}`;
};

export async function api(method: string, path: string, opts: CallOpts = {}): Promise<Result> {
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

export const cookieOf = (r: Result) => r.setCookies.map((c) => c.split(";")[0]).join("; ");

// ————————————————————————————————————————————————————————————————
// Fixtures
// ————————————————————————————————————————————————————————————————

export const PASSWORD = "Str0ng!Passw0rd";
export const NEW_PASSWORD = "N3w!Password9";

type TestUser = { id: string; email: string; password: string };
export const createdUsers: TestUser[] = [];
export const registeredIds: string[] = [];

/** register -> verify (captured OTP) -> login. One IP for the whole flow. */
export async function makeUser(label: string) {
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

export const storage = new StorageClient(`${process.env.SUPABASE_URL}/storage/v1`, {
    apikey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
    Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY!}`,
});

export async function sweepUserFolder(userId: string) {
    const { data } = await storage.from("attachments").list(userId, { limit: 1000 });
    if (data?.length) await storage.from("attachments").remove(data.map((f) => `${userId}/${f.name}`));
}

export const objectExists = async (path: string) => {
    const slash = path.lastIndexOf("/");
    const { data } = await storage.from("attachments").list(path.slice(0, slash), { search: path.slice(slash + 1), limit: 100 });
    return !!data?.find((f) => f.name === path.slice(slash + 1));
};

/** sign -> PUT bytes -> confirm; returns the created File row. */
export async function uploadFile(opts: {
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
        body: bytes as unknown as BodyInit,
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
// Runner — boots the app, runs every registered case, cleans up, exits.
// ————————————————————————————————————————————————————————————————

export async function runSuite(title: string): Promise<never> {
    app.set("trust proxy", 1);
    const server = app.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    BASE = `http://127.0.0.1:${port}`;

    storageReachable = await probeStorage();
    console.log(`\n${title} — ${BASE}`);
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

    let okRun = failures.length === 0;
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
        okRun = false;
        console.error("cleanup failed:", err);
    } finally {
        await prisma.$disconnect().catch(() => {});
        process.exit(okRun ? 0 : 1);
    }
}
