import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { AppProvider } from '../context/AppContext';
import { TransactionList } from '../components/transactions/TransactionList';
import { api } from '../lib/api';
import { mockApi } from './mock-api';

const ROWS = [
    {
        id: 11,
        date: '2026-01-15',
        description: 'Grocery run',
        created: '2026-01-15 10:00',
        modified: '2026-01-15 10:00',
        splits: [
            {
                id: 21,
                amount: '25.00',
                amountInDebitColumn: true,
                amountStyle: '',
                from: 'Test Checking',
                to: 'Food',
                fromId: 7,
                toId: 9,
                balance: '$1,025.00',
                balanceStyle: '',
            },
        ],
    },
    {
        id: 12,
        date: '2026-01-14',
        description: 'Paycheck',
        created: '2026-01-14 09:00',
        modified: '2026-01-14 09:00',
        splits: [
            {
                id: 22,
                amount: '2,500.00',
                amountInDebitColumn: false,
                amountStyle: '',
                from: 'Payroll',
                to: 'Test Checking',
                fromId: 8,
                toId: 7,
                balance: '$2,500.00',
                balanceStyle: '',
            },
        ],
    },
];

describe('TransactionList', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
        mockApi();
        api.transactions.list.mockResolvedValue({ success: true, data: ROWS });
    });

    it('renders the transactions returned by the API', async () => {
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <TransactionList selectedAccount={{ id: 7, name: 'Test Checking' }} />
            </AppProvider>
        );

        await waitFor(() => expect(api.transactions.list).toHaveBeenCalled());
        expect(await screen.findByText('Grocery run')).toBeInTheDocument();
        expect(await screen.findByText('Paycheck')).toBeInTheDocument();
        expect(screen.getByText('Test Checking → Food')).toBeInTheDocument();
        expect(screen.getByText('$1,025.00')).toBeInTheDocument();
    });

    it('calls onTransactionSelect when a row is clicked', async () => {
        const user = userEvent.setup();
        const onTransactionSelect = vi.fn();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <TransactionList
                    selectedAccount={{ id: 7, name: 'Test Checking' }}
                    onTransactionSelect={onTransactionSelect}
                />
            </AppProvider>
        );

        await waitFor(() => expect(api.transactions.list).toHaveBeenCalled());
        const row = await screen.findByText('Grocery run');
        await user.click(row);

        expect(onTransactionSelect).toHaveBeenCalledTimes(1);
        expect(onTransactionSelect.mock.calls[0][0].description).toBe('Grocery run');
    });

    it('reloads on save or account changes and keeps row selection local', async () => {
        const user = userEvent.setup();
        api.accounts.list.mockResolvedValue({
            children: [
                { id: 7, name: 'Checking account', nodeType: 'account', type: 'D', children: [] },
                { id: 8, name: 'Savings account', nodeType: 'account', type: 'D', children: [] },
            ],
        });
        api.transactions.splitSources.mockResolvedValue({ from: [], to: [] });
        render(<App />);

        await user.click(await screen.findByText('Checking account'));
        const first = await screen.findByText('Grocery run');
        expect(api.transactions.list).toHaveBeenLastCalledWith('?source=7&start=0&limit=0');
        api.transactions.list.mockClear();

        await user.click(first);
        expect(screen.getByPlaceholderText('Description')).toHaveValue('Grocery run');
        await user.click(screen.getByText('Paycheck'));
        expect(screen.getByPlaceholderText('Description')).toHaveValue('Paycheck');
        await user.click(screen.getByRole('button', { name: 'Clear' }));
        expect(screen.getByPlaceholderText('Description')).toHaveValue('');
        expect(api.transactions.list).not.toHaveBeenCalled();

        await user.click(first);
        await user.click(screen.getByRole('button', { name: 'Update Transaction' }));
        expect(api.transactions.save).toHaveBeenCalledWith(expect.objectContaining({ action: 'update', id: 11 }));
        expect(api.transactions.list).toHaveBeenCalledExactlyOnceWith('?source=7&start=0&limit=0');
        api.transactions.list.mockClear();

        await user.click(screen.getByText('Savings account'));
        expect(api.transactions.list).toHaveBeenCalledExactlyOnceWith('?source=8&start=0&limit=0');
    });

    it('passes the account id to the API', async () => {
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <TransactionList selectedAccount={{ id: 7, name: 'Test Checking' }} />
            </AppProvider>
        );

        await waitFor(() => expect(api.transactions.list).toHaveBeenCalled());
        const params = api.transactions.list.mock.calls[0][0];
        expect(params).toContain('source=7');
    });
});
