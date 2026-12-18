// System parameter tests (node:test). One server for the file; each test
// creates its own throwaway user. Covers the preferences endpoint: encryption
// (including change-password re-encryption), two-factor auth (setup, login with
// a TOTP token and a backup code, backup-code regeneration, disable), and the
// other preferences (storeEmail, locale, currency, dateFormat, showDeleted).

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    cookieFrom,
    flattenTree,
    generateTotp,
    login,
    newUser,
    psqlQuery,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'settings', server: null, baseUrl: null, users: [] };

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    ctx.server = await startServer();
    ctx.baseUrl = ctx.server.baseUrl;
});

after(async () => {
    try { await cleanupAll(ctx); } catch (err) { console.error('Failed to clean up test users:', err); }
    try { if (ctx.server) await stopServer(ctx.server.proc); } catch (err) { console.error('Failed to stop server:', err); }
});

async function getPrefs(u, cookie = u.cookie) {
    const res = await authedFetch(`${u.baseUrl}data/userpreferences`, cookie);
    assert.equal(res.status, 200, `preferences GET failed: HTTP ${res.status}`);
    return res.json();
}

async function postPrefs(u, json, cookie = u.cookie) {
    const res = await authedFetch(`${u.baseUrl}data/userpreferences`, cookie, {
        method: 'POST',
        json,
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body, cookie: cookieFrom(res) };
}

async function enableTwoFactor(u) {
    // Enable 2FA through the preferences endpoint, then complete the setup
    // flow. Returns { cookie, secret } with a fully-authenticated cookie.
    const res = await postPrefs(u, { action: 'update', useTwoFactor: true, encrypt: false, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true });
    assert.equal(res.status, 200, `enable 2FA failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);

    // The login response succeeds (the cookie is issued but only primary-valid;
    // the app does not return a totpSetup challenge from the login endpoint).
    const loginRes = await login(u.baseUrl, u.email, u.password);
    assert.equal(loginRes.status, 200, `login failed: HTTP ${loginRes.status}`);
    assert.equal(loginRes.body.success, true, `login failed: ${JSON.stringify(loginRes.body)}`);

    const setupRes = await authedFetch(`${u.baseUrl}authentication/totpSetup`, loginRes.cookie);
    assert.equal(setupRes.status, 200, `totpSetup GET failed: HTTP ${setupRes.status}`);
    const setupBody = await setupRes.json();
    assert.equal(setupBody.success, true, `setup GET returned ${JSON.stringify(setupBody)}`);
    const secret = setupBody.totpSharedSecret;
    assert.ok(secret && secret.length > 0, 'missing shared secret');
    const setupCookie = cookieFrom(setupRes) || loginRes.cookie;

    const confirmRes = await authedFetch(`${u.baseUrl}authentication/totpSetup`, setupCookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `totpToken=${encodeURIComponent(generateTotp(secret))}`,
    });
    const confirmBody = await confirmRes.json().catch(() => ({}));
    assert.equal(confirmRes.status, 200, `totpSetup POST failed: HTTP ${confirmRes.status} ${JSON.stringify(confirmBody)}`);
    assert.equal(confirmBody.success, true, `totpSetup POST returned ${JSON.stringify(confirmBody)}`);

    const cookie = cookieFrom(confirmRes);
    u.cookie = cookie;   // keep the fixture's session current for cleanup
    return { cookie, secret };
}

describe('encryption', () => {
    it('encrypts data, re-encrypts on change-password, and decrypts again', async () => {
        const u = await newUser(ctx);

        // Insert data while unencrypted.
        const insertRes = await authedFetch(`${u.baseUrl}data/accounts`, u.cookie, {
            method: 'POST',
            json: { action: 'insert', name: 'Settings Secret Account', accountType: 'Checking', type: 'D', startBalance: '42.00', startDate: '2026-01-01' },
        });
        assert.equal(insertRes.status, 200, `account insert failed: HTTP ${insertRes.status}`);

        // Enable encryption.
        let res = await postPrefs(u, { action: 'update', encrypt: true, encryptPassword: u.password, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true });
        assert.equal(res.status, 200, `enable encryption failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);
        let prefs = await getPrefs(u);
        assert.equal(prefs.encrypt, true, `encryption not enabled: ${JSON.stringify(prefs)}`);

        // The account row must be encrypted in the DB, not plaintext.
        const dbName = psqlQuery(`SELECT name FROM sources WHERE user_id = ${u.user.id} AND type = 'D' LIMIT 1;`).trim();
        assert.notEqual(dbName, 'Settings Secret Account', 'account name stored in plaintext');
        assert.ok(dbName.length > 0, 'encrypted account name missing from DB');

        // The list still shows the decrypted name.
        const listRes = await authedFetch(`${u.baseUrl}data/accounts.json`, u.cookie);
        const listBody = await listRes.json();
        const names = flattenTree(listBody.children).map((n) => n.name);
        assert.ok(names.includes('Settings Secret Account'), `account not decrypted in list: ${JSON.stringify(names)}`);

        // Change password with the wrong current password → 403.
        res = await postPrefs(u, { action: 'changePassword', currentPassword: 'wrong-password', newPassword: 'new-password-123' });
        assert.equal(res.status, 403, `expected 403, got ${res.status} ${JSON.stringify(res.body)}`);

        // Change password with the right current password → 200.
        res = await postPrefs(u, { action: 'changePassword', currentPassword: u.password, newPassword: 'new-password-123' });
        assert.equal(res.status, 200, `change password failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);

        // Old password no longer works; new password does.
        const oldLogin = await login(u.baseUrl, u.email, u.password);
        assert.equal(oldLogin.status, 400, `old password still works: HTTP ${oldLogin.status}`);
        const newLogin = await login(u.baseUrl, u.email, 'new-password-123');
        assert.equal(newLogin.status, 200, `new password failed: HTTP ${newLogin.status} ${JSON.stringify(newLogin.body)}`);
        assert.equal(newLogin.body.success, true);
        u.password = 'new-password-123';
        u.cookie = newLogin.cookie;   // keep the fixture's session current for cleanup

        // Data still decrypts after the password change (re-encryption path).
        const relisted = await authedFetch(`${u.baseUrl}data/accounts.json`, newLogin.cookie);
        const relistedBody = await relisted.json();
        const relistedNames = flattenTree(relistedBody.children).map((n) => n.name);
        assert.ok(relistedNames.includes('Settings Secret Account'), `data not decrypting after password change: ${JSON.stringify(relistedNames)}`);

        // DB still holds the encrypted name.
        const dbNameAfter = psqlQuery(`SELECT name FROM sources WHERE user_id = ${u.user.id} AND type = 'D' LIMIT 1;`).trim();
        assert.notEqual(dbNameAfter, 'Settings Secret Account', 'account name stored in plaintext after password change');
    });

    it('disables encryption and re-encrypts it back', async () => {
        const u = await newUser(ctx);

        // Insert an account, then enable encryption.
        const insertRes = await authedFetch(`${u.baseUrl}data/accounts`, u.cookie, {
            method: 'POST',
            json: { action: 'insert', name: 'Settings Toggle Account', accountType: 'Checking', type: 'D', startBalance: '10.00', startDate: '2026-01-01' },
        });
        assert.equal(insertRes.status, 200);
        let res = await postPrefs(u, { action: 'update', encrypt: true, encryptPassword: u.password, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true });
        assert.equal(res.status, 200);

        // Disabling with the wrong password → 403.
        res = await postPrefs(u, { action: 'update', encrypt: false, encryptPassword: 'wrong-password', storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true });
        assert.equal(res.status, 403, `expected 403, got ${res.status} ${JSON.stringify(res.body)}`);

        // Disabling with the right password → 200.
        res = await postPrefs(u, { action: 'update', encrypt: false, encryptPassword: u.password, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true });
        assert.equal(res.status, 200, `disable encryption failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);
        let prefs = await getPrefs(u);
        assert.equal(prefs.encrypt, false, `encryption not disabled: ${JSON.stringify(prefs)}`);

        // The account name is stored in plaintext again.
        const dbName = psqlQuery(`SELECT name FROM sources WHERE user_id = ${u.user.id} AND type = 'D' LIMIT 1;`).trim();
        assert.equal(dbName, 'Settings Toggle Account', `account name not decrypted: ${dbName}`);

        // Re-enable.
        res = await postPrefs(u, { action: 'update', encrypt: true, encryptPassword: u.password, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true });
        assert.equal(res.status, 200, `re-enable encryption failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);
        prefs = await getPrefs(u);
        assert.equal(prefs.encrypt, true, `encryption not re-enabled: ${JSON.stringify(prefs)}`);
        const dbNameAfter = psqlQuery(`SELECT name FROM sources WHERE user_id = ${u.user.id} AND type = 'D' LIMIT 1;`).trim();
        assert.notEqual(dbNameAfter, 'Settings Toggle Account', 'account name stored in plaintext after re-enable');
    });
});

describe('two-factor authentication', () => {
    it('sets up 2FA, logs in with a TOTP token, and generates backup codes', async () => {
        const u = await newUser(ctx);
        const { cookie, secret } = await enableTwoFactor(u);

        // The preferences endpoint reports 2FA enabled (fully authenticated).
        const prefs = await getPrefs(u, cookie);
        assert.equal(prefs.useTwoFactor, true, `2FA not enabled: ${JSON.stringify(prefs)}`);

        // Generate backup codes.
        const backupRes = await authedFetch(`${u.baseUrl}authentication/generateBackupCodes`, cookie, { method: 'POST' });
        assert.equal(backupRes.status, 200, `generateBackupCodes failed: HTTP ${backupRes.status}`);
        const backupText = await backupRes.text();
        const backupCodes = backupText.split('\n').map((l) => l.trim()).filter((l) => /^[0-9a-f-]{36}$/i.test(l));
        assert.equal(backupCodes.length, 10, `expected 10 backup codes, got ${backupCodes.length}: ${backupText}`);

        // Fresh login → valid TOTP → success (backup codes exist).
        let loginRes = await login(u.baseUrl, u.email, u.password);
        assert.equal(loginRes.status, 200, `login failed: HTTP ${loginRes.status}`);
        assert.equal(loginRes.body.success, true, `login failed: ${JSON.stringify(loginRes.body)}`);
        const totpRes = await authedFetch(`${u.baseUrl}authentication/totpToken`, loginRes.cookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `totpToken=${encodeURIComponent(generateTotp(secret))}`,
        });
        const totpBody = await totpRes.json().catch(() => ({}));
        assert.equal(totpRes.status, 200, `totpToken POST failed: HTTP ${totpRes.status} ${JSON.stringify(totpBody)}`);
        assert.equal(totpBody.success, true, `TOTP login failed: ${JSON.stringify(totpBody)}`);

        // Fresh login → backup code → success (backup codes remain).
        loginRes = await login(u.baseUrl, u.email, u.password);
        assert.equal(loginRes.status, 200, `login failed: HTTP ${loginRes.status}`);
        assert.equal(loginRes.body.success, true, `login failed: ${JSON.stringify(loginRes.body)}`);
        const backupRes2 = await authedFetch(`${u.baseUrl}authentication/totpToken`, loginRes.cookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `totpToken=${encodeURIComponent(backupCodes[0])}`,
        });
        const backupBody = await backupRes2.json().catch(() => ({}));
        assert.equal(backupRes2.status, 200, `backup code POST failed: HTTP ${backupRes2.status} ${JSON.stringify(backupBody)}`);
        assert.equal(backupBody.success, true, `backup code login failed: ${JSON.stringify(backupBody)}`);

        // The re-validated cookie works against the preferences endpoint.
        const prefs2 = await getPrefs(u, cookieFrom(backupRes2));
        assert.equal(prefs2.useTwoFactor, true, `2FA not enabled after backup code login: ${JSON.stringify(prefs2)}`);
    });

    it('regenerates backup codes and disables 2FA', async () => {
        const u = await newUser(ctx);
        const { cookie } = await enableTwoFactor(u);

        // Regenerate backup codes (invalidate + regenerate).
        let res = await postPrefs(u, { action: 'invalidatetotpbackups' }, cookie);
        assert.equal(res.status, 200, `invalidatetotpbackups failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);

        const backupRes = await authedFetch(`${u.baseUrl}authentication/generateBackupCodes`, cookie, { method: 'POST' });
        assert.equal(backupRes.status, 200, `generateBackupCodes failed: HTTP ${backupRes.status}`);
        const backupText = await backupRes.text();
        const backupCodes = backupText.split('\n').map((l) => l.trim()).filter((l) => /^[0-9a-f-]{36}$/i.test(l));
        assert.equal(backupCodes.length, 10, `expected 10 backup codes, got ${backupCodes.length}: ${backupText}`);

        // Disabling with the wrong password → 403.
        res = await postPrefs(u, { action: 'update', useTwoFactor: false, disableTwoFactorPassword: 'wrong-password', encrypt: false, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true }, cookie);
        assert.equal(res.status, 403, `expected 403, got ${res.status} ${JSON.stringify(res.body)}`);

        // Disabling with the right password → 200.
        res = await postPrefs(u, { action: 'update', useTwoFactor: false, disableTwoFactorPassword: u.password, encrypt: false, storeEmail: false, locale: 'en_US', currency: 'USD', showDeleted: true }, cookie);
        assert.equal(res.status, 200, `disable 2FA failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);

        // Fresh login succeeds with no 2FA challenge.
        const loginRes = await login(u.baseUrl, u.email, u.password);
        assert.equal(loginRes.status, 200, `login failed: HTTP ${loginRes.status}`);
        assert.equal(loginRes.body.success, true, `login returned ${JSON.stringify(loginRes.body)}`);

        // Preferences report 2FA disabled.
        const prefs = await getPrefs(u, loginRes.cookie);
        assert.equal(prefs.useTwoFactor, false, `2FA not disabled: ${JSON.stringify(prefs)}`);
        u.cookie = loginRes.cookie;   // keep the fixture's session current for cleanup
    });
});

describe('preferences', () => {
    it('updates storeEmail, locale, currency, dateFormat and showDeleted', async () => {
        const u = await newUser(ctx);

        // Defaults for a fresh user.
        let prefs = await getPrefs(u);
        assert.equal(prefs.storeEmail, false, `expected storeEmail false, got ${JSON.stringify(prefs)}`);
        assert.equal(prefs.showDeleted, true, `expected showDeleted true, got ${JSON.stringify(prefs)}`);

        const res = await postPrefs(u, {
            action: 'update',
            encrypt: false,
            useTwoFactor: false,
            storeEmail: true,
            locale: 'fr_CA',
            currency: 'EUR',
            dateFormat: 'dd/MM/yyyy',
            showDeleted: false,
        });
        assert.equal(res.status, 200, `preferences update failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);

        prefs = await getPrefs(u);
        assert.equal(prefs.storeEmail, true, `storeEmail not updated: ${JSON.stringify(prefs)}`);
        assert.equal(prefs.locale, 'fr_CA', `locale not updated: ${JSON.stringify(prefs)}`);
        assert.equal(prefs.currency, 'EUR', `currency not updated: ${JSON.stringify(prefs)}`);
        assert.equal(prefs.dateFormat, 'dd/MM/yyyy', `dateFormat not updated: ${JSON.stringify(prefs)}`);
        assert.equal(prefs.showDeleted, false, `showDeleted not updated: ${JSON.stringify(prefs)}`);

        // The email is stored (storeEmail = true) — verify it round-trips through the DB.
        const storedEmail = psqlQuery(`SELECT email FROM users WHERE id = ${u.user.id};`).trim();
        assert.equal(storedEmail, u.email, `email not stored: ${storedEmail}`);
    });

    it('accepts the blank (Default) locale but rejects a blank currency', async () => {
        const u = await newUser(ctx);
        // A blank currency is invalid: the currency must always be an explicit pick
        // (Preferences no longer offers a Default option for currency).
        const bad = await postPrefs(u, {
            action: 'update',
            encrypt: false,
            useTwoFactor: false,
            storeEmail: false,
            locale: 'en_US',
            currency: '',
            dateFormat: '',
            showDeleted: true,
        });
        assert.equal(bad.status, 400, 'expected blank currency to be rejected, got HTTP ' + bad.status);
        // A blank locale remains valid (Default) and round-trips.
        const res = await postPrefs(u, {
            action: 'update',
            encrypt: false,
            useTwoFactor: false,
            storeEmail: false,
            locale: '',
            currency: 'USD',
            dateFormat: '',
            showDeleted: true,
        });
        assert.equal(res.status, 200, 'saving Default locale failed: HTTP ' + res.status);
        const prefs = await getPrefs(u);
        assert.equal(prefs.locale, '', 'locale not Default: ' + JSON.stringify(prefs));
        assert.equal(prefs.currency, 'USD', 'currency not USD: ' + JSON.stringify(prefs));
        // Reading data with the Default locale must not break the read path.
        const listRes = await authedFetch(u.baseUrl + 'data/accounts.json', u.cookie);
        assert.equal(listRes.status, 200, 'accounts list failed with Default locale: HTTP ' + listRes.status);
        const listBody = await listRes.json();
        assert.equal(listBody.success, true, 'accounts list body: ' + JSON.stringify(listBody));
    });
});
