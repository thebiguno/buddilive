import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProvider } from '../context/AppContext';
import App from '../App';
import { api } from '../lib/api';
import { mockApi } from './mock-api';

const CATEGORIES = {
    success: true,
    period: '12/01/2026 - 12/31/2026',
    previousPeriod: '11/01/2026 - 11/30/2026',
    date: '2026-12-01',
    children: [
        {
            id: 10,
            name: 'Groceries',
            current: '450.00',
            currentAmount: 450,
            previous: '0.00',
            actual: '242.25',
            difference: '207.75',
            children: [],
        },
        {
            id: 11,
            name: 'Old Groceries',
            deleted: true,
            current: '',
            currentAmount: 0,
            previous: '',
            actual: '',
            difference: '',
            children: [],
        },
    ],
};

describe('App budget delete refresh', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async (url) => {
            if (String(url).includes('stores/translations')) {
                return { ok: false, json: async () => ({}) };
            }
            return { ok: true, json: async () => ({ success: true }) };
        }));
        vi.stubGlobal('location', { reload: vi.fn() });
        mockApi();
        api.get.mockImplementation(async (url) => {
            if (String(url).includes('data/categories.json')) return CATEGORIES;
            return {};
        });
        api.categories.save.mockResolvedValue({ success: true });
        api.transactions.splitSources.mockResolvedValue({ from: [], to: [] });
    });

    it('refetches the budget tree after a category is deleted', async () => {
        const user = userEvent.setup();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca', premium: 'Y' }}>
                <App />
            </AppProvider>
        );

        await user.click(await screen.findByText('My Budget'));
        const row = await screen.findByText('Groceries');

        const categoriesCalls = () =>
            api.get.mock.calls.filter(c => String(c[0]).includes('data/categories.json')).length;
        const initial = categoriesCalls();
        expect(initial).toBeGreaterThan(0);

        await user.click(row);
        await user.click(await screen.findByRole('button', { name: /Delete Category/i }));
        await user.click(await screen.findByRole('button', { name: /^Yes$/i }));

        await waitFor(() => expect(api.categories.save).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'delete', id: 10 }),
        ));
        // The tree must refetch after the delete instead of showing a stale row.
        await waitFor(() => expect(categoriesCalls()).toBeGreaterThan(initial));
    });

    it('refetches the budget tree after a category is restored', async () => {
        const user = userEvent.setup();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca', premium: 'Y' }}>
                <App />
            </AppProvider>
        );

        await user.click(await screen.findByText('My Budget'));
        const row = await screen.findByText('Old Groceries');

        const categoriesCalls = () =>
            api.get.mock.calls.filter(c => String(c[0]).includes('data/categories.json')).length;
        const initial = categoriesCalls();

        await user.click(row);
        await user.click(await screen.findByRole('button', { name: /Restore Category/i }));
        await user.click(await screen.findByRole('button', { name: /^Yes$/i }));

        await waitFor(() => expect(api.categories.save).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'undelete', id: 11 }),
        ));
        // The tree must refetch after the restore instead of showing a stale row.
        await waitFor(() => expect(categoriesCalls()).toBeGreaterThan(initial));
    });
});