// Seeds the shared test account with demo data for dark-theme screenshot work.
// Reuses the repo's backend test helpers against the running server.
// Usage: node seed-demo-data.mjs   (BUDDI_TEST_PASSWORD env required)
// Import paths are relative to this file (scripts/screenshot/).
import { login, insertAccount, insertCategory, insertTransaction, insertBudgetEntry } from '../../test/backend/helpers.mjs';

const baseUrl = 'http://localhost:8686/buddilive/';
const email = 'buddilive-ai-test@digitalcave.ca';

const res = await login(baseUrl, email, process.env.BUDDI_TEST_PASSWORD);
if (res.status !== 200 || res.body?.success !== true) {
	throw new Error('login failed: ' + res.status + ' ' + JSON.stringify(res.body));
}
const u = { baseUrl, cookie: res.cookie };

// Accounts
const checking = await insertAccount(u, 'Checking', { accountType: 'Checking', type: 'D', startBalance: '2500.00', startDate: '2026-09-01' });
const savings = await insertAccount(u, 'Savings', { accountType: 'Savings', type: 'D', startBalance: '5000.00', startDate: '2026-09-01' });
const credit = await insertAccount(u, 'Credit Card', { accountType: 'Credit Card', type: 'C', startBalance: '-150.00', startDate: '2026-09-01' });

// Categories
const salary = await insertCategory(u, 'Salary', { type: 'I', periodType: 'MONTH' });
const interest = await insertCategory(u, 'Interest Income', { type: 'I', periodType: 'MONTH' });
const rent = await insertCategory(u, 'Rent', { type: 'E', periodType: 'MONTH' });
const groceries = await insertCategory(u, 'Groceries', { type: 'E', periodType: 'MONTH' });
const utilities = await insertCategory(u, 'Utilities', { type: 'E', periodType: 'MONTH' });
const entertainment = await insertCategory(u, 'Entertainment', { type: 'E', periodType: 'MONTH' });
const dining = await insertCategory(u, 'Dining Out', { type: 'E', periodType: 'MONTH' });

const months = ['2026-10', '2026-11', '2026-12'];
for (const m of months) {
	const day = (d) => `${m}-${String(d).padStart(2, '0')}`;
	// Salary into Checking on the 1st
	await insertTransaction(u, { description: 'Monthly Salary', number: 'SAL-' + m, date: day('01'), fromId: salary.id, toId: checking.id, memo: 'Payroll', amount: '4200.00' });
	// Rent on the 2nd
	await insertTransaction(u, { description: 'Rent Payment', number: 'RENT-' + m, date: day('02'), fromId: checking.id, toId: rent.id, memo: 'Monthly rent', amount: '1500.00' });
	// Groceries a few times
	await insertTransaction(u, { description: 'Grocery Store', number: 'GR-' + m + 'a', date: day('05'), fromId: checking.id, toId: groceries.id, amount: '112.40' });
	await insertTransaction(u, { description: 'Grocery Store', number: 'GR-' + m + 'b', date: day('12'), fromId: checking.id, toId: groceries.id, amount: '86.15' });
	await insertTransaction(u, { description: 'Farmers Market', number: 'GR-' + m + 'c', date: day('20'), fromId: checking.id, toId: groceries.id, amount: '43.70' });
	// Utilities on the 10th
	await insertTransaction(u, { description: 'Electric Utility', number: 'EU-' + m, date: day('10'), fromId: checking.id, toId: utilities.id, amount: '96.30' });
	await insertTransaction(u, { description: 'Internet', number: 'NET-' + m, date: day('11'), fromId: checking.id, toId: utilities.id, amount: '79.99' });
	// Credit card spends
	await insertTransaction(u, { description: 'Restaurant', number: 'DO-' + m + 'a', date: day('08'), fromId: credit.id, toId: dining.id, amount: '54.20' });
	await insertTransaction(u, { description: ' Cinema', number: 'ENT-' + m, date: day('15'), fromId: credit.id, toId: entertainment.id, amount: '28.00' });
	// Credit card payment from Checking on the 18th
	await insertTransaction(u, { description: 'Credit Card Payment', number: 'CCP-' + m, date: day('18'), fromId: checking.id, toId: credit.id, amount: '250.00' });
	// Savings transfer on the 3rd
	await insertTransaction(u, { description: 'Transfer to Savings', number: 'TS-' + m, date: day('03'), fromId: checking.id, toId: savings.id, amount: '400.00' });
	// Interest income into savings
	await insertTransaction(u, { description: 'Savings Interest', number: 'INT-' + m, date: day('28'), fromId: interest.id, toId: savings.id, amount: '18.50' });
}

// Budget entries for December
for (const [cat, amount] of [[rent, '1500.00'], [groceries, '450.00'], [utilities, '200.00'], [entertainment, '100.00'], [dining, '150.00']]) {
	await insertBudgetEntry(u, cat.id, amount, '2026-12-01', 'MONTH');
}

console.log('seeded demo data for', email);