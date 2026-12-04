// Backend authentication tests (node:test). One server for the file; each test
// creates its own throwaway user via newUser() (register -> activate -> login)
// because the tests need different user states (activated, unactivated,
// encrypted, deleted). All users are cleaned up in after().

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    cookieFrom,
    generateEmail,
    generatePassword,
    generateTotp,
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

function readCredentials(u) {
    return psqlQuery(`SELECT credentials FROM users WHERE id = ${u.user.id};`).trim();
}

function legacyCredentials(password, algorithm, rounds) {
    const salt = randomBytes(16);
    const hash = (prefix) => createHash(algorithm).update(prefix).update(password).update(salt).digest();
    let digest = hash(Buffer.alloc(0));
    for (let round = 0; round < rounds; round++) {
        digest = hash(digest);
    }
    const name = algorithm === 'sha512' ? 'SHA-512' : 'SHA-256';
    return [name, rounds.toString(16), salt.toString('base64'), digest.toString('base64')].join(':');
}

function assertModernCredentials(encoded, password) {
    assert.match(encoded, /^buddi-password-v1:600000:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    const [, rounds, salt, digest] = encoded.split(':');
    const actual = Buffer.from(digest, 'base64');
    assert.equal(actual.length, 32);
    const derived = pbkdf2Sync(password, Buffer.from(salt, 'base64'), Number(rounds), 32, 'sha256');
    assert.deepEqual(actual, derived);
}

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
        assertModernCredentials(readCredentials(u), u.password);
        const identifier = psqlQuery(`SELECT identifier FROM users WHERE id = ${u.user.id};`).trim();
        assert.equal(identifier, identifierHash(u.email));
        const count = Number(psqlQuery(`SELECT count(*) FROM users WHERE id = ${u.user.id};`).trim());
        assert.equal(count, 1);
    });

    for (const [algorithm, rounds] of [['sha512', 20000], ['sha256', 1]]) {
        it(`upgrades legacy ${algorithm} credentials only after a successful password login`, async () => {
            const u = await newUser(ctx);
            const legacy = legacyCredentials(u.password, algorithm, rounds);
            psqlQuery(`UPDATE users SET credentials = '${legacy}' WHERE id = ${u.user.id};`);

            const wrong = await login(u.baseUrl, u.email, `${u.password}-wrong`);
            assert.equal(wrong.status, 400);
            assert.equal(readCredentials(u), legacy);
            const accepted = await login(u.baseUrl, u.email, u.password);
            assert.equal(accepted.status, 200);
            assert.equal(accepted.body.success, true);
            u.cookie = accepted.cookie;
            const upgraded = readCredentials(u);
            assertModernCredentials(upgraded, u.password);
            const account = await insertAccount(u);
            assert.ok(account.id);
            assert.equal(readCredentials(u), upgraded);
        });
    }

    it('rejects a session when its credential revision changes even if the password is the same', async () => {
        const u = await newUser(ctx);
        const url = `${u.baseUrl}data/accounts.json`;
        assert.equal((await authedFetch(url, u.cookie)).status, 200);

        const previous = u.cookie;
        const oldCredentials = readCredentials(u);
        let replacement;
        if (oldCredentials.startsWith('buddi-password-v1:')) {
            const salt = randomBytes(32);
            const digest = pbkdf2Sync(u.password, salt, 600000, 32, 'sha256');
            replacement = ['buddi-password-v1', '600000', salt.toString('base64'), digest.toString('base64')].join(':');
        }
        else {
            replacement = legacyCredentials(u.password, 'sha512', 20000);
        }
        psqlQuery(`UPDATE users SET credentials = '${replacement}' WHERE id = ${u.user.id};`);
        assert.equal((await authedFetch(url, previous)).status, 401);

        const fresh = await login(u.baseUrl, u.email, u.password);
        assert.equal(fresh.status, 200);
        u.cookie = fresh.cookie;
        assert.equal((await authedFetch(url, u.cookie)).status, 200);
    });

    it('resets an unencrypted account with the new hash and invalidates its prior session', async () => {
        const u = await newUser(ctx);
        const activationKey = randomUUID();
        psqlQuery(`INSERT INTO user_activations (user_id, activation_key, created)
            VALUES (${u.user.id}, '${activationKey}', CURRENT_TIMESTAMP);`);
        const password = `Aa1-${generatePassword()}`;
        const reset = await fetch(`${u.baseUrl}authentication/resetPassword`, {
            method: 'POST',
            body: new URLSearchParams({ activationKey, password }),
        });
        assert.equal(reset.status, 200);
        assert.equal((await reset.json()).success, true);
        assertModernCredentials(readCredentials(u), password);
        assert.equal((await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie)).status, 401);
        const session = await login(u.baseUrl, u.email, password);
        assert.equal(session.body.success, true);
        u.cookie = session.cookie;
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
        assert.match(keyAfterEnable, /^buddi-key-v2:600000:/, 'enabling encryption must use the new key wrapper');

        // Existing data should still read back (decrypted) with the current session.
        const preChangeAccounts = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
        const preChangeBody = await preChangeAccounts.json();
        const preChangeAccount = (preChangeBody.children || [])
            .flatMap((n) => (Array.isArray(n.children) ? n.children : []))
            .find((n) => n.nodeType === 'account' && n.name === 'Test Checking');
        assert.ok(preChangeAccount, `account not readable after encryption: ${JSON.stringify(preChangeBody)}`);

        // Concurrent changes through the current and legacy routes must agree on
        // one winning credential and wrapper.
        const otherSession = await login(u.baseUrl, u.email, u.password);
        assert.equal(otherSession.body.success, true);
        const updates = [
            { route: 'userpreferences', action: 'changePassword', cookie: u.cookie, password: `Aa1-${generatePassword()}` },
            { route: 'changepassword', action: 'update', cookie: otherSession.cookie, password: `Aa1-${generatePassword()}` },
        ];
        const outcomes = await Promise.all(updates.map(async (update) => {
            const response = await authedFetch(`${u.baseUrl}data/${update.route}`, update.cookie, {
                method: 'POST',
                json: { action: update.action, currentPassword: u.password, newPassword: update.password },
            });
            return { ...update, status: response.status, body: await response.json().catch(() => ({})) };
        }));
        const successes = outcomes.filter((outcome) => outcome.status === 200 && outcome.body.success);
        assert.equal(successes.length, 1, `expected exactly one password change, got HTTP ${outcomes.map((outcome) => outcome.status)}`);
        const [{ password: newPassword }] = successes;
        assertModernCredentials(readCredentials(u), newPassword);

        // The encryption key must have changed (re-encrypted with the new password).
        const keyAfterChange = psqlQuery(`SELECT encryption_key FROM users WHERE id = ${u.user.id};`).trim();
        assert.match(keyAfterChange, /^buddi-key-v2:600000:/, 'password changes must use the new key wrapper');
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

    it('revokes the authenticated session on logout', async () => {
        const u = await newUser(ctx);
        const account = await insertAccount(u);
        assert.ok(account.id);
        const response = await authedFetch(`${u.baseUrl}authentication/logout`, u.cookie, { redirect: 'manual' });
        assert.equal(response.status, 303);
        const afterLogout = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
        assert.equal(afterLogout.status, 401);
    });

    it('migrates a legacy key on encrypted data access and preserves the records', async () => {
        const u = await newUser(ctx);
        await insertAccount(u);
        const update = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
            method: 'POST',
            json: { action: 'update', encrypt: true, encryptPassword: u.password },
        });
        assert.equal(update.status, 200);
        const selectKey = `SELECT encryption_key FROM users WHERE id = ${u.user.id};`;
        const wrapper = psqlQuery(selectKey).trim();
        const [version, rounds, salt, nonce, ciphertext] = wrapper.split(':');
        let legacy = wrapper;
        if (version === 'buddi-key-v2') {
            const encrypted = Buffer.from(ciphertext, 'base64');
            const key = pbkdf2Sync(u.password, Buffer.from(salt, 'base64'), Number(rounds), 32, 'sha256');
            const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64'));
            decipher.setAAD(Buffer.from(`${version}:${rounds}`));
            decipher.setAuthTag(encrypted.subarray(-16));
            const dataKey = Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]);
            const legacySalt = randomBytes(32);
            const iv = randomBytes(16);
            const cipher = createCipheriv('aes-256-cbc', pbkdf2Sync(u.password, legacySalt, 1, 32, 'sha1'), iv);
            const encoded = Buffer.concat([cipher.update(`AES:${dataKey.toString('base64')}`), cipher.final()]);
            legacy = ['1', '1', legacySalt.toString('base64'), iv.toString('base64'), encoded.toString('base64')].join(':');
            psqlQuery(`UPDATE users SET encryption_key = '${legacy}' WHERE id = ${u.user.id};`);
        }
        const secret = 'JBSWY3DPEHPK3PXP'; // TOTP fixture for this throwaway user
        psqlQuery(`UPDATE users SET use_two_factor = 'Y', totp_secret = '${secret}' WHERE id = ${u.user.id};`);
        const passwordStep = await login(u.baseUrl, u.email, u.password);
        assert.equal(passwordStep.status, 200);
        assert.equal(psqlQuery(selectKey).trim(), legacy, 'login alone should leave lazy migration for a data request');
        assert.ok(passwordStep.cookie, 'expected a partial session');
        const partialRead = await authedFetch(`${u.baseUrl}data/accounts.json`, passwordStep.cookie);
        assert.notEqual(partialRead.status, 200);
        assert.equal(psqlQuery(selectKey).trim(), legacy, 'a session pending 2FA must leave the legacy key untouched');
        const totpStep = await authedFetch(`${u.baseUrl}authentication/totpToken`, passwordStep.cookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ totpToken: generateTotp(secret) }),
        });
        assert.equal(totpStep.status, 200);
        assert.equal((await totpStep.json()).next, 'totpBackupCodesNeeded');
        const authenticatedCookie = cookieFrom(totpStep);
        assert.ok(authenticatedCookie);
        assert.notEqual(authenticatedCookie, passwordStep.cookie, 'finishing 2FA must rotate the session');
        u.cookie = authenticatedCookie;

        const reads = await Promise.all(Array.from({ length: 4 }, () =>
            authedFetch(`${u.baseUrl}data/accounts.json`, authenticatedCookie)));
        for (const response of reads) {
            assert.equal(response.status, 200);
            assert.match(await response.text(), /Test Checking/);
        }
        assert.match(psqlQuery(selectKey).trim(), /^buddi-key-v2:600000:/);
    });

    it('queues concurrent logins instead of rejecting them with 503', async () => {
        const u = await newUser(ctx, ctx.baseUrl);
        // 600k-iteration PBKDF2 verifications only allow 4 concurrent derivations;
        // a burst of correct-password logins must wait for a permit, not fail.
        const attempts = await Promise.all(
            Array.from({ length: 16 }, () => login(u.baseUrl, u.email, u.password)));
        const rejected = attempts.filter((r) => r.status === 503);
        assert.equal(rejected.length, 0,
            `concurrent logins were rejected with 503: ${rejected.length}/${attempts.length}`);
        for (const res of attempts) {
            assert.equal(res.status, 200, `login failed: HTTP ${res.status}`);
            assert.equal(res.body.success, true, `login returned ${JSON.stringify(res.body)}`);
        }
    });
});
