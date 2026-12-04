import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
    authedFetch, checkPostgres, cleanupAll, insertAccount, insertCategory, insertScheduledTransaction, insertTransaction,
    listAccounts, newUser, psqlQuery, startServer, stopServer, sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'record-encryption', users: [] };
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

async function enableEncryption(user) {
    const response = await authedFetch(`${user.baseUrl}data/userpreferences`, user.cookie, {
        method: 'POST',
        json: { action: 'update', encrypt: true, encryptPassword: user.password },
    });
    assert.equal(response.status, 200, await response.text());
    const [version, rounds, salt, nonce, ciphertext] = psqlQuery(
        `SELECT encryption_key FROM users WHERE id = ${user.user.id};`).trim().split(':');
    const wrapped = Buffer.from(ciphertext, 'base64');
    const wrappingKey = pbkdf2Sync(user.password, Buffer.from(salt, 'base64'), Number(rounds), 32, 'sha256');
    const decipher = createDecipheriv('aes-256-gcm', wrappingKey, Buffer.from(nonce, 'base64'));
    decipher.setAAD(Buffer.from(`${version}:${rounds}`));
    decipher.setAuthTag(wrapped.subarray(-16));
    return Buffer.concat([decipher.update(wrapped.subarray(0, -16)), decipher.final()]);
}

function legacyValue(key, text) {
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return `1:${iv.toString('base64')}:${bytes.toString('base64')}`;
}

function readStoredName(account) {
    return psqlQuery(`SELECT name FROM sources WHERE id = ${account.id};`).trim();
}

function decryptNewValue(key, value) {
    assert.match(value, /^4:/, 'expected a Moss AES-GCM envelope');
    const [, nonce, ciphertext] = value.split(':');
    const bytes = Buffer.from(ciphertext, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64'));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString();
}

it('writes GCM financial records, reads old CBC fields alongside them, and preserves ciphertext-shaped input', async () => {
    const user = await newUser(ctx);
    const oldAccount = await insertAccount(user, 'Old CBC account');
    const category = await insertCategory(user);
    const key = await enableEncryption(user);
    const legacyName = legacyValue(key, 'Old CBC account');
    psqlQuery(`UPDATE sources SET name = '${legacyName}' WHERE id = ${oldAccount.id};`);

    // One account name is both a valid ciphertext and the user's literal text.
    const newAccount = await insertAccount(user, legacyName);
    assert.equal(decryptNewValue(key, readStoredName(newAccount)), legacyName);
    await insertTransaction(user, { fromId: oldAccount.id, toId: category.id });
    const stored = psqlQuery(`SELECT t.description, s.amount FROM transactions t JOIN splits s ON s.transaction_id = t.id
        WHERE t.user_id = ${user.user.id};`).trim().split('|');
    assert.equal(decryptNewValue(key, stored[0]), 'Test Transaction');
    assert.equal(Number(decryptNewValue(key, stored[1])), 25);

    const accounts = await listAccounts(user);
    assert.ok(accounts.some((account) => account.name === 'Old CBC account'));
    assert.ok(accounts.some((account) => account.name === legacyName));
    assert.equal(readStoredName(oldAccount), legacyName, 'a read must preserve the existing CBC field');

    const response = await authedFetch(`${user.baseUrl}data/userpreferences`, user.cookie, {
        method: 'POST',
        json: { action: 'update', encrypt: false, encryptPassword: user.password },
    });
    assert.equal(response.status, 200, await response.text());
    assert.equal(readStoredName(oldAccount), 'Old CBC account');
    assert.equal(readStoredName(newAccount), legacyName);
});

it('writes new GCM transactions when running a legacy CBC schedule', async () => {
    const user = await newUser(ctx);
    const account = await insertAccount(user);
    const category = await insertCategory(user);
    const key = await enableEncryption(user);
    const today = psqlQuery('SELECT CURRENT_DATE;').trim();
    await insertScheduledTransaction(user, {
        fromId: account.id, toId: category.id, start: today, end: today, repeat: 'SCHEDULE_FREQUENCY_EVERY_DAY',
    });
    const legacyDescription = legacyValue(key, 'Legacy schedule');
    const legacyAmount = legacyValue(key, '25.00');
    psqlQuery(`UPDATE scheduledtransactions SET description = '${legacyDescription}' WHERE user_id = ${user.user.id};`);
    psqlQuery(`UPDATE scheduledsplits SET amount = '${legacyAmount}' WHERE user_id = ${user.user.id};`);

    const response = await authedFetch(`${user.baseUrl}data/scheduledtransactions/execute`, user.cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: today,
    });
    assert.equal(response.status, 200, await response.text());
    const [description, amount] = psqlQuery(`SELECT t.description, s.amount FROM transactions t JOIN splits s ON s.transaction_id = t.id
        WHERE t.user_id = ${user.user.id};`).trim().split('|');
    assert.equal(decryptNewValue(key, description), 'Legacy schedule');
    assert.equal(decryptNewValue(key, amount), '25.00');
    assert.equal(psqlQuery(`SELECT description FROM scheduledtransactions WHERE user_id = ${user.user.id};`).trim(), legacyDescription);
});

it('fails closed when a stored GCM field has an invalid authentication tag', async () => {
    const user = await newUser(ctx);
    const account = await insertAccount(user);
    const key = await enableEncryption(user);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update('Authenticated name'), cipher.final(), cipher.getAuthTag()]);
    ciphertext[ciphertext.length - 1] ^= 1;
    const invalid = `4:${nonce.toString('base64')}:${ciphertext.toString('base64')}`;
    psqlQuery(`UPDATE sources SET name = '${invalid}' WHERE id = ${account.id};`);

    const response = await authedFetch(`${user.baseUrl}data/accounts.json`, user.cookie);
    assert.equal(response.status, 500);
    assert.ok(!(await response.text()).includes(invalid), 'corrupted ciphertext must not be returned as plaintext');
});
