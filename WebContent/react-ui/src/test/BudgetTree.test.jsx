import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProvider } from '../context/AppContext';
import { BudgetTree } from '../components/budget/BudgetTree';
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
    ],
};

function renderTree(onSelectionChange = vi.fn()) {
    api.get.mockResolvedValue(CATEGORIES);
    render(
        <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
            <BudgetTree periodType="MONTH" onSelectionChange={onSelectionChange} />
        </AppProvider>
    );
    return onSelectionChange;
}

describe('BudgetTree', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
        mockApi();
    });

    it('renders the budget categories returned by the API', async () => {
        renderTree();
        expect(await screen.findByText('Groceries')).toBeDefined();
    });

    it('selects the row and starts amount editing on the same click of the Current cell', async () => {
        const user = userEvent.setup();
        const onSelectionChange = renderTree();

        const cell = await screen.findByText('450.00');
        await user.click(cell);

        // The click must both select the row and open the inline amount editor.
        await waitFor(() => expect(onSelectionChange).toHaveBeenCalledWith(
            expect.objectContaining({ id: 10 }),
        ));
        expect(document.querySelector('input[inputmode="decimal"]')).not.toBeNull();
    });

    it('selects the row when clicking the name cell', async () => {
        const user = userEvent.setup();
        const onSelectionChange = renderTree();

        await user.click(await screen.findByText('Groceries'));
        await waitFor(() => expect(onSelectionChange).toHaveBeenCalledWith(
            expect.objectContaining({ id: 10 }),
        ));
    });
});