// Backend report tests (node:test). One server for the file, one throwaway user.
// Inserts a small, known set of transactions and verifies report output for
// the reports that depend only on transaction data. Dates are derived from the
// current month so the tests stay valid as time moves on.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    authedFetch,
    checkPostgres,
    cleanupAll,
    insertAccount,
    insertCategory,
    insertTransaction,
    newUser,
    startServer,
    stopServer,
    sweepStaleUsers,
} from './helpers.mjs';

const ctx = { name: 'reports', server: null, baseUrl: null, users: [], user: null };

before(async () => {
    checkPostgres();
    sweepStaleUsers(ctx.name);
    ctx.server = await startServer();
    ctx.baseUrl = ctx.server.baseUrl;
    ctx.user = await newUser(ctx);

    checking = await insertAccount(ctx.user, 'Test Checking', { accountType: 'Test Checking', type: 'D', startBalance: '1000.00', startDate: monthStartIso });
    credit = await insertAccount(ctx.user, 'Test Credit', { accountType: 'Test Credit', type: 'C', startBalance: '-500.00', startDate: monthStartIso });
    salary = await insertCategory(ctx.user, 'Test Salary', { type: 'I', periodType: 'MONTH' });
    groceries = await insertCategory(ctx.user, 'Test Groceries', { type: 'E', periodType: 'MONTH' });
    food = await insertCategory(ctx.user, 'Test Food', { type: 'E', periodType: 'MONTH' });

    await insertTransaction(ctx.user, { description: 'Test Salary Pay', number: 'T-001', date: monthStartIso, fromId: salary.id, toId: checking.id, memo: 'Salary', amount: '2000.00' });
    await insertTransaction(ctx.user, { description: 'Test Groceries', number: 'T-002', date: monthStartIso, fromId: checking.id, toId: groceries.id, memo: 'Groceries', amount: '100.00' });
    await insertTransaction(ctx.user, { description: 'Test Groceries 2', number: 'T-003', date: monthStartIso, fromId: checking.id, toId: groceries.id, memo: 'Groceries', amount: '50.00' });
    await insertTransaction(ctx.user, { description: 'Test Credit Food', number: 'T-004', date: monthStartIso, fromId: credit.id, toId: food.id, memo: 'Food', amount: '30.00' });
});

after(async () => {
    try { await cleanupAll(ctx); } catch (err) { console.error('Failed to clean up test users:', err); }
    try { if (ctx.server) await stopServer(ctx.server.proc); } catch (err) { console.error('Failed to stop server:', err); }
});

// Fixture: first/last day of the current month, so the interval-based report
// queries always match the inserted transactions.
const now = new Date();
const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
const toIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthStartIso = toIso(monthStart);
const monthEndIso = toIso(monthEnd);
const todayIso = toIso(now);

let checking, credit, salary, groceries, food;

async function report(path, query = '') {
    const res = await authedFetch(`${ctx.baseUrl}data/report/${path}.json${query ? '?' + query : ''}`, ctx.user.cookie, { method: 'GET' });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `report ${path} failed: HTTP ${res.status} ${JSON.stringify(body)}`);
    return body;
}

describe('reports', () => {
    it('pie totals by category (income and expenses)', async () => {
        const income = await report('pietotalsbycategory', `type=I&interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(income.success, true);
        const incomeRow = income.data.find((r) => String(r.label).startsWith('Test Salary'));
        assert.ok(incomeRow, `salary row missing: ${JSON.stringify(income.data)}`);
        assert.ok(Math.abs(incomeRow.amount - 2000.00) < 0.01, `expected 2000.00, got ${incomeRow.amount}`);

        const expenses = await report('pietotalsbycategory', `type=E&interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(expenses.success, true);
        const groceriesRow = expenses.data.find((r) => String(r.label).startsWith('Test Groceries'));
        const foodRow = expenses.data.find((r) => String(r.label).startsWith('Test Food'));
        assert.ok(groceriesRow, `groceries row missing: ${JSON.stringify(expenses.data)}`);
        assert.ok(foodRow, `food row missing: ${JSON.stringify(expenses.data)}`);
        assert.ok(Math.abs(groceriesRow.amount - 150.00) < 0.01, `expected 150.00, got ${groceriesRow.amount}`);
        assert.ok(Math.abs(foodRow.amount - 30.00) < 0.01, `expected 30.00, got ${foodRow.amount}`);
    });

    it('monthly cash flow aggregates income and expenses per month', async () => {
        const body = await report('monthlycashflow', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const row = body.data.find((r) => r.month === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
        assert.ok(row, `month row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(row.income - 2000.00) < 0.01, `expected 2000.00, got ${row.income}`);
        assert.ok(Math.abs(row.expenses - 180.00) < 0.01, `expected 180.00, got ${row.expenses}`);
        assert.ok(Math.abs(row.net - 1820.00) < 0.01, `expected 1820.00, got ${row.net}`);
    });

    it('savings rate computes the monthly savings rate', async () => {
        const body = await report('savingsrate', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const row = body.data.find((r) => r.month === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
        assert.ok(row, `month row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(row.income - 2000.00) < 0.01, `expected 2000.00, got ${row.income}`);
        assert.ok(Math.abs(row.savings - 1820.00) < 0.01, `expected 1820.00, got ${row.savings}`);
        assert.match(row.savingsRateFormatted, /^91\.0%$/);
    });

    it('inflow and outflow by account sums debit/credit account balances', async () => {
        const body = await report('inflowandoutflowbyaccount', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const checkingRow = body.data.find((r) => r.source === 'Test Checking');
        const creditRow = body.data.find((r) => r.source === 'Test Credit');
        assert.ok(checkingRow, `checking row missing: ${JSON.stringify(body.data)}`);
        assert.ok(creditRow, `credit row missing: ${JSON.stringify(body.data)}`);
        assert.equal(checkingRow.inflow, '$2,000.00', `expected $2,000.00, got ${checkingRow.inflow}`);
        assert.equal(checkingRow.outflow, '$150.00', `expected $150.00, got ${checkingRow.outflow}`);
        assert.equal(checkingRow.difference, '$1,850.00', `expected $1,850.00, got ${checkingRow.difference}`);
        assert.equal(creditRow.outflow, '$30.00', `expected $30.00, got ${creditRow.outflow}`);
    });

    it('inflow and outflow by payee groups by transaction description', async () => {
        const body = await report('inflowandoutflowbypayee', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const payeeRow = body.data.find((r) => r.source === 'Test Credit Food');
        assert.ok(payeeRow, `payee row missing: ${JSON.stringify(body.data)}`);
        assert.equal(payeeRow.outflow, '$30.00', `expected $30.00, got ${payeeRow.outflow}`);
    });

    it('balances over time walks the running balances', async () => {
        const body = await report('balancesovertime', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        const last = body.data[body.data.length - 1];
        assert.ok(last, 'no data points');
        assert.ok(Math.abs(last[`a${checking.id}`] - 2850.00) < 0.01, `expected 2850.00, got ${last[`a${checking.id}`]}`);
        assert.ok(Math.abs(last[`a${credit.id}`] - (-530.00)) < 0.01, `expected -530.00, got ${last[`a${credit.id}`]}`);
        assert.ok(Math.abs(last.netWorth - 2320.00) < 0.01, `expected 2320.00, got ${last.netWorth}`);

        const netWorthOnly = await report('balancesovertime', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}&netWorthOnly=true`);
        const lastNw = netWorthOnly.data[netWorthOnly.data.length - 1];
        assert.ok(Math.abs(lastNw.netWorth - 2320.00) < 0.01, `expected 2320.00, got ${lastNw.netWorth}`);
        assert.ok(!(`a${checking.id}` in lastNw), 'net worth only report should not include per-account keys');
    });

    it('projected balance projects stored balances forward', async () => {
        const body = await report('projectedbalance', `days=90`);
        assert.equal(body.success, true);
        assert.ok(body.accounts.some((a) => a === 'Test Checking'), `checking account missing: ${JSON.stringify(body.accounts)}`);
        assert.ok(body.accounts.some((a) => a === 'Test Credit'), `credit account missing: ${JSON.stringify(body.accounts)}`);
        const last = body.data[body.data.length - 1];
        assert.ok(last, 'no data points');
        assert.ok(Math.abs(last[`a${checking.id}`] - 8400.00) < 0.01, `expected 8400.00, got ${last[`a${checking.id}`]}`);
        assert.ok(Math.abs(last[`a${credit.id}`] - (-620.00)) < 0.01, `expected -620.00, got ${last[`a${credit.id}`]}`);
        assert.ok(Math.abs(last.netWorth - 7780.00) < 0.01, `expected 7780.00, got ${last.netWorth}`);
    });

    it('debt paydown tracks the credit account', async () => {
        const body = await report('debtpaydown', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        assert.ok(body.series.some((s) => s.name === 'Test Credit'), `credit series missing: ${JSON.stringify(body.series)}`);
        const last = body.data[body.data.length - 1];
        assert.ok(Math.abs(last[`a${credit.id}`] - (-530.00)) < 0.01, `expected -530.00, got ${last[`a${credit.id}`]}`);
    });

    it('category drilldown aggregates per category', async () => {
        const body = await report('categorydrilldown', `categoryId=${groceries.id}&interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(body.success, true);
        assert.equal(body.categoryName, 'Test Groceries');
        const row = body.data.find((r) => r.month === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
        assert.ok(row, `month row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(row.amount - 150.00) < 0.01, `expected 150.00, got ${row.amount}`);

        const income = await report('categorydrilldown', `categoryId=__income__&interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}`);
        assert.equal(income.success, true);
        assert.equal(income.categoryName, 'Income');
        const incomeRow = income.data.find((r) => r.month === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
        assert.ok(incomeRow, `month row missing: ${JSON.stringify(income.data)}`);
        assert.ok(Math.abs(incomeRow.amount - 2000.00) < 0.01, `expected 2000.00, got ${incomeRow.amount}`);
    });

    it('year over year compares the current period to the previous one', async () => {
        const body = await report('yearoveryear', `interval=PLUGIN_FILTER_THIS_MONTH`);
        assert.equal(body.success, true);
        assert.ok(Array.isArray(body.data), 'expected data array');
        const salaryRow = body.data.find((r) => r.category === 'Test Salary');
        assert.ok(salaryRow, `salary row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(salaryRow.current - 2000.00) < 0.01, `expected 2000.00, got ${salaryRow.current}`);
        assert.ok(Math.abs(salaryRow.previous - 0.00) < 0.01, `expected 0.00, got ${salaryRow.previous}`);
    });

    it('top payees by spend ranks expenses by payee', async () => {
        const body = await report('toppayeesbyspend', `interval=PLUGIN_FILTER_OTHER&startDate=${monthStartIso}&endDate=${monthEndIso}&topN=5`);
        assert.equal(body.success, true);
        assert.ok(Array.isArray(body.data), 'expected data array');
        const foodRow = body.data.find((r) => r.payee === 'Test Credit Food');
        assert.ok(foodRow, `payee row missing: ${JSON.stringify(body.data)}`);
        assert.ok(Math.abs(foodRow.spend - 30.00) < 0.01, `expected 30.00, got ${foodRow.spend}`);
    });
});
