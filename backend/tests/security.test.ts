/**
 * Studia backend — security suite.
 *
 * Run:  npx tsx tests/security.test.ts
 *
 * Probes the attack surfaces that the e2e suite only touches in passing:
 * token forgery/confusion, IDOR on every resource, privilege escalation via
 * extra fields, injection (NoSQL operators, prototype pollution, SQL
 * metacharacters), file-type policy, and response hygiene (stack traces,
 * hash/OTP leakage).
 *
 * Shares the harness with e2e.test.ts: ephemeral port, stubbed email,
 * per-request IP identities, guaranteed cleanup.
 */

import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

import {
    section, test, storageTest, eq, ok,
    api, makeUser, verifyOtps, runSuite, PASSWORD,
} from "./harness.js";

type Resultish = { status: number; body: any; text: string };

// ————————————————————————————————————————————————————————————————
// 1. Token integrity — forged, downgraded and confused tokens
// ————————————————————————————————————————————————————————————————

section("token integrity");

test("tokens signed with a different secret are rejected", async () => {
    const user = await makeUser("secWrongSecret");
    const forged = jwt.sign({}, "attacker-controlled-secret-that-is-long-enough-1234567890", {
        subject: user.id, expiresIn: "15m",
    });

    const r = await api("GET", "/api/auth/me", { token: forged });
    eq(r.status, 401, "wrong-secret token");
    eq(r.body?.message, "Invalid or expired access token", "message");

    // and the forged identity grants nothing elsewhere either
    const course = await api("POST", "/api/courses", { token: forged, body: { name: "Forged course" } });
    eq(course.status, 401, "wrong-secret token cannot create resources");
});

test("alg:none, garbage and empty bearer tokens are rejected without a 500", async () => {
    const user = await makeUser("secAlgNone");

    const payload = Buffer.from(JSON.stringify({
        sub: user.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 900,
    })).toString("base64url");
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const none = `${header}.${payload}.`;

    const garbage = [
        ["alg none", none],
        ["empty bearer", ""],
        ["dot only", "."],
        ["random", randomUUID()],
        ["null literal", "null"],
        ["two dots", "a.b.c"],
        ["huge token", `${"x".repeat(4000)}.y.z`],
    ] as const;

    for (const [label, token] of garbage) {
        const r = await api("GET", "/api/auth/me", { token });
        eq(r.status, 401, `${label} -> 401 (got ${r.status}: ${JSON.stringify(r.body)})`);
        eq(typeof r.body?.message, "string", `${label} -> JSON error body`);
    }

    // malformed Authorization header shapes never reach the parser as a 500
    for (const headerValue of ["Bearer", "Bearer ", "Basic dXNlcjpwYXNz", `Bearer ${none}`]) {
        const r = await api("GET", "/api/auth/me", { headers: { authorization: headerValue } });
        eq(r.status, 401, `header "${headerValue}" -> 401 (got ${r.status})`);
    }
});

test("expired tokens are rejected", async () => {
    const user = await makeUser("secExpired");
    const expired = jwt.sign({}, process.env.JWT_SECRET!, { subject: user.id, expiresIn: -60 });

    const r = await api("GET", "/api/auth/me", { token: expired });
    eq(r.status, 401, "expired token");
    eq(r.body?.message, "Invalid or expired access token", "message");
});

test("access and refresh tokens are not interchangeable", async () => {
    const user = await makeUser("secConfusion");
    const login = await api("POST", "/api/auth/login", { body: { email: user.email, password: PASSWORD } });
    eq(login.status, 200, "login");
    const accessToken = login.body.accessToken as string;
    const refreshCookie = login.setCookies.map((c) => c.split(";")[0]).join("; ");

    // an access token in the refresh cookie position must not mint a session
    const accessAsCookie = await api("POST", "/api/auth/refresh", { cookie: `refreshToken=${accessToken}` });
    eq(accessAsCookie.status, 401, "access token used as refresh token");
    eq(accessAsCookie.body?.message, "Invalid refresh token", "message");

    // a refresh token in the bearer position must not authenticate
    const refreshTokenValue = decodeURIComponent(refreshCookie.split("=").slice(1).join("="));
    const refreshAsBearer = await api("GET", "/api/auth/me", { token: refreshTokenValue });
    eq(refreshAsBearer.status, 401, "refresh token used as access token");
    eq(refreshAsBearer.body?.message, "Invalid or expired access token", "message");
});

// ————————————————————————————————————————————————————————————————
// 2. Authorization — IDOR / cross-tenant access
// ————————————————————————————————————————————————————————————————

section("authorization");

test("IDOR sweep: every foreign resource answers 404, never 403", async () => {
    const victim = await makeUser("secVictim");
    const attacker = await makeUser("secAttacker");

    const course = (await api("POST", "/api/courses", { token: victim.token, body: { name: "Victim course" } })).body.course;
    const task = (await api("POST", "/api/tasks", { token: victim.token, body: { title: "Victim task", courseId: course.id } })).body.task;

    const calls: [string, string, unknown][] = [
        ["PATCH", `/api/courses/${course.id}`, { name: "Owned" }],
        ["POST", `/api/courses/${course.id}/files/urls`, { files: [{ name: "a.txt", size: 1, mime: "text/plain" }] }],
        ["POST", `/api/courses/${course.id}/files`, { files: [{ path: `${attacker.id}/${randomUUID()}.txt`, name: "a.txt", mime: "text/plain" }] }],
        ["PATCH", `/api/tasks/${task.id}`, { completed: true }],
        ["POST", `/api/tasks/${task.id}/files/urls`, { files: [{ name: "a.txt", size: 1, mime: "text/plain" }] }],
    ];
    const gets: [string, string][] = [
        ["DELETE", `/api/courses/${course.id}`],
        ["GET", `/api/courses/${course.id}/files`],
        ["DELETE", `/api/tasks/${task.id}`],
        ["GET", `/api/tasks/${task.id}/files`],
    ];

    for (const [method, path, body] of calls) {
        const r = await api(method, path, { token: attacker.token, body });
        eq(r.status, 404, `${method} ${path} foreign -> 404 (got ${r.status}: ${JSON.stringify(r.body)})`);
        eq(r.body?.message, `${path.includes("/tasks/") ? "Task" : "Course"} not found`, `${method} ${path} generic message`);
    }
    for (const [method, path] of gets) {
        const r = await api(method, path, { token: attacker.token });
        eq(r.status, 404, `${method} ${path} foreign -> 404 (got ${r.status}: ${JSON.stringify(r.body)})`);
    }

    // the victim's data is untouched
    const list = await api("GET", "/api/courses", { token: victim.token });
    eq(list.body.courses.length, 1, "victim course intact");
    const victimTasks = await api("GET", "/api/tasks", { token: victim.token });
    eq(victimTasks.body.tasks.length, 1, "victim task intact");
    eq(victimTasks.body.tasks[0].completed, false, "task not silently modified");
});

test("scoped queries stay scoped instead of leaking cross-user", async () => {
    const victim = await makeUser("secScopeVictim");
    const attacker = await makeUser("secScopeAttacker");
    const course = (await api("POST", "/api/courses", { token: victim.token, body: { name: "Scoped" } })).body.course;
    await api("POST", "/api/tasks", { token: victim.token, body: { title: "Hidden", courseId: course.id } });

    const byCourse = await api("GET", `/api/tasks?courseId=${course.id}`, { token: attacker.token });
    eq(byCourse.status, 200, "foreign filter is a scope, not an error");
    eq(byCourse.body.tasks.length, 0, "no cross-user task leak");

    const byId = await api("GET", `/api/tasks?courseId=${course.id}`, { token: victim.token });
    eq(byId.body.tasks.length, 1, "owner still sees it");
});

// ————————————————————————————————————————————————————————————————
// 3. Privilege escalation — smuggling fields past the DTOs
// ————————————————————————————————————————————————————————————————

section("privilege escalation");

test("ownership, role and verification flags cannot be injected", async () => {
    const user = await makeUser("secEscalate");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Escalate" } })).body.course;
    const task = (await api("POST", "/api/tasks", { token: user.token, body: { title: "Escalate" } })).body.task;

    const smuggles: [string, string, unknown][] = [
        ["PATCH", `/api/courses/${course.id}`, { userId: randomUUID() }],
        ["PATCH", `/api/courses/${course.id}`, { id: randomUUID(), name: "Renamed" }],
        ["PATCH", `/api/tasks/${task.id}`, { userId: randomUUID() }],
        ["POST", "/api/tasks", { title: "t", userId: randomUUID() }],
        ["POST", "/api/courses", { name: "c", role: "admin" }],
        ["POST", "/api/auth/register", { fullName: "X", email: `sec-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: PASSWORD, role: "admin", emailVerifiedAt: new Date().toISOString() }],
    ];
    for (const [method, path, body] of smuggles) {
        const r = await api(method, path, { token: user.token, body });
        eq(r.status, 400, `${method} ${path} ${JSON.stringify(body).slice(0, 60)} -> 400 (got ${r.status})`);
    }

    // nothing actually changed
    const me = await api("GET", "/api/auth/me", { token: user.token });
    eq(me.body.user.id, user.id, "identity unchanged");
    const courses = await api("GET", "/api/courses", { token: user.token });
    eq(courses.body.courses[0].userId, user.id, "course still owned by the caller");
    eq(courses.body.courses[0].name, "Escalate", "course name untouched by the rejected patch");
});

// ————————————————————————————————————————————————————————————————
// 4. Input hardening — injection and prototype pollution
// ————————————————————————————————————————————————————————————————

section("input hardening");

test("prototype pollution payloads are rejected and Object.prototype stays clean", async () => {
    const user = await makeUser("secProto");
    const url = "/api/courses";

    const payloads = [
        '{"name":"p","__proto__":{"polluted":"yes"}}',
        '{"name":"p","constructor":{"prototype":{"polluted":"yes"}}}',
        '{"title":"p","__proto__":{"polluted":"yes"}}',
    ];
    for (const raw of payloads) {
        const path = raw.includes('"title"') ? "/api/tasks" : url;
        const r = await api("POST", path, { token: user.token, raw });
        eq(r.status, 400, `${raw.slice(0, 40)} -> 400 (got ${r.status}: ${JSON.stringify(r.body)})`);
    }

    ok(({} as any).polluted === undefined, "Object.prototype was polluted");
    ok(!(Object.prototype as any).polluted, "Object.prototype has no polluted key");
    ok(!("polluted" in {}), "prototype chain clean");

    // and the app still behaves normally afterwards
    const after = await api("POST", url, { token: user.token, body: { name: "Still works" } });
    eq(after.status, 201, "normal create still works after pollution attempts");
});

test("NoSQL-style operator bodies are plain invalid input, not queries", async () => {
    const login = await api("POST", "/api/auth/login", { body: { email: { $ne: null }, password: { $gt: "" } } });
    eq(login.status, 400, "operator login -> 400 (got " + login.status + ")");
    ok(login.body?.message?.startsWith("email: "), `email-prefixed (got "${login.body?.message}")`);

    const user = await makeUser("secNoSql");
    const course = await api("POST", "/api/courses", { token: user.token, body: { name: { $gt: "" } } });
    eq(course.status, 400, "operator course name -> 400");

    const task = await api("POST", "/api/tasks", { token: user.token, body: { title: "ok", priority: { $in: ["LOW"] } } });
    eq(task.status, 400, "operator priority -> 400");
});

test("SQL metacharacters round-trip as inert data", async () => {
    const user = await makeUser("secSql");
    const evil = `Robert'); DROP TABLE "users";--`;

    const created = await api("POST", "/api/courses", { token: user.token, body: { name: evil, instructor: `O'Brien"; --` } });
    eq(created.status, 201, "course with SQL metacharacters created");
    eq(created.body.course.name, evil, "stored verbatim");
    eq(created.body.course.instructor, `O'Brien"; --`, "instructor stored verbatim");

    const task = await api("POST", "/api/tasks", { token: user.token, body: { title: `'; DELETE FROM tasks WHERE '1'='1`, description: "1; SELECT * FROM users" } });
    eq(task.status, 201, "task with SQL metacharacters created");

    const list = await api("GET", "/api/courses", { token: user.token });
    eq(list.body.courses[0].name, evil, "round-trips through the list endpoint");

    // the tables are all still there and the API still works
    const me = await api("GET", "/api/auth/me", { token: user.token });
    eq(me.status, 200, "users table intact (auth still works)");
    const tasks = await api("GET", "/api/tasks", { token: user.token });
    eq(tasks.body.tasks.length, 1, "tasks table intact");
    const login = await api("POST", "/api/auth/login", { body: { email: user.email, password: PASSWORD } });
    eq(login.status, 200, "login still works");
});

// ————————————————————————————————————————————————————————————————
// 5. File policy — dangerous types never get a signed URL
// ————————————————————————————————————————————————————————————————

section("file policy");

test("sign and confirm reject scripts, executables and mismatched mimes", async () => {
    const user = await makeUser("secFilePolicy");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Policy course" } })).body.course;
    const signUrl = `/api/courses/${course.id}/files/urls`;
    const confirmUrl = `/api/courses/${course.id}/files`;

    const dangerous: [string, string][] = [
        ["page.html", "text/html"],
        ["vector.svg", "image/svg+xml"],
        ["payload.js", "text/javascript"],
        ["shell.sh", "application/x-sh"],
        ["installer.exe", "application/octet-stream"],
        ["phish.htm", "text/html"],
    ];
    for (const [name, mime] of dangerous) {
        const r = await api("POST", signUrl, { token: user.token, body: { files: [{ name, size: 10, mime }] } });
        eq(r.status, 400, `sign ${name} -> 400 (got ${r.status}: ${JSON.stringify(r.body)})`);
        ok(!r.body?.uploads, `no upload URL minted for ${name}`);
    }

    // extension allowed, mime lying about it
    const lyingMime = await api("POST", signUrl, { token: user.token, body: { files: [{ name: "ok.txt", size: 10, mime: "text/html" }] } });
    eq(lyingMime.status, 400, "allowed extension + dangerous mime -> 400");

    // the same policy applies at confirm time (validation runs before any storage call)
    const confirm = await api("POST", confirmUrl, { token: user.token, body: { files: [{ path: `${user.id}/${randomUUID()}.txt`, name: "page.html", mime: "text/html" }] } });
    eq(confirm.status, 400, "confirm rejects a dangerous name/mime");

    // a control: a clean request still passes validation (404 = foreign parent, not 400)
    const clean = await api("POST", signUrl, { token: user.token, body: { files: [{ name: "notes.txt", size: 10, mime: "text/plain" }] } });
    eq(clean.status, 201, "clean file still signs");
});

storageTest("a signed upload URL cannot be redirected to another object", async () => {
    const user = await makeUser("secSignedUrl");
    const course = (await api("POST", "/api/courses", { token: user.token, body: { name: "Signed url course" } })).body.course;
    const bytes = new TextEncoder().encode("original bytes\n");

    const sign = await api("POST", `/api/courses/${course.id}/files/urls`, {
        token: user.token, body: { files: [{ name: "bind.txt", size: bytes.byteLength, mime: "text/plain" }] },
    });
    eq(sign.status, 201, "sign");
    const { path, uploadUrl } = sign.body.uploads[0];

    ok(!uploadUrl.includes(process.env.SUPABASE_SERVICE_ROLE_KEY!), "service-role key never appears in a signed URL");
    ok(uploadUrl.startsWith("https://"), "signed URL is https");

    // baseline: the minted URL accepts the bytes
    const put = await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "text/plain", "x-upsert": "false" }, body: bytes });
    ok(put.status >= 200 && put.status < 300, `minted URL accepts the upload (got ${put.status})`);

    // same URL shape, different object: the token is bound to its path
    const otherPath = `${user.id}/${randomUUID()}.txt`;
    const redirected = uploadUrl.split(path).join(otherPath);
    ok(redirected !== uploadUrl, "URL was actually rewritten for the attack");
    const attack = await fetch(redirected, { method: "PUT", headers: { "content-type": "text/plain", "x-upsert": "false" }, body: bytes });
    ok(attack.status < 200 || attack.status >= 300, `redirected PUT must fail (got ${attack.status})`);

    // only the intended object exists in the caller's folder
    const list = await api("GET", `/api/courses/${course.id}/files`, { token: user.token });
    eq(list.body.files.length, 0, "nothing attached by the attack");
});

// ————————————————————————————————————————————————————————————————
// 6. Response hygiene — no internals, no secrets, no stack traces
// ————————————————————————————————————————————————————————————————

section("response hygiene");

test("error responses are a single message field and leak no internals", async () => {
    const user = await makeUser("secHygiene");
    const other = await makeUser("secHygieneOther");
    const course = (await api("POST", "/api/courses", { token: other.token, body: { name: "Foreign" } })).body.course;

    const knownEmail = `dup-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    await api("POST", "/api/auth/register", { body: { fullName: "Dup", email: knownEmail, password: PASSWORD } });
    const duplicate = await api("POST", "/api/auth/register", { body: { fullName: "Dup", email: knownEmail, password: PASSWORD } });

    const leakPattern = /node_modules|at Object|Error:|passwordHash|\$2b\$|\$2a\$|SELECT |INSERT INTO|prisma\/|\.ts:\d+/i;

    // one response per error class — all must be a bare {message} envelope
    const fresh: [string, Resultish][] = [
        ["unknown route", await api("GET", "/api/nope-here")],
        ["malformed JSON", await api("POST", "/api/courses", { token: user.token, raw: '{"name": ' })],
        ["missing token", await api("GET", "/api/auth/me")],
        ["garbage token", await api("GET", "/api/auth/me", { token: "not.a.jwt" })],
        ["validation", await api("POST", "/api/courses", { token: user.token, body: {} })],
        ["foreign resource", await api("DELETE", `/api/courses/${course.id}`, { token: user.token })],
        ["duplicate email", duplicate],
        ["body too large", await api("POST", "/api/courses", { token: user.token, raw: JSON.stringify({ name: "x".repeat(20_000) }) })],
        ["unauthenticated", await api("POST", "/api/courses", { body: { name: "x" } })],
    ];
    for (const [label, r] of fresh) {
        ok(r.status >= 400 && r.status < 500, `${label} -> 4xx (got ${r.status})`);
        eq(Object.keys(r.body ?? {}).join(","), "message", `${label} -> exactly {message} (got ${JSON.stringify(r.body)})`);
        eq(typeof r.body?.message, "string", `${label} -> message is a string`);
        ok(!leakPattern.test(r.text), `${label} leaks internals: ${r.text.slice(0, 200)}`);
    }
});

test("passwords, hashes and OTP codes never appear in any response", async () => {
    const email = `hyg-${randomUUID().slice(0, 8)}@studia-e2e.test`;
    const distinctive = "Un!qu3Passw0rd-XYZ";

    const reg = await api("POST", "/api/auth/register", { body: { fullName: "Hygiene", email, password: distinctive } });
    eq(reg.status, 201, "register");
    ok(!reg.text.includes(distinctive), "register response echoes no password");
    ok(!reg.text.includes("$2b$") && !reg.text.includes("$2a$"), "register response has no bcrypt hash");
    ok(!("passwordHash" in (reg.body.user ?? {})), "user object has no passwordHash");

    const code = verifyOtps.get(email)!;
    ok(code, "OTP captured");
    const ver = await api("POST", "/api/auth/verify-email", { body: { email, code } });
    eq(ver.status, 200, "verify");
    ok(!ver.text.includes(code), "verify response does not echo the OTP code");
    ok(!("code" in (ver.body.user ?? {})) && !("otp" in (ver.body.user ?? {})), "no code/otp field on the user");

    const login = await api("POST", "/api/auth/login", { body: { email, password: distinctive } });
    eq(login.status, 200, "login");
    ok(!login.text.includes(distinctive), "login response echoes no password");
    ok(!login.text.includes("$2b$"), "login response has no bcrypt hash");

    const me = await api("GET", "/api/auth/me", { token: login.body.accessToken });
    ok(!me.text.includes(distinctive), "/me echoes no password");
    ok(!me.text.includes("$2b$") && !me.text.includes("passwordHash"), "/me has no hash");

    // a rejected password never bounces back in the error message
    const rejected = await api("POST", "/api/auth/register", { body: { fullName: "W", email: `w-${randomUUID().slice(0, 8)}@studia-e2e.test`, password: "weakpass" } });
    eq(rejected.status, 400, "weak password rejected");
    ok(!rejected.text.includes("weakpass"), "rejection does not echo the submitted password");
});

// ————————————————————————————————————————————————————————————————
// Runner (shared harness: boots the app, reports, cleans up, exits)
// ————————————————————————————————————————————————————————————————

await runSuite("Studia backend SECURITY");
