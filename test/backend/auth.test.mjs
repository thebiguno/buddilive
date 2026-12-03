// Backend authentication tests (node:test). One server for the file; each test
// creates its own throwaway user via newUser() (register -> activate -> login)
// because the tests need different user states (activated, unactivated,
// encrypted, deleted). All users are cleaned up in after().

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    generateEmail,
    generatePassword,
    identifierHash,
    insertAccount,
    insertCategory,
    insertScheduledTransaction,
    insertTransaction,
    login,
    newUser,
    psqlQuery,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'auth', server: null, baseUrl: null, users: [] };

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    ctx.server = await startServer();
    ctx.baseUrl = ctx.server.baseUrl;
});

after(async () => {
    try {
        await cleanupAll(ctx);
    }
    catch (err) {
        console.error('Failed to clean up test users:', err);
    }
    try {
        if (ctx.server) await stopServer(ctx.server.proc);
    }
    catch (err) {
        console.error('Failed to stop server:', err);
    }
});

/** Register a user (tracked for cleanup) without activating it. */
async function registerOnly() {
    const u = { name: ctx.name, baseUrl: ctx.baseUrl, email: generateEmail(), password: generatePassword(), user: null, cookie: null };
    ctx.users.push(u);
    const res = await fetch(`${ctx.baseUrl}authentication/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email: u.email, currency: 'USD', locale: 'en_US', agree: 'on' }),
    });
    const body = await res.text();
    assert.ok(res.ok, `registration failed: HTTP ${res.status} — ${body}`);
    return u;
}

describe('authentication', () => {
    it('registers, activates, and logs in a new user', async () => {
        const u = await newUser(ctx);
        const identifier = psqlQuery(`SELECT identifier FROM users WHERE id = ${u.user.id};`).trim();
        assert.equal(identifier, identifierHash(u.email));
        const count = Number(psqlQuery(`SELECT count(*) FROM users WHERE id = ${u.user.id};`).trim());
        assert.equal(count, 1);
    });

    it('rejects a duplicate registration', async () => {
        const u = await registerOnly();
        const res = await fetch(`${ctx.baseUrl}authentication/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ email: u.email, currency: 'USD', locale: 'en_US', agree: 'on' }),
        });
        const body = await res.text();
        assert.equal(res.status, 400, `duplicate registration should be rejected — HTTP ${res.status} ${body}`);
    });

    it('rejects activation with an invalid key', async () => {
        await registerOnly();
        const res = await fetch(`${ctx.baseUrl}authentication/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ activationKey: 'not-a-real-key', password: 'whatever123' }),
        });
        const body = await res.text();
        assert.ok(!res.ok, `activation with an invalid key should fail — HTTP ${res.status} ${body}`);
    });

    it('rejects login with a wrong password', async () => {
        const u = await newUser(ctx);
        const res = await login(ctx.baseUrl, u.email, `${u.password}-wrong`);
        assert.equal(res.status, 400);
        assert.equal(res.body.success, false);
    });

    it('deletes the user via the HTTP request', async () => {
        const u = await newUser(ctx);
        const res = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
            method: 'POST',
            json: { action: 'delete' },
        });
        const body = await res.json().catch(() => ({}));
        assert.equal(res.status, 200, `HTTP delete failed: HTTP ${res.status} ${JSON.stringify(body)}`);
        assert.equal(body.success, true);

        const remaining = Number(psqlQuery(`SELECT count(*) FROM users WHERE id = ${u.user.id};`).trim());
        assert.equal(remaining, 0, `user row still present after HTTP delete (${remaining})`);

        // The old session must no longer work.
        const after = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
        assert.notEqual(after.status, 200, `expected the deleted user's session to be rejected, got ${after.status}`);
    });

    it('enables encryption, changes the password, and keeps the data readable', async () => {
        const u = await newUser(ctx);
        const account = await insertAccount(u);
        const category = await insertCategory(u);
        await insertTransaction(u, { fromId: account.id, toId: category.id });
        await insertScheduledTransaction(u, { fromId: account.id, toId: category.id });

        // A fresh user has no encryption key yet.
        const keyBefore = psqlQuery(`SELECT encryption_key FROM users WHERE id = ${u.user.id};`).trim();
        assert.equal(keyBefore, '', 'expected no encryption key before enabling encryption');

        // Turn on encryption (this encrypts all existing data in place).
        const encryptRes = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
            method: 'POST',
            json: {
                action: 'update',
                encrypt: true,
                encryptPassword: u.password,
            },
        });
        const encryptBody = await encryptRes.json().catch(() => ({}));
        assert.equal(encryptRes.status, 200, `enable encryption failed: HTTP ${encryptRes.status} ${JSON.stringify(encryptBody)}`);
        assert.equal(encryptBody.success, true);

        // Encryption key should be stored now.
        const keyAfterEnable = psqlQuery(`SELECT encryption_key FROM users WHERE id = ${u.user.id};`).trim();
        assert.ok(keyAfterEnable.length > 0, 'expected an encryption key after enabling encryption');

        // Existing data should still read back (decrypted) with the current session.
        const preChangeAccounts = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
        const preChangeBody = await preChangeAccounts.json();
        const preChangeAccount = (preChangeBody.children || [])
            .flatMap((n) => (Array.isArray(n.children) ? n.children : []))
            .find((n) => n.nodeType === 'account' && n.name === 'Test Checking');
        assert.ok(preChangeAccount, `account not readable after encryption: ${JSON.stringify(preChangeBody)}`);

        // Change the password — the fix re-encrypts the encryption key.
        const newPassword = generatePassword();
        const changeRes = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
            method: 'POST',
            json: {
                action: 'changePassword',
                currentPassword: u.password,
                newPassword,
            },
        });
        const changeBody = await changeRes.json().catch(() => ({}));
        assert.equal(changeRes.status, 200, `changePassword failed: HTTP ${changeRes.status} ${JSON.stringify(changeBody)}`);
        assert.equal(changeBody.success, true);

        // The encryption key must have changed (re-encrypted with the new password).
        const keyAfterChange = psqlQuery(`SELECT encryption_key FROM users WHERE id = ${u.user.id};`).trim();
        assert.notEqual(keyAfterChange, keyAfterEnable, 'encryption key was not re-encrypted on password change');

        // Fresh login with the NEW password must work and read the data back.
        const freshLogin = await login(u.baseUrl, u.email, newPassword);
        assert.equal(freshLogin.status, 200, `fresh login failed: ${JSON.stringify(freshLogin.body)}`);
        assert.equal(freshLogin.body.success, true);
        u.password = newPassword;
        u.cookie = freshLogin.cookie;   // keep the fixture's session current for cleanup
        assert.ok(u.cookie, 'expected a session cookie after password change');

        const freshAccounts = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
        const freshAccountsBody = await freshAccounts.json();
        const freshAccount = (freshAccountsBody.children || [])
            .flatMap((n) => (Array.isArray(n.children) ? n.children : []))
            .find((n) => n.nodeType === 'account' && n.name === 'Test Checking');
        assert.ok(freshAccount, `account not readable after password change: ${JSON.stringify(freshAccountsBody)}`);

        const freshTx = await authedFetch(`${u.baseUrl}data/transactions.json?source=${account.id}&start=0&limit=10`, u.cookie);
        const freshTxBody = await freshTx.json();
        const freshTxRow = (freshTxBody.data || []).find((t) => t.description === 'Test Transaction');
        assert.ok(freshTxRow, `transaction not readable after password change: ${JSON.stringify(freshTxBody)}`);
        assert.match(freshTxRow.splits[0].memo, /Test memo/);

        const freshScheduled = await authedFetch(`${u.baseUrl}data/scheduledtransactions.json`, u.cookie);
        const freshScheduledBody = await freshScheduled.json();
        const freshScheduledRow = (freshScheduledBody.data || []).find((t) => t.description === 'Test Scheduled Transaction');
        assert.ok(freshScheduledRow, `scheduled transaction not readable after password change: ${JSON.stringify(freshScheduledBody)}`);
        assert.equal(freshScheduledRow.name, 'Test Scheduled');
        assert.equal(freshScheduledRow.splits[0].memo, 'Test scheduled memo');
    });
});
