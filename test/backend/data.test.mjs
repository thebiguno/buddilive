// Backend data tests (node:test). One server for the file, one throwaway user
// for the file (created in before(), deleted in after()). The user is never
// mutated in this file, so its session cookie stays valid for the whole run;
// each test creates the accounts/categories it needs.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    insertAccount,
    insertCategory,
    insertScheduledTransaction,
    insertTransaction,
    newUser,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'data', server: null, baseUrl: null, users: [], user: null };

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    ctx.server = await startServer();
    ctx.baseUrl = ctx.server.baseUrl;
    ctx.user = await newUser(ctx);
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

describe('backend data', () => {
    it('serves the home page', async () => {
        const res = await fetch(`${ctx.baseUrl}`, { redirect: 'follow' });
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.match(body, /<title>Buddi Live<\/title>/);
    });

    it('rejects unauthenticated /data/accounts.json', async () => {
        const res = await fetch(`${ctx.baseUrl}data/accounts.json`);
        // The private route must not hand back account data to anonymous callers.
        assert.notEqual(res.status, 200, `expected non-200, got ${res.status}`);
    });

    it('inserts an account and shows it in the tree', async () => {
        const account = await insertAccount(ctx.user);
        assert.match(account.balance, /1,?000\.00/);
    });

    it('inserts a category and sets its budget', async () => {
        const food = await insertCategory(ctx.user);

        // Set a budget entry for the current period.
        const setRes = await authedFetch(`${ctx.user.baseUrl}data/categories`, ctx.user.cookie, {
            method: 'POST',
            json: {
                action: 'set',
                categoryId: food.id,
                amount: '500.00',
                date: '2026-01-01',
                periodType: 'MONTH',
            },
        });
        const setBody = await setRes.json().catch(() => ({}));
        assert.equal(setRes.status, 200, `entry set failed: HTTP ${setRes.status} ${JSON.stringify(setBody)}`);
        assert.equal(setBody.success, true);

        // The category should now show up with the budgeted amount.
        const budgetRes = await authedFetch(`${ctx.user.baseUrl}data/categories.json?periodType=MONTH&date=2026-01-15`, ctx.user.cookie);
        const budgetBody = await budgetRes.json();
        const foodAfter = (budgetBody.children || []).find((node) => node.name === 'Food');
        assert.ok(foodAfter, `category missing after budget set: ${JSON.stringify(budgetBody)}`);
        assert.match(foodAfter.current, /500\.00/);
    });

    it('inserts a transaction and shows it in the list', async () => {
        const account = await insertAccount(ctx.user, 'Tx Checking');
        const category = await insertCategory(ctx.user, 'Tx Food');
        await insertTransaction(ctx.user, { fromId: account.id, toId: category.id });

        const listRes = await authedFetch(`${ctx.user.baseUrl}data/transactions.json?source=${account.id}&start=0&limit=10`, ctx.user.cookie);
        assert.equal(listRes.status, 200, `transaction list failed: HTTP ${listRes.status}`);
        const listBody = await listRes.json();
        const inserted = (listBody.data || []).find((t) => t.description === 'Test Transaction');
        assert.ok(inserted, `transaction not found in list: ${JSON.stringify(listBody)}`);
        assert.match(inserted.splits[0].memo, /Test memo/);
    });

    it('inserts a scheduled transaction and lists it', async () => {
        const account = await insertAccount(ctx.user, 'Sched Checking');
        const category = await insertCategory(ctx.user, 'Sched Food');
        await insertScheduledTransaction(ctx.user, { fromId: account.id, toId: category.id });

        const listRes = await authedFetch(`${ctx.user.baseUrl}data/scheduledtransactions.json`, ctx.user.cookie);
        assert.equal(listRes.status, 200, `scheduled transaction list failed: HTTP ${listRes.status}`);
        const listBody = await listRes.json();
        const inserted = (listBody.data || []).find((t) => t.description === 'Test Scheduled Transaction');
        assert.ok(inserted, `scheduled transaction not found in list: ${JSON.stringify(listBody)}`);
        assert.equal(inserted.name, 'Test Scheduled');
        assert.equal(inserted.splits[0].memo, 'Test scheduled memo');
    });
});
