// Backend restore tests (node:test). One server for the file; each test
// creates its own throwaway user via newUser() because the tests mutate the
// user's data. All users are cleaned up in after().
//
// These tests exercise the replace-existing-data checkbox on the restore
// form: the form sends the option as a multipart form field (deleteData) and
// the server must honor it — and must not leave half-restored data behind
// when a replacement fails.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    checkPostgres,
    cleanupAll,
    insertAccount,
    insertCategory,
    insertTransaction,
    listAccounts,
    listCategories,
    listTransactions,
    newUser,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'restore', server: null, baseUrl: null, users: [] };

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

/** POST a restore request exactly the way the form does: multipart body with a `file` field and a `deleteData` form field. */
async function postRestore(u, backup, { deleteData = false, rawFile = null } = {}) {
    const form = new FormData();
    const content = rawFile !== null ? rawFile : JSON.stringify(backup);
    form.append('file', new Blob([content], { type: 'application/json' }), 'backup.json');
    form.append('deleteData', deleteData ? 'true' : 'false');
    const res = await fetch(`${u.baseUrl}data/restore`, {
        method: 'POST',
        headers: { Cookie: u.cookie },
        body: form,
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
}

function buildBackup(overrides = {}) {
    return {
        accounts: [
            {
                uuid: 'restored-account-uuid',
                name: 'Restored Checking',
                startDate: '2026-01-01',
                type: 'D',
                startBalance: '100.00',
                accountType: 'Checking',
            },
        ],
        categories: [
            {
                uuid: 'restored-category-uuid',
                name: 'Restored Food',
                type: 'E',
                periodType: 'MONTH',
                parent: null,
            },
        ],
        entries: [],
        transactions: [
            {
                uuid: 'restored-transaction-uuid',
                description: 'Restored Transaction',
                number: 'R-001',
                date: '2026-01-15',
                splits: [
                    {
                        amount: '42.50',
                        from: 'restored-account-uuid',
                        to: 'restored-category-uuid',
                        memo: 'Restored memo',
                    },
                ],
            },
        ],
        scheduledTransactions: [],
        ...overrides,
    };
}

describe('restore', () => {
    it('replaces the existing data when the delete-before-restore checkbox is checked', async () => {
        const u = await newUser(ctx);
        const account = await insertAccount(u, 'Old Checking');
        const category = await insertCategory(u, 'Old Food');
        await insertTransaction(u, { fromId: account.id, toId: category.id });

        const { status, body } = await postRestore(u, buildBackup(), { deleteData: true });
        assert.equal(status, 200, `restore failed: HTTP ${status} ${JSON.stringify(body)}`);
        assert.equal(body.success, true, `restore returned ${JSON.stringify(body)}`);

        // The old data must be gone.
        const accounts = await listAccounts(u);
        assert.ok(!accounts.some((a) => a.name === 'Old Checking'),
            `old account survived the replace-existing-data restore: ${JSON.stringify(accounts.map((a) => a.name))}`);
        const categories = await listCategories(u);
        assert.ok(!categories.some((c) => c.name === 'Old Food'),
            `old category survived the replace-existing-data restore: ${JSON.stringify(categories.map((c) => c.name))}`);
        const oldTransactions = await listTransactions(u, { source: account.id, limit: 10 });
        assert.ok(!oldTransactions.some((t) => t.description === 'Test Transaction'),
            `old transaction survived the replace-existing-data restore: ${JSON.stringify(oldTransactions)}`);

        // The restored data must be present.
        const restoredAccount = accounts.find((a) => a.name === 'Restored Checking');
        assert.ok(restoredAccount, `restored account missing: ${JSON.stringify(accounts.map((a) => a.name))}`);
        const restoredCategory = categories.find((c) => c.name === 'Restored Food');
        assert.ok(restoredCategory, `restored category missing: ${JSON.stringify(categories.map((c) => c.name))}`);
        const transactions = await listTransactions(u, { source: restoredAccount.id, limit: 10 });
        assert.ok(transactions.some((t) => t.description === 'Restored Transaction'),
            `restored transaction missing: ${JSON.stringify(transactions)}`);
    });

    it('leaves the original data intact when a replacement fails (malformed backup file)', async () => {
        const u = await newUser(ctx);
        const account = await insertAccount(u, 'Keeper Checking');
        const category = await insertCategory(u, 'Keeper Food');
        await insertTransaction(u, { fromId: account.id, toId: category.id });

        const { status, body } = await postRestore(u, null, { deleteData: true, rawFile: 'this is not JSON{{' });
        assert.notEqual(status, 200, `expected a failed restore, got HTTP ${status} ${JSON.stringify(body)}`);

        const accounts = await listAccounts(u);
        assert.ok(accounts.some((a) => a.name === 'Keeper Checking'),
            `original account was deleted by the failed restore: ${JSON.stringify(accounts.map((a) => a.name))}`);
        const categories = await listCategories(u);
        assert.ok(categories.some((c) => c.name === 'Keeper Food'),
            `original category was deleted by the failed restore: ${JSON.stringify(categories.map((c) => c.name))}`);
        const transactions = await listTransactions(u, { source: account.id, limit: 10 });
        assert.ok(transactions.some((t) => t.description === 'Test Transaction'),
            `original transaction was deleted by the failed restore: ${JSON.stringify(transactions)}`);
    });

    it('leaves the original data intact when a replacement fails mid-restore', async () => {
        const u = await newUser(ctx);
        const account = await insertAccount(u, 'Keeper Checking');
        const category = await insertCategory(u, 'Keeper Food');
        await insertTransaction(u, { fromId: account.id, toId: category.id });

        // A valid backup whose budget entry references a category that does
        // not exist — the restore fails partway through, after the delete.
        const backup = buildBackup({
            entries: [{ date: '2026-01-15', category: 'no-such-category-uuid', amount: '10.00' }],
        });
        const { status, body } = await postRestore(u, backup, { deleteData: true });
        assert.notEqual(status, 200, `expected a failed restore, got HTTP ${status} ${JSON.stringify(body)}`);

        const accounts = await listAccounts(u);
        assert.ok(accounts.some((a) => a.name === 'Keeper Checking'),
            `original account was deleted by the failed restore: ${JSON.stringify(accounts.map((a) => a.name))}`);
        assert.ok(!accounts.some((a) => a.name === 'Restored Checking'),
            `restored account survived the failed restore: ${JSON.stringify(accounts.map((a) => a.name))}`);
        const categories = await listCategories(u);
        assert.ok(categories.some((c) => c.name === 'Keeper Food'),
            `original category was deleted by the failed restore: ${JSON.stringify(categories.map((c) => c.name))}`);
        assert.ok(!categories.some((c) => c.name === 'Restored Food'),
            `restored category survived the failed restore: ${JSON.stringify(categories.map((c) => c.name))}`);
        const transactions = await listTransactions(u, { source: account.id, limit: 10 });
        assert.ok(transactions.some((t) => t.description === 'Test Transaction'),
            `original transaction was deleted by the failed restore: ${JSON.stringify(transactions)}`);
    });
});
