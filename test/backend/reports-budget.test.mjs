// Backend report tests that depend on budgets (node:test). One server for the
// file, one throwaway user, with known transactions AND budget entries so the
// reports can be verified against the known data.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    insertAccount,
    insertBudgetEntry,
    insertCategory,
    insertTransaction,
    newUser,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'reports-budget', server: null, baseUrl: null, users: [], user: null };

const now = new Date();
const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
const toIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthStartIso = toIso(monthStart);
const monthEndIso = toIso(monthEnd);

let salary, groceries, food;

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    ctx.server = await startServer();
    ctx.baseUrl = ctx.server.baseUrl;
    ctx.user = await newUser(ctx);

    const checking = await insertAccount(ctx.user, 'Test Checking', { accountType: 'Test Checking', type: 'D', startBalance: '1000.00', startDate: monthStartIso });
    salary = await insertCategory(ctx.user, 'Test Salary', { type: 'I', periodType: 'MONTH' });
    groceries = await insertCategory(ctx.user, 'Test Groceries', { type: 'E', periodType: 'MONTH' });
    food = await insertCategory(ctx.user, 'Test Food', { type: 'E', periodType: 'MONTH' });

    await insertBudgetEntry(ctx.user, salary.id, '2000.00', monthStartIso, 'MONTH');
    await insertBudgetEntry(ctx.user, groceries.id, '100.00', monthStartIso, 'MONTH');
    await insertBudgetEntry(ctx.user, food.id, '200.00', monthStartIso, 'MONTH');

    await insertTransaction(ctx.user, { description: 'Test Salary Pay', number: 'T-001', date: monthStartIso, fromId: salary.id, toId: checking.id, memo: 'Salary', amount: '2000.00' });
    await insertTransaction(ctx.user, { description: 'Test Groceries', number: 'T-002', date: monthStartIso, fromId: checking.id, toId: groceries.id, memo: 'Groceries', amount: '100.00' });
    await insertTransaction(ctx.user, { description: 'Test Groceries 2', number: 'T-003', date: monthStartIso, fromId: checking.id, toId: groceries.id, memo: 'Groceries', amount: '50.00' });
    await insertTransaction(ctx.user, { description: 'Test Credit Food', number: 'T-004', date: monthStartIso, fromId: checking.id, toId: food.id, memo: 'Food', amount: '30.00' });
});

after(async () => {
    try { await cleanupAll(ctx); } catch (err) { console.error('Failed to clean up test users:', err); }
    try { if (ctx.server) await stopServer(ctx.server.proc); } catch (err) { console.error('Failed to stop server:', err); }
});

// Parse a formatted currency string like "$2,000.00" or "-$50.00" into a number.
function parseMoney(s) {
    const n = Number(String(s).replace(/[^0-9.\-]/g, ''));
    assert.ok(Number.isFinite(n), `not a money string: ${s}`);
    return n;
}

async function report(path, query = '') {
    const res = await authedFetch(`${ctx.baseUrl}data/report/${path}.json${query ? '?' + query : ''}`, ctx.user.cookie, { method: 'GET' });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `report ${path} failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    return body;
}

describe('budget-dependent reports', () => {
    it('budget vs actual compares budgeted and actual amounts per category', async () => {
        const body = await report('budgetvsactual', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const salaryRow = body.data.find((r) => r.category === 'Test Salary');
        const groceriesRow = body.data.find((r) => r.category === 'Test Groceries');
        const foodRow = body.data.find((r) => r.category === 'Test Food');
        assert.ok(salaryRow, `salary row missing: ${JSON.stringify(body.data)}`);
        assert.ok(groceriesRow, `groceries row missing: ${JSON.stringify(body.data)}`);
        assert.ok(foodRow, `food row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(salaryRow.budgeted - 2000.00) < 0.01, `expected 2000.00, got ${salaryRow.budgeted}`);
        assert.ok(Math.abs(salaryRow.actual - 2000.00) < 0.01, `expected 2000.00, got ${salaryRow.actual}`);
        assert.ok(Math.abs(groceriesRow.budgeted - 100.00) < 0.01, `expected 100.00, got ${groceriesRow.budgeted}`);
        assert.ok(Math.abs(groceriesRow.actual - 150.00) < 0.01, `expected 150.00, got ${groceriesRow.actual}`);
        assert.ok(Math.abs(foodRow.budgeted - 200.00) < 0.01, `expected 200.00, got ${foodRow.budgeted}`);
        assert.ok(Math.abs(foodRow.actual - 30.00) < 0.01, `expected 30.00, got ${foodRow.actual}`);
    });

    it('income and expenses by category shows actual vs budgeted with totals', async () => {
        const body = await report('incomeandexpensesbycategory', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const salaryRow = body.data.find((r) => r.source === 'Test Salary');
        const groceriesRow = body.data.find((r) => r.source === 'Test Groceries');
        const foodRow = body.data.find((r) => r.source === 'Test Food');
        assert.ok(salaryRow, `salary row missing: ${JSON.stringify(body.data)}`);
        assert.ok(groceriesRow, `groceries row missing: ${JSON.stringify(body.data)}`);
        assert.ok(foodRow, `food row missing: ${JSON.stringify(body.data)}`);
        assert.equal(salaryRow.actual, '$2,000.00');
        assert.equal(salaryRow.budgeted, '$2,000.00');
        assert.equal(salaryRow.difference, '$0.00');
        assert.equal(groceriesRow.actual, '$150.00');
        assert.equal(groceriesRow.budgeted, '$100.00');
        assert.equal(groceriesRow.difference, '-$50.00');
        assert.equal(foodRow.actual, '$30.00');
        assert.equal(foodRow.budgeted, '$200.00');
        assert.equal(foodRow.difference, '$170.00');

        const totalIncomeRow = body.data.find((r) => r.source === 'Total Income');
        const totalExpensesRow = body.data.find((r) => r.source === 'Total Expenses');
        assert.ok(totalIncomeRow, `total income row missing: ${JSON.stringify(body.data)}`);
        assert.ok(totalExpensesRow, `total expenses row missing: ${JSON.stringify(body.data)}`);
        assert.equal(totalIncomeRow.actual, '$2,000.00');
        assert.equal(totalIncomeRow.budgeted, '$2,000.00');
        assert.equal(totalExpensesRow.actual, '-$180.00');
        assert.equal(totalExpensesRow.budgeted, '-$300.00');

        const grandTotal = body.data.find((r) => r.source === 'Total');
        assert.ok(grandTotal, `total row missing: ${JSON.stringify(body.data)}`);
        assert.equal(grandTotal.actual, '$1,820.00');
        assert.equal(grandTotal.budgeted, '$1,700.00');
        assert.equal(grandTotal.difference, '$120.00');
    });

    it('average income and expenses by category computes the monthly averages', async () => {
        const body = await report('averageincomeandexpensesbycategory', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const salaryRow = body.data.find((r) => r.source === 'Test Salary');
        const groceriesRow = body.data.find((r) => r.source === 'Test Groceries');
        const foodRow = body.data.find((r) => r.source === 'Test Food');
        assert.ok(salaryRow, `salary row missing: ${JSON.stringify(body.data)}`);
        assert.ok(groceriesRow, `groceries row missing: ${JSON.stringify(body.data)}`);
        assert.ok(foodRow, `food row missing: ${JSON.stringify(body.data)}`);
        // Averages are computed via divide-then-multiply, so allow a few cents of drift.
        assert.ok(Math.abs(parseMoney(salaryRow.average) - 2000.00) < 0.15, `expected ~2000.00, got ${salaryRow.average}`);
        assert.ok(Math.abs(parseMoney(salaryRow.averageBudgeted) - 2000.00) < 0.15, `expected ~2000.00, got ${salaryRow.averageBudgeted}`);
        assert.ok(Math.abs(parseMoney(groceriesRow.average) - 150.00) < 0.15, `expected ~150.00, got ${groceriesRow.average}`);
        assert.ok(Math.abs(parseMoney(groceriesRow.averageBudgeted) - 100.00) < 0.15, `expected ~100.00, got ${groceriesRow.averageBudgeted}`);
        assert.ok(Math.abs(parseMoney(foodRow.average) - 30.00) < 0.15, `expected ~30.00, got ${foodRow.average}`);
        assert.ok(Math.abs(parseMoney(foodRow.averageBudgeted) - 200.00) < 0.15, `expected ~200.00, got ${foodRow.averageBudgeted}`);

        const incomeTotal = body.data.find((r) => r.source === 'Average Income / Month');
        const expensesTotal = body.data.find((r) => r.source === 'Average Expenses / Month');
        assert.ok(incomeTotal, `income total row missing: ${JSON.stringify(body.data)}`);
        assert.ok(expensesTotal, `expenses total row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(parseMoney(incomeTotal.average) - 2000.00) < 0.15, `expected ~2000.00, got ${incomeTotal.average}`);
        assert.ok(Math.abs(parseMoney(expensesTotal.average) - 180.00) < 0.15, `expected ~180.00, got ${expensesTotal.average}`);
    });
});
