// Backend CRUD tests (node:test). One server for the file, one throwaway user
// for the file. Covers insert / list / update / delete for accounts,
// categories, transactions and scheduled transactions.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    deleteAccount,
    deleteCategory,
    deleteScheduledTransaction,
    deleteTransaction,
    insertAccount,
    insertCategory,
    insertScheduledTransaction,
    insertTransaction,
    listAccounts,
    listCategories,
    listScheduledTransactions,
    listTransactions,
    newUser,
    psqlQuery,
    startServer,
    stopServer,
    sweepStaleUsers,
    undeleteAccount,
    undeleteCategory,
    updateAccount,
    updateCategory,
    updateScheduledTransaction,
    updateTransaction,
} from './helpers.mjs';

const ctx = { name: 'crud', server: null, baseUrl: null, users: [], user: null };

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    ctx.server = await startServer();
    ctx.baseUrl = ctx.server.baseUrl;
    ctx.user = await newUser(ctx);
});

after(async () => {
    try { await cleanupAll(ctx); } catch (err) { console.error('Failed to clean up test users:', err); }
    try { if (ctx.server) await stopServer(ctx.server.proc); } catch (err) { console.error('Failed to stop server:', err); }
});

describe('accounts', () => {
    it('inserts, lists, updates and hard-deletes an account', async () => {
        const account = await insertAccount(ctx.user, 'Crud Checking');
        let list = await listAccounts(ctx.user);
        assert.ok(list.some((a) => a.id === account.id && a.name === 'Crud Checking'), `account missing: ${JSON.stringify(list)}`);

        await updateAccount(ctx.user, account.id, { name: 'Crud Checking Renamed', accountType: 'Savings' });
        list = await listAccounts(ctx.user);
        const renamed = list.find((a) => a.id === account.id);
        assert.ok(renamed, 'renamed account missing from list');
        assert.equal(renamed.name, 'Crud Checking Renamed');
        assert.equal(renamed.accountType, 'Savings');

        await deleteAccount(ctx.user, account.id);
        list = await listAccounts(ctx.user);
        assert.ok(!list.some((a) => a.id === account.id), 'hard-deleted account still listed');
    });

    it('soft-deletes and undeletes an account that has transactions', async () => {
        const account = await insertAccount(ctx.user, 'Crud Linked Checking');
        const category = await insertCategory(ctx.user, 'Crud Linked Food');
        await insertTransaction(ctx.user, { fromId: account.id, toId: category.id, description: 'Crud Linked Tx' });

        await deleteAccount(ctx.user, account.id);
        let list = await listAccounts(ctx.user);
        let soft = list.find((a) => a.id === account.id);
        assert.ok(soft, 'soft-deleted account missing from list');
        assert.equal(soft.deleted, true);
        const rowCount = Number(psqlQuery(`SELECT count(*) FROM sources WHERE id = ${account.id};`).trim());
        assert.equal(rowCount, 1, 'soft delete removed the row');

        await undeleteAccount(ctx.user, account.id);
        list = await listAccounts(ctx.user);
        soft = list.find((a) => a.id === account.id);
        assert.ok(soft, 'undeleted account missing from list');
        assert.equal(soft.deleted, false);
    });

    it('rejects a duplicate account type with a conflicting type', async () => {
        await insertAccount(ctx.user, 'Crud Type Checking', { accountType: 'Credit', type: 'D' });
        const res = await authedFetch(`${ctx.user.baseUrl}data/accounts`, ctx.user.cookie, {
            method: 'POST',
            json: { action: 'insert', name: 'Crud Type Credit', accountType: 'Credit', type: 'C', startBalance: '0.00', startDate: '2026-01-01' },
        });
        assert.equal(res.status, 400, `expected 400, got ${res.status}`);
    });
});

describe('categories', () => {
    it('inserts, lists, updates and hard-deletes a category', async () => {
        const category = await insertCategory(ctx.user, 'Crud Food');
        let list = await listCategories(ctx.user);
        assert.ok(list.some((c) => c.id === category.id && c.name === 'Crud Food'), `category missing: ${JSON.stringify(list)}`);

        await updateCategory(ctx.user, category.id, { name: 'Crud Food Renamed' });
        list = await listCategories(ctx.user);
        const renamed = list.find((c) => c.id === category.id);
        assert.ok(renamed, 'renamed category missing from list');
        assert.equal(renamed.name, 'Crud Food Renamed');

        await deleteCategory(ctx.user, category.id);
        list = await listCategories(ctx.user);
        assert.ok(!list.some((c) => c.id === category.id), 'hard-deleted category still listed');
    });

    it('soft-deletes and undeletes a category that has transactions', async () => {
        const account = await insertAccount(ctx.user, 'Crud Category Linked Checking');
        const category = await insertCategory(ctx.user, 'Crud Linked Food Cat');
        await insertTransaction(ctx.user, { fromId: account.id, toId: category.id, description: 'Crud Category Tx' });

        await deleteCategory(ctx.user, category.id);
        let list = await listCategories(ctx.user);
        let soft = list.find((c) => c.id === category.id);
        assert.ok(soft, 'soft-deleted category missing from list');
        assert.equal(soft.deleted, true);
        const rowCount = Number(psqlQuery(`SELECT count(*) FROM sources WHERE id = ${category.id};`).trim());
        assert.equal(rowCount, 1, 'soft delete removed the row');

        await undeleteCategory(ctx.user, category.id);
        list = await listCategories(ctx.user);
        soft = list.find((c) => c.id === category.id);
        assert.ok(soft, 'undeleted category missing from list');
        assert.equal(soft.deleted, false);
    });

    it('creates a child category under a parent', async () => {
        const parent = await insertCategory(ctx.user, 'Crud Parent');
        const child = await insertCategory(ctx.user, 'Crud Child', { parent: parent.id });
        const list = await listCategories(ctx.user);
        const childNode = list.find((c) => c.id === child.id);
        assert.ok(childNode, 'child category missing from list');
        assert.equal(childNode.parent, parent.id);
    });

    it('rejects a category whose parent is an account', async () => {
        const account = await insertAccount(ctx.user, 'Crud Account Parent');
        const res = await authedFetch(`${ctx.user.baseUrl}data/categories`, ctx.user.cookie, {
            method: 'POST',
            json: { action: 'insert', name: 'Crud Bad Child', type: 'E', periodType: 'MONTH', parent: account.id },
        });
        assert.equal(res.status, 400, `expected 400, got ${res.status}`);
    });
});

describe('transactions', () => {
    it('inserts, updates and deletes a transaction', async () => {
        const account = await insertAccount(ctx.user, 'Crud Tx Checking');
        const category = await insertCategory(ctx.user, 'Crud Tx Food');
        await insertTransaction(ctx.user, { fromId: account.id, toId: category.id, description: 'Crud Tx Original', amount: '25.00' });

        let list = await listTransactions(ctx.user, { source: account.id });
        const inserted = list.find((t) => t.description === 'Crud Tx Original');
        assert.ok(inserted, `transaction not found in list: ${JSON.stringify(list)}`);
        assert.equal(inserted.splits[0].amountNumber, 25);

        await updateTransaction(ctx.user, inserted.id, {
            description: 'Crud Tx Updated',
            number: 'T-002',
            date: '2026-01-20',
            splits: [{ amount: '30.00', fromId: account.id, toId: category.id, memo: 'Updated memo' }],
        });
        list = await listTransactions(ctx.user, { source: account.id });
        const updated = list.find((t) => t.id === inserted.id);
        assert.ok(updated, 'updated transaction missing from list');
        assert.equal(updated.description, 'Crud Tx Updated');
        assert.equal(updated.number, 'T-002');
        assert.equal(updated.splits[0].amountNumber, 30);
        assert.equal(updated.splits[0].memo, 'Updated memo');

        await deleteTransaction(ctx.user, inserted.id);
        list = await listTransactions(ctx.user, { source: account.id });
        assert.ok(!list.some((t) => t.id === inserted.id), 'deleted transaction still listed');
    });

    it('rejects a transaction with a zero-amount split', async () => {
        const account = await insertAccount(ctx.user, 'Crud Zero Tx Checking');
        const category = await insertCategory(ctx.user, 'Crud Zero Tx Food');
        const res = await authedFetch(`${ctx.user.baseUrl}data/transactions`, ctx.user.cookie, {
            method: 'POST',
            json: {
                action: 'insert',
                description: 'Crud Zero Tx',
                number: 'T-003',
                date: '2026-01-15',
                splits: [{ amount: '0.00', fromId: account.id, toId: category.id, memo: 'Zero' }],
            },
        });
        assert.equal(res.status, 400, `expected 400, got ${res.status}`);
    });

    it('lists transactions with a search filter', async () => {
        const account = await insertAccount(ctx.user, 'Crud Search Checking');
        const category = await insertCategory(ctx.user, 'Crud Search Food');
        await insertTransaction(ctx.user, { fromId: account.id, toId: category.id, description: 'Crud Search Unique', number: 'T-004' });

        const q = new URLSearchParams({ source: String(account.id), start: '0', limit: '10', search: 'Search Unique' });
        const res = await authedFetch(`${ctx.user.baseUrl}data/transactions.json?${q}`, ctx.user.cookie);
        const body = await res.json();
        assert.equal(body.data.length, 1, `expected 1 match, got ${JSON.stringify(body.data)}`);
        assert.equal(body.data[0].description, 'Crud Search Unique');
    });
});

describe('scheduled transactions', () => {
    it('inserts, lists, updates and deletes a scheduled transaction', async () => {
        const account = await insertAccount(ctx.user, 'Crud Sched Checking');
        const category = await insertCategory(ctx.user, 'Crud Sched Food');
        await insertScheduledTransaction(ctx.user, {
            fromId: account.id,
            toId: category.id,
            name: 'Crud Scheduled',
            description: 'Crud Scheduled Tx',
        });

        let list = await listScheduledTransactions(ctx.user);
        const inserted = list.find((t) => t.description === 'Crud Scheduled Tx');
        assert.ok(inserted, `scheduled transaction not found: ${JSON.stringify(list)}`);
        assert.equal(inserted.name, 'Crud Scheduled');

        await updateScheduledTransaction(ctx.user, inserted.id, {
            name: 'Crud Scheduled Renamed',
            description: 'Crud Scheduled Tx Updated',
            number: 'ST-002',
            fromId: account.id,
            toId: category.id,
            splits: [{ amount: '30.00', fromId: account.id, toId: category.id, memo: 'Updated memo' }],
        });
        list = await listScheduledTransactions(ctx.user);
        const updated = list.find((t) => t.id === inserted.id);
        assert.ok(updated, 'updated scheduled transaction missing from list');
        assert.equal(updated.name, 'Crud Scheduled Renamed');
        assert.equal(updated.description, 'Crud Scheduled Tx Updated');

        await deleteScheduledTransaction(ctx.user, inserted.id);
        list = await listScheduledTransactions(ctx.user);
        assert.ok(!list.some((t) => t.id === inserted.id), 'deleted scheduled transaction still listed');
    });

    it('rejects a scheduled transaction with a zero-amount split', async () => {
        const account = await insertAccount(ctx.user, 'Crud Zero Sched Checking');
        const category = await insertCategory(ctx.user, 'Crud Zero Sched Food');
        const res = await authedFetch(`${ctx.user.baseUrl}data/scheduledtransactions`, ctx.user.cookie, {
            method: 'POST',
            json: {
                action: 'insert',
                name: 'Crud Zero Sched',
                scheduleDay: 1,
                scheduleWeek: 0,
                scheduleMonth: 0,
                repeat: 'SCHEDULE_FREQUENCY_MONTHLY_BY_DATE',
                start: '2026-01-01',
                transaction: {
                    description: 'Crud Zero Sched Tx',
                    number: 'ST-003',
                    splits: [{ amount: '0.00', fromId: account.id, toId: category.id, memo: 'Zero' }],
                },
            },
        });
        assert.equal(res.status, 400, `expected 400, got ${res.status}`);
    });
});
