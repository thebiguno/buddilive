import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProvider, useApp } from '../context/AppContext';
import { AccountTree } from '../components/accounts/AccountTree';
import { api } from '../lib/api';
import { mockApi } from './mock-api';

const TREE = {
    success: true,
    children: [
        {
            id: 1,
            name: 'Test Savings',
            nodeType: 'account',
            type: 'D',
            balance: '$1,000.00',
            balanceStyle: '',
            style: '',
            children: [],
        },
        {
            id: 2,
            name: 'Property',
            nodeType: 'group',
            type: 'G',
            balance: null,
            balanceStyle: '',
            style: '',
            children: [
                {
                    id: 3,
                    name: 'House',
                    nodeType: 'account',
                    type: 'D',
                    balance: '$250,000.00',
                    balanceStyle: '',
                    style: '',
                    children: [],
                },
            ],
        },
    ],
};

describe('AccountTree', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
        mockApi();
        api.accounts.list.mockResolvedValue(TREE);
    });

    it('renders the account tree returned by the API', async () => {
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <AccountTree selectedAccount={null} onAccountSelect={() => {}} />
            </AppProvider>
        );

        await waitFor(() => expect(api.accounts.list).toHaveBeenCalled());
        expect(await screen.findByText('Test Savings')).toBeInTheDocument();
        expect(await screen.findByText('House')).toBeInTheDocument();
        expect(screen.getByText('$1,000.00')).toBeInTheDocument();
        expect(screen.getByText('$250,000.00')).toBeInTheDocument();
    });

    it('calls onAccountSelect when an account row is clicked', async () => {
        const user = userEvent.setup();
        const onAccountSelect = vi.fn();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <AccountTree selectedAccount={null} onAccountSelect={onAccountSelect} />
            </AppProvider>
        );

        await waitFor(() => expect(api.accounts.list).toHaveBeenCalled());
        const row = await screen.findByText('Test Savings');
        await user.click(row);

        expect(onAccountSelect).toHaveBeenCalledTimes(1);
        expect(onAccountSelect.mock.calls[0][0].name).toBe('Test Savings');
    });

    it('collapses and expands a group when its toggle is clicked', async () => {
        const user = userEvent.setup();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <AccountTree selectedAccount={null} onAccountSelect={() => {}} />
            </AppProvider>
        );

        await waitFor(() => expect(api.accounts.list).toHaveBeenCalled());
        expect(await screen.findByText('House')).toBeInTheDocument();

        // The group row renders a toggle button before the group name.
        const toggle = screen.getByTestId('tree-toggle');
        await user.click(toggle);

        await waitFor(() => expect(screen.queryByText('House')).not.toBeInTheDocument());

        await user.click(toggle);
        expect(await screen.findByText('House')).toBeInTheDocument();
    });

    it('shows an error when the API fails', async () => {
        api.accounts.list.mockRejectedValue(new Error('boom'));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <AccountTree selectedAccount={null} onAccountSelect={() => {}} />
                <ErrorProbe />
            </AppProvider>
        );

        await waitFor(() => expect(api.accounts.list).toHaveBeenCalled());
        // No tree rendered — the component shows nothing rather than crashing.
        expect(screen.queryByText('Test Savings')).not.toBeInTheDocument();
        // The provider captured the error (App.jsx renders it as an alert dialog).
        await waitFor(() => expect(screen.getByTestId('error-probe')).toHaveTextContent('boom'));
        errorSpy.mockRestore();
    });
});

function ErrorProbe() {
    const { error } = useApp();
    return <div data-testid="error-probe">{error ?? ''}</div>;
}
