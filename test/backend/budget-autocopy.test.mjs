// Automatic budget copy tests (node:test). One server for the file; one
// throwaway user per test, because the tests need different preference states
// (off by default / enabled) and separate categories per period type.
//
// Covers the "Automatically Copy Budgeted Amounts to Next Period" preference:
// budgeted amounts set several periods in the past are copied forward into every
// empty period up to the current one, for every budget period type.
//
// Period boundaries are never computed in JavaScript — the server is asked for
// them (`data/categories.json?...&offset=N` returns the period start date), so
// the tests do not depend on the local clock or on re-implementing the period
// arithmetic here.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    flattenTree,
    insertBudgetEntry,
    insertCategory,
    newUser,
    psqlQuery,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'budget-autocopy', server: null, baseUrl: null, users: [] };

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

// Every budget period type the app supports.
const PERIOD_TYPES = ['WEEK', 'SEMI_MONTH', 'MONTH', 'QUARTER', 'SEMI_YEAR', 'YEAR'];

// How many periods back to budget an amount, per period type.  The goal is a
// source period at least three months in the past with at least two empty
// periods between it and the current one, so the copy-forward has to run more
// than once.  Weekly and semi-monthly periods are much shorter than a month, so
// they need more of them.
const PERIODS_BACK = {
    WEEK: 13,
    SEMI_MONTH: 6,
    MONTH: 3,
    QUARTER: 3,
    SEMI_YEAR: 2,
    YEAR: 3,
};

// ------------------------------------------------------------- api helpers

async function getPrefs(u) {
    const res = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie);
    assert.equal(res.status, 200, `preferences GET failed: HTTP ${res.status}`);
    return res.json();
}

async function setAutoCopyBudget(u, enabled) {
    const res = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
        method: 'POST',
        json: {
            action: 'update',
            encrypt: false,
            storeEmail: false,
            locale: 'en_US',
            currency: 'USD',
            showDeleted: true,
            autoCopyBudget: enabled,
        },
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `preferences update failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.success, true, `preferences update returned ${JSON.stringify(body)}`);
}

/** The login-time task: scheduled transactions plus the automatic budget copy. */
async function runLoginTasks(u) {
    const today = new Date().toISOString().slice(0, 10);
    const res = await authedFetch(`${u.baseUrl}data/scheduledtransactions/execute`, u.cookie, {
        method: 'POST',
        json: today,
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `login task failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.success, true, `login task returned ${JSON.stringify(body)}`);
    return body;
}

/** Ask the server for the budget period `offset` periods away from today. */
async function period(u, periodType, offset = 0) {
    const today = new Date().toISOString().slice(0, 10);
    const res = await authedFetch(
        `${u.baseUrl}data/categories.json?periodType=${periodType}&date=${today}&offset=${offset}`,
        u.cookie,
    );
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `category list failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    return body;
}

/** The stored (unformatted) budget amount for a category in a period. */
function budgetAmount(periodBody, categoryId) {
    const node = flattenTree(periodBody.children).find((n) => n.id === categoryId);
    assert.ok(node, `category ${categoryId} missing from period ${JSON.stringify(periodBody)}`);
    return Number(node.currentAmount);
}

function storedEntryDates(u, categoryId) {
    return psqlQuery(`SELECT entry_date FROM entries WHERE user_id = ${u.user.id} AND category = ${categoryId} ORDER BY entry_date;`)
        .trim().split('\n').map((line) => line.trim()).filter(Boolean);
}

/** A fresh user with one category of `periodType` and an amount budgeted `back` periods ago. */
async function budgetedInPast(u, periodType, amount = '250.00', back = PERIODS_BACK[periodType]) {
    const category = await insertCategory(u, `Autocopy ${periodType}`, { periodType });
    const source = await period(u, periodType, -back);
    await insertBudgetEntry(u, category.id, amount, source.date, periodType);
    return { category, source, back };
}

// ------------------------------------------------------------------ tests

describe('automatic budget copy', () => {
    for (const periodType of PERIOD_TYPES) {
        it(`copies budgeted amounts forward for ${periodType} periods`, async () => {
            const u = await newUser(ctx);
            const { category, source, back } = await budgetedInPast(u, periodType);

            // The current period starts empty, and so do the ones between the
            // source and today.
            assert.equal(budgetAmount(await period(u, periodType, 0), category.id), 0,
                'expected the current period to start empty');

            await setAutoCopyBudget(u, true);
            const result = await runLoginTasks(u);
            assert.ok(result.budgetAmountsCopied >= 2,
                `expected at least two copied amounts, got ${JSON.stringify(result)}`);

            // Every period from the source up to the current one now carries the
            // amount, including the periods in between.
            for (let offset = -back; offset <= 0; offset++) {
                const p = await period(u, periodType, offset);
                assert.equal(budgetAmount(p, category.id), 250,
                    `${periodType} period ${p.date} (offset ${offset}) was not filled forward`);
            }

            // The copied rows are stored on the period start dates, from the source
            // period up to and including the current one.
            const expectedDates = [source.date];
            for (let offset = -(back - 1); offset <= 0; offset++) {
                expectedDates.push((await period(u, periodType, offset)).date);
            }
            assert.deepEqual(storedEntryDates(u, category.id), expectedDates.sort());

            // Running the task again changes nothing.
            const again = await runLoginTasks(u);
            assert.equal(again.budgetAmountsCopied, 0, 'the second run should be a no-op');
        });
    }

    it('is off by default and can be turned on and off', async () => {
        const u = await newUser(ctx);
        const { category } = await budgetedInPast(u, 'MONTH');

        const prefs = await getPrefs(u);
        assert.equal(prefs.autoCopyBudget, false, `expected the preference to default to off: ${JSON.stringify(prefs)}`);

        // With the preference off, the login task leaves the budget alone.
        const before = await runLoginTasks(u);
        assert.ok(!before.budgetAmountsCopied, `expected no copies while disabled: ${JSON.stringify(before)}`);
        assert.equal(budgetAmount(await period(u, 'MONTH', 0), category.id), 0, 'a disabled preference must not copy anything');

        await setAutoCopyBudget(u, true);
        assert.equal((await getPrefs(u)).autoCopyBudget, true, 'the preference did not persist');

        await setAutoCopyBudget(u, false);
        assert.equal((await getPrefs(u)).autoCopyBudget, false, 'the preference did not persist when turned off');
    });

    it('fills every empty period, not just the current one', async () => {
        const u = await newUser(ctx);
        const { category, back } = await budgetedInPast(u, 'MONTH');
        await setAutoCopyBudget(u, true);

        await runLoginTasks(u);
        for (let offset = -back; offset <= 0; offset++) {
            const p = await period(u, 'MONTH', offset);
            assert.equal(budgetAmount(p, category.id), 250, `MONTH period ${p.date} (offset ${offset}) is empty`);
        }
    });

    it('copies forward from the most recent budget, even when the user entered it', async () => {
        const u = await newUser(ctx);
        const { category } = await budgetedInPast(u, 'MONTH');

        // The user budgeted last month themselves; this month is still untouched.
        const previous = await period(u, 'MONTH', -1);
        await insertBudgetEntry(u, category.id, '99.00', previous.date, 'MONTH');

        await setAutoCopyBudget(u, true);
        await runLoginTasks(u);

        // The copy starts from the most recent budget - the amount the user entered,
        // not the older one - so the current period is filled from it, and nothing is
        // written to a period before it.
        assert.equal(budgetAmount(await period(u, 'MONTH', 0), category.id), 99, 'the current period was not filled from the latest budget');
        assert.equal(budgetAmount(await period(u, 'MONTH', -1), category.id), 99, 'a period the user set was overwritten');
        assert.equal(budgetAmount(await period(u, 'MONTH', -2), category.id), 0, 'a period before the latest budget was filled');
    });

    it('fills a period the user has zeroed out, the way Copy from Previous Period does', async () => {
        const u = await newUser(ctx);
        const { category } = await budgetedInPast(u, 'MONTH');

        // Zeroing a period is how the UI records "no budget for this period".  The
        // automatic copy treats it the way the Copy from Previous Period button does:
        // a zeroed period counts as empty and gets the amount copied into it.
        const current = await period(u, 'MONTH', 0);
        await insertBudgetEntry(u, category.id, '0', current.date, 'MONTH');

        await setAutoCopyBudget(u, true);
        const result = await runLoginTasks(u);

        assert.equal(budgetAmount(await period(u, 'MONTH', 0), category.id), 250, 'a zeroed period was not filled');
        // The two empty months in between are filled as well.
        assert.equal(result.budgetAmountsCopied, 3, `expected three copied amounts: ${JSON.stringify(result)}`);
    });

    it('leaves periods before the most recent budget alone', async () => {
        const u = await newUser(ctx);
        const { category } = await budgetedInPast(u, 'MONTH');

        // The most recent budget is last month, so the copy runs forward from there;
        // the older amount and the months before it are not touched.
        const previous = await period(u, 'MONTH', -1);
        await insertBudgetEntry(u, category.id, '99.00', previous.date, 'MONTH');
        const current = await period(u, 'MONTH', 0);
        await insertBudgetEntry(u, category.id, '0', current.date, 'MONTH');

        await setAutoCopyBudget(u, true);
        const result = await runLoginTasks(u);

        // The zeroed current period is filled from the most recent budget ...
        assert.equal(result.budgetAmountsCopied, 1, `expected one copied amount: ${JSON.stringify(result)}`);
        assert.equal(budgetAmount(await period(u, 'MONTH', 0), category.id), 99, 'the zeroed current period was not filled');
        // ... and nothing before the source is touched.
        assert.equal(budgetAmount(await period(u, 'MONTH', -2), category.id), 0, 'a period before the source was filled');
        assert.equal(budgetAmount(await period(u, 'MONTH', -3), category.id), 250, 'the source period changed');
    });

    it('only copies categories whose own period is empty', async () => {
        const u = await newUser(ctx);
        const monthly = await insertCategory(u, 'Autocopy Monthly', { periodType: 'MONTH' });
        const weekly = await insertCategory(u, 'Autocopy Weekly', { periodType: 'WEEK' });

        const source = await period(u, 'MONTH', -3);
        await insertBudgetEntry(u, monthly.id, '120.00', source.date, 'MONTH');

        await setAutoCopyBudget(u, true);
        const result = await runLoginTasks(u);

        assert.equal(budgetAmount(await period(u, 'MONTH', 0), monthly.id), 120, 'the monthly category was not copied');
        assert.equal(budgetAmount(await period(u, 'WEEK', 0), weekly.id), 0,
            `an unbudgeted weekly category was filled: ${JSON.stringify(result)}`);
    });

    it('does nothing when nothing has ever been budgeted', async () => {
        const u = await newUser(ctx);
        await insertCategory(u, 'Autocopy Never Budgeted', { periodType: 'MONTH' });
        await setAutoCopyBudget(u, true);

        const result = await runLoginTasks(u);
        assert.ok(!result.budgetAmountsCopied, `expected no copies: ${JSON.stringify(result)}`);
        assert.equal(psqlQuery(`SELECT count(*) FROM entries WHERE user_id = ${u.user.id};`).trim(), '0');
    });

    it('stores the copied amount encrypted when the user has encryption on', async () => {
        const u = await newUser(ctx);
        const { category } = await budgetedInPast(u, 'MONTH');

        const enableRes = await authedFetch(`${u.baseUrl}data/userpreferences`, u.cookie, {
            method: 'POST',
            json: {
                action: 'update',
                encrypt: true,
                encryptPassword: u.password,
                storeEmail: false,
                locale: 'en_US',
                currency: 'USD',
                showDeleted: true,
                autoCopyBudget: true,
            },
        });
        const enableBody = await enableRes.json().catch(() => ({}));
        assert.equal(enableRes.status, 200, `enable encryption failed: HTTP ${enableRes.status} ${JSON.stringify(enableBody)}`);

        await runLoginTasks(u);

        const dates = storedEntryDates(u, category.id);
        assert.ok(dates.length >= 2, `expected the amount to be copied forward: ${JSON.stringify(dates)}`);
        for (const date of dates) {
            const stored = psqlQuery(`SELECT amount FROM entries WHERE user_id = ${u.user.id} AND category = ${category.id} AND entry_date = '${date}';`).trim();
            assert.notEqual(stored, '250.00', `the copied amount for ${date} was stored in plaintext`);
        }
        // ...and it reads back as the right amount.
        assert.equal(budgetAmount(await period(u, 'MONTH', 0), category.id), 250, 'the copied encrypted amount did not decrypt');
    });
});