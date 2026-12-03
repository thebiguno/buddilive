// Shared harness for the backend test suite (node:test).
//
// Each test file runs in its own process with its own server instance on a
// free port (node:test runs files in parallel). Lifecycle per file:
//   check PostgreSQL -> sweep users left behind by a killed run -> start the
//   local server -> (tests run, creating throwaway users) -> delete all
//   throwaway users (HTTP delete, psql fallback) -> stop the server.
//
// Throwaway users are recorded in build/test-state-<file>.json so a hard-killed
// run (SIGKILL, reboot) cannot leak users: the next run sweeps them first.
// Each file uses its own state file because the files run in parallel.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---------------------------------------------------------------- config

export function readConfig() {
    const configPath = path.join(repoRoot, 'WebContent/WEB-INF/classes/config.properties');
    if (!existsSync(configPath)) {
        throw new Error(`Missing ${configPath} — create it (see README.md) before running the tests.`);
    }
    const config = {};
    for (const rawLine of readFileSync(configPath, 'utf8').split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || !line.includes('=')) continue;
        const idx = line.indexOf('=');
        config[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    if (!config['db.url'] || !config['db.user'] || !config['db.password']) {
        throw new Error(`${configPath} is missing db.url / db.user / db.password.`);
    }
    const m = /^jdbc:postgresql:\/\/([^:\/]+)(?::(\d+))?\/(.+)$/.exec(config['db.url']);
    if (!m) throw new Error(`Unsupported db.url: ${config['db.url']}`);
    return {
        host: m[1],
        port: Number(m[2] || 5432),
        database: m[3],
        user: config['db.user'],
        password: config['db.password'],
    };
}

// ------------------------------------------------------------- postgres

export function checkPostgres() {
    const db = readConfig();
    const attempts = [];
    for (const candidate of ['pg_isready', postgresBin('pg_isready')]) {
        if (!candidate) continue;
        const r = spawnSync(candidate, ['-h', db.host, '-p', String(db.port)], { stdio: 'ignore' });
        if (r.status === 0) return;
        attempts.push(`${candidate}: ${r.error ? r.error.message : 'not ready'}`);
    }
    const nc = spawnSync('nc', ['-z', db.host, String(db.port)], { stdio: 'ignore' });
    if (nc.status === 0) return;
    throw new Error(
        `PostgreSQL is not accepting connections on ${db.host}:${db.port}.\n`
        + 'Start it (e.g. Postgres.app, or `brew services start postgresql`) and re-run.\n'
        + attempts.join('\n')
    );
}

function postgresBin(name) {
    const base = '/Applications/Postgres.app/Contents/Versions';
    if (!existsSync(base)) return null;
    const versions = readdirSync(base).sort().reverse();
    for (const v of versions) {
        const candidate = path.join(base, v, 'bin', name);
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

// ------------------------------------------------------------------ psql

export function findPsql() {
    const candidates = ['psql', postgresBin('psql')].filter(Boolean);
    for (const candidate of candidates) {
        const r = spawnSync(candidate, ['--version'], { stdio: 'ignore' });
        if (r.status === 0) return candidate;
    }
    throw new Error('psql not found — install PostgreSQL or put psql on the PATH.');
}

export function psqlQuery(sql, { psqlBin } = {}) {
    const bin = psqlBin || findPsql();
    const db = readConfig();
    const conn = `postgresql://${encodeURIComponent(db.user)}:${encodeURIComponent(db.password)}`
        + `@${db.host}:${db.port}/${db.database}`;
    const r = spawnSync(bin, [conn, '-tA', '-c', sql], { encoding: 'utf8' });
    if (r.status !== 0) {
        throw new Error(`psql failed: ${r.stderr || r.stdout}`);
    }
    return r.stdout;
}

// ---------------------------------------------------------------- java

export function resolveJava() {
    const home = process.env.JAVA_HOME;
    if (home) {
        const java = path.join(home, 'bin', 'java');
        if (existsSync(java)) return java;
    }
    // Same default as the AGENTS.md launch recipe: Homebrew OpenJDK.
    const brew = spawnSync('brew', ['--prefix', 'openjdk'], { encoding: 'utf8' });
    if (brew.status === 0) {
        const java = path.join(brew.stdout.trim(), 'libexec', 'openjdk.jdk', 'Contents', 'Home', 'bin', 'java');
        if (existsSync(java)) return java;
    }
    return 'java';
}

export function resolveClasspath() {
    const classpath = ['build/classes', 'src', 'WebContent/WEB-INF/classes', 'lib/*', 'WebContent/WEB-INF/lib/*'];
    for (const entry of classpath) {
        const [prefix] = entry.split('*');
        if (prefix && !existsSync(path.join(repoRoot, prefix))) {
            throw new Error(`Classpath entry ${entry} is missing — run the build first (e.g. \`javac --release 21 -encoding UTF-8 -cp "lib/*:WebContent/WEB-INF/lib/*" -d build/classes\` or \`ant jar\`).`);
        }
    }
    return classpath.join(path.delimiter);
}

// ---------------------------------------------------------------- server

export function getFreePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

export async function startServer() {
    const port = await getFreePort();
    const classpath = resolveClasspath();
    const logPath = path.join(repoRoot, 'build', 'test-server.log');
    const log = createWriteStream(logPath);
    const proc = spawn(resolveJava(), [
        `-Dbuddilive.port=${port}`,
        '-cp', classpath,
        'ca.digitalcave.buddi.live.BuddiLiveStandalone',
    ], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.pipe(log);
    proc.stderr.pipe(log);

    const baseUrl = `http://localhost:${port}/buddilive/`;
    const deadline = Date.now() + 90_000;
    let exited = false;
    proc.once('exit', () => { exited = true; });
    while (Date.now() < deadline) {
        if (exited) {
            throw new Error(`Server exited during startup — see ${logPath}`);
        }
        try {
            const res = await fetch(baseUrl, { redirect: 'follow' });
            if (res.status === 200) {
                return { port, baseUrl, proc, logPath };
            }
        }
        catch {
            // not ready yet
        }
        await new Promise((r) => setTimeout(r, 500));
    }
    stopServer(proc);
    throw new Error(`Server did not become ready on ${baseUrl} — see ${logPath}`);
}

export async function stopServer(proc) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    proc.kill('SIGTERM');
    const exited = await Promise.race([
        new Promise((resolve) => proc.once('exit', () => resolve(true))),
        new Promise((resolve) => setTimeout(() => resolve(false), 10_000)),
    ]);
    if (!exited && proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
        await new Promise((resolve) => proc.once('exit', resolve));
    }
}

// ---------------------------------------------------------------- users

export function generatePassword() {
    return randomBytes(12).toString('base64url');
}

export function generateEmail() {
    return `test-${Date.now()}-${randomBytes(4).toString('hex')}@example.com`;
}

export function identifierHash(email) {
    // Matches ca.digitalcave.moss.crypto.DefaultHash with saltLength 0, iterations 1.
    const message = Buffer.from(email, 'utf8');
    const salt = Buffer.alloc(0);
    let digest = createHash('sha256');
    digest.update(message);
    digest.update(salt);
    const intermediate = digest.digest();
    digest = createHash('sha256');
    digest.update(intermediate);
    digest.update(message);
    digest.update(salt);
    return `SHA-256:1::${digest.digest('base64')}`;
}

export async function createTestUser(baseUrl, email, password) {
    const registerRes = await fetch(`${baseUrl}authentication/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email, currency: 'USD', locale: 'en_US', agree: 'on' }),
    });
    const registerBody = await registerRes.text();
    if (!registerRes.ok) {
        throw new Error(`Registration failed: HTTP ${registerRes.status} — ${registerBody}`);
    }

    const hash = identifierHash(email);
    const out = psqlQuery(`SELECT u.id, au.activation_key FROM users u JOIN user_activations au ON au.user_id = u.id WHERE u.identifier = '${hash}';`);
    const row = out.trim().split('\n').map((l) => l.trim()).filter(Boolean)[0];
    if (!row) throw new Error(`Registered user not found in DB: ${email}`);
    const [id, activationKey] = row.split('|');

    const activateRes = await fetch(`${baseUrl}authentication/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ activationKey, password }),
    });
    const activateBody = await activateRes.text();
    if (!activateRes.ok) {
        throw new Error(`Activation failed: HTTP ${activateRes.status} — ${activateBody}`);
    }

    return { id: Number(id), activationKey };
}

export async function login(baseUrl, email, password) {
    const res = await fetch(`${baseUrl}authentication/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ identifier: email, password }),
    });
    const body = await res.json().catch(() => ({}));
    const setCookies = res.headers.getSetCookie?.() ?? [];
    const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
    return { status: res.status, body, cookie };
}

export function authedFetch(url, cookie, options = {}) {
    const { json, ...rest } = options;
    const headers = { ...(rest.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    const init = { ...rest, headers };
    if (json !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(json);
    }
    return fetch(url, init);
}

// --------------------------------------------- user lifecycle (per file)
//
// ctx = { name, users: [] } — `name` selects the per-file state file (the
// files run in parallel, so each records/sweeps its own users).

/**
 * Register + activate + login a fresh throwaway user and track it for
 * cleanup in after(). Returns { name, baseUrl, email, password, user, cookie }
 * — a plain object tests may mutate (e.g. u.cookie after a password change).
 */
export async function newUser(ctx, baseUrl = ctx.baseUrl) {
    const u = { name: ctx.name, baseUrl, email: generateEmail(), password: generatePassword(), user: null, cookie: null };
    ctx.users.push(u);
    recordUser(u.name, { email: u.email });   // covers a failure between register and activate
    u.user = await createTestUser(baseUrl, u.email, u.password);
    recordUser(u.name, { id: u.user.id, email: u.email });
    const loginRes = await login(baseUrl, u.email, u.password);
    assert.equal(loginRes.status, 200, `login failed: ${JSON.stringify(loginRes.body)}`);
    assert.equal(loginRes.body.success, true, `login returned ${JSON.stringify(loginRes.body)}`);
    u.cookie = loginRes.cookie;
    assert.ok(u.cookie, 'expected a session cookie');
    return u;
}

/**
 * Delete one throwaway user: the real HTTP delete first, then verify in the
 * DB and fall back to psql only if the row survived. Idempotent — safe to
 * call for a user that was already deleted inside the test.
 */
export async function cleanupUser(u) {
    if (u.cookie && u.user?.id) {
        try {
            const res = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
                method: 'POST',
                json: { action: 'delete' },
            });
            const body = await res.json().catch(() => ({}));
            if (res.status === 200 && body.success === true) {
                forgetUser(u.name, u.email);
                return;
            }
        }
        catch {
            // fall through to verification
        }
    }
    if (u.user?.id) {
        const remaining = Number(psqlQuery(`SELECT count(*) FROM users WHERE id = ${u.user.id};`).trim());
        if (remaining > 0) {
            console.warn(`psql fallback: deleting test user ${u.user.id} (${u.email})`);
            psqlQuery(`DELETE FROM users WHERE id = ${u.user.id};`);
        }
    }
    else if (u.email) {
        // Registered but creation failed before the id was known — find by hash.
        const hash = identifierHash(u.email);
        const remaining = Number(psqlQuery(`SELECT count(*) FROM users WHERE identifier = '${hash}';`).trim());
        if (remaining > 0) {
            console.warn(`psql fallback: deleting unactivated test user ${u.email}`);
            psqlQuery(`DELETE FROM users WHERE identifier = '${hash}';`);
        }
    }
    forgetUser(u.name, u.email);
}

export async function cleanupAll(ctx) {
    for (const u of ctx.users) {
        try {
            await cleanupUser(u);
        }
        catch (err) {
            console.error(`Failed to clean up test user ${u.email}:`, err);
        }
    }
}

// ------------------------------------------------- stale user state file

function stateFile(name) {
    return path.join(repoRoot, 'build', `test-state-${name}.json`);
}

function readState(name) {
    try {
        if (!existsSync(stateFile(name))) return [];
        const parsed = JSON.parse(readFileSync(stateFile(name), 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}

function writeState(name, entries) {
    try {
        mkdirSync(path.join(repoRoot, 'build'), { recursive: true });
        writeFileSync(stateFile(name), JSON.stringify(entries, null, 2) + '\n');
    }
    catch (err) {
        console.error(`Failed to write ${stateFile(name)}:`, err.message);
    }
}

/**
 * Delete users recorded by a previously interrupted run (hard kill, crash,
 * reboot), then reset the state file for this run.
 */
export function sweepStaleUsers(name) {
    const entries = readState(name);
    for (const entry of entries) {
        try {
            if (entry.id) psqlQuery(`DELETE FROM users WHERE id = ${Number(entry.id)};`);
            else if (entry.email) psqlQuery(`DELETE FROM users WHERE identifier = '${identifierHash(entry.email)}';`);
        }
        catch (err) {
            console.error(`Failed to sweep stale test user ${entry.email || entry.id}:`, err.message);
        }
    }
    if (entries.length > 0) writeState(name, []);
}

/** Record (or update) a user in the state file. One entry per email. */
export function recordUser(name, entry) {
    writeState(name, [...readState(name).filter((e) => e.email !== entry.email), entry]);
}

export function forgetUser(name, email) {
    writeState(name, readState(name).filter((e) => e.email !== email));
}

// ------------------------------------------------------- data fixtures

/** Insert a checking account and return the tree node for it. */
export async function insertAccount(u, name = 'Test Checking') {
    const res = await authedFetch(`${u.baseUrl}data/accounts`, u.cookie, {
        method: 'POST',
        json: {
            action: 'insert',
            name,
            accountType: 'Checking',
            type: 'D',
            startBalance: '1000.00',
            startDate: '2026-01-01',
        },
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `account insert failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.success, true);

    const listRes = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
    const listBody = await listRes.json();
    const allAccounts = (listBody.children || [])
        .flatMap((node) => (Array.isArray(node.children) ? node.children : []))
        .filter((node) => node.nodeType === 'account');
    const inserted = allAccounts.find((node) => node.name === name);
    assert.ok(inserted, `inserted account not found in tree: ${JSON.stringify(listBody)}`);
    return inserted;
}

/** Insert an expense category and return the list node for it. */
export async function insertCategory(u, name = 'Food') {
    const res = await authedFetch(`${u.baseUrl}data/categories`, u.cookie, {
        method: 'POST',
        json: {
            action: 'insert',
            name,
            type: 'E',
            periodType: 'MONTH',
            parent: null,
        },
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `category insert failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.success, true);

    // Find the created category by listing (it may not yet have an entry).
    const listRes = await authedFetch(`${u.baseUrl}data/categories.json?periodType=MONTH&date=2026-01-15`, u.cookie);
    assert.equal(listRes.status, 200, `category list failed: HTTP ${listRes.status}`);
    const listBody = await listRes.json();
    const inserted = (listBody.children || []).find((node) => node.name === name);
    assert.ok(inserted, `category not found in list: ${JSON.stringify(listBody)}`);
    return inserted;
}

/** Insert a single-split transaction from one account to one category. */
export async function insertTransaction(u, { description = 'Test Transaction', number = 'T-001', date = '2026-01-15', fromId, toId, memo = 'Test memo' }) {
    const res = await authedFetch(`${u.baseUrl}data/transactions`, u.cookie, {
        method: 'POST',
        json: {
            action: 'insert',
            description,
            number,
            date,
            splits: [{ amount: '25.00', fromId, toId, memo }],
        },
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `transaction insert failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.success, true);
}

/** Insert a monthly scheduled transaction from one account to one category. */
export async function insertScheduledTransaction(u, { fromId, toId }) {
    const res = await authedFetch(`${u.baseUrl}data/scheduledtransactions`, u.cookie, {
        method: 'POST',
        json: {
            action: 'insert',
            name: 'Test Scheduled',
            scheduleDay: 1,
            scheduleWeek: 0,
            scheduleMonth: 0,
            repeat: 'SCHEDULE_FREQUENCY_MONTHLY_BY_DATE',
            start: '2026-01-01',
            transaction: {
                description: 'Test Scheduled Transaction',
                number: 'ST-001',
                splits: [{ amount: '25.00', fromId, toId, memo: 'Test scheduled memo' }],
            },
        },
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `scheduled transaction insert failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.success, true);
}
