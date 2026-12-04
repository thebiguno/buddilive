import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    authedFetch, checkPostgres, cleanupAll, cookieFrom, generateTotp, insertAccount,
    listAccounts, login, newUser, psqlQuery, startServer, stopServer, sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'sessions', users: [] };
let server;

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    server = await startServer();
    ctx.baseUrl = server.baseUrl;
});

after(async () => {
    try { await cleanupAll(ctx); }
    finally { if (server) await stopServer(server.proc); }
});

function tokenHash(cookie) {
    return createHash('sha256').update(cookie.slice(cookie.indexOf('=') + 1)).digest('hex');
}

it('keeps the same logged-in browser and encrypted account readable across a restart', async () => {
    const user = await newUser(ctx);
    await insertAccount(user, 'Restart test checking');
    const response = await authedFetch(`${user.baseUrl}data/userpreferences`, user.cookie, {
        method: 'POST',
        json: { action: 'update', encrypt: true, encryptPassword: user.password },
    });
    assert.equal(response.status, 200, await response.text());
    user.cookie = cookieFrom(response) || user.cookie;
    assert.ok((await listAccounts(user)).some(account => account.name === 'Restart test checking'));

    const secret = 'JBSWY3DPEHPK3PXP'; // TOTP fixture for this throwaway user
    psqlQuery(`UPDATE users SET use_two_factor = 'Y', totp_secret = '${secret}' WHERE id = ${user.user.id};`);
    const primary = await login(user.baseUrl, user.email, user.password);
    const secondFactor = await authedFetch(`${user.baseUrl}authentication/totpToken`, primary.cookie, {
        method: 'POST',
        body: new URLSearchParams({ totpToken: generateTotp(secret) }),
    });
    assert.equal(secondFactor.status, 200, await secondFactor.text());
    user.cookie = cookieFrom(secondFactor);
    assert.ok(user.cookie);
    assert.notEqual(user.cookie, primary.cookie);
    const backupCodes = await authedFetch(`${user.baseUrl}authentication/generateBackupCodes`, user.cookie, { method: 'POST' });
    assert.equal(backupCodes.status, 200, await backupCodes.text());

    await stopServer(server.proc);
    server = await startServer(server.port);
    const accounts = await authedFetch(`${user.baseUrl}data/accounts.json`, user.cookie);
    const body = await accounts.text();
    assert.equal(accounts.status, 200, body);
    assert.match(body, /Restart test checking/);

    const logout = await authedFetch(`${user.baseUrl}authentication/logout`, user.cookie, { redirect: 'manual' });
    assert.equal(logout.status, 303);
    assert.equal(psqlQuery(`SELECT count(*) FROM login_sessions WHERE token_hash = '${tokenHash(user.cookie)}';`).trim(), '0');
    assert.equal((await authedFetch(`${user.baseUrl}data/accounts.json`, user.cookie)).status, 401);
});

it('renews and rotates an active session older than 30 days', async () => {
    const user = await newUser(ctx);
    const oldCookie = user.cookie;
    const oldHash = tokenHash(oldCookie);
    assert.equal(psqlQuery(`SELECT count(*) FROM login_sessions WHERE token_hash = '${oldHash}';`).trim(), '1');
    psqlQuery(`UPDATE login_sessions SET created_at = CURRENT_TIMESTAMP - interval '31 days',
        renew_after = CURRENT_TIMESTAMP - interval '1 minute', expires_at = CURRENT_TIMESTAMP + interval '10 minutes'
        WHERE token_hash = '${oldHash}';`);

    const url = `${user.baseUrl}data/accounts.json`;
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => authedFetch(url, oldCookie)));
    assert.ok(concurrent.every(response => response.status === 200));
    const rotations = concurrent.filter(response => cookieFrom(response));
    assert.equal(rotations.length, 1, 'concurrent requests must produce exactly one replacement token');
    const [renewed] = rotations;
    const updated = cookieFrom(renewed);
    assert.ok(updated);
    assert.notEqual(updated, oldCookie);
    const expiryHeader = renewed.headers.get('set-cookie').match(/Expires=([^;]+)/i)?.[1];
    assert.ok(expiryHeader);
    const secondsLeft = (Date.parse(expiryHeader) - Date.now()) / 1000;
    assert.ok(secondsLeft > 3500 && secondsLeft <= 3600, `expected one hour on the browser cookie, got ${secondsLeft}`);
    user.cookie = updated;
    const nextHash = tokenHash(updated);
    const expiry = Number(psqlQuery(`SELECT extract(epoch FROM expires_at - CURRENT_TIMESTAMP)
        FROM login_sessions WHERE token_hash = '${nextHash}';`).trim());
    assert.ok(expiry > 3500 && expiry <= 3600, `expected a renewed one-hour expiry, got ${expiry}`);
    assert.equal(psqlQuery(`SELECT count(*) FROM login_sessions WHERE token_hash = '${oldHash}';`).trim(), '0');
    assert.equal((await authedFetch(url, updated)).status, 200);
    psqlQuery(`UPDATE login_sessions SET previous_until = CURRENT_TIMESTAMP - interval '1 second'
        WHERE token_hash = '${nextHash}';`);
    assert.equal((await authedFetch(url, oldCookie)).status, 401);

    psqlQuery(`UPDATE login_sessions SET expires_at = CURRENT_TIMESTAMP - interval '1 second'
        WHERE token_hash = '${nextHash}';`);
    assert.equal((await authedFetch(url, updated)).status, 401);
});
