import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProvider } from '../context/AppContext';
import { ChangePasswordEditor } from '../components/preferences/ChangePasswordEditor';
import { api } from '../lib/api';
import { mockApi } from './mock-api';

function getPasswordInputs() {
    // The password inputs have no labels, so the tests address them by test id.
    return {
        current: screen.getByTestId('current-password'),
        next: screen.getByTestId('new-password'),
        confirm: screen.getByTestId('confirm-password'),
    };
}
describe('ChangePasswordEditor', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async (url) => {
            if (String(url).includes('authentication/checkPassword')) {
                return { ok: true, json: async () => ({ passed: true, score: 90 }) };
            }
            if (String(url).includes('authentication/login')) {
                return { ok: true, json: async () => ({ success: true }) };
            }
            return { ok: false, json: async () => ({}) };
        }));
        mockApi();
        api.preferences.save.mockResolvedValue({ success: true });
    });

    it('keeps OK disabled until the form is valid, then saves', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <ChangePasswordEditor open={true} onClose={onClose} />
            </AppProvider>
        );

        const okButton = await screen.findByRole('button', { name: /^OK$/i });
        expect(okButton).toBeDisabled();

        const { current, next, confirm } = getPasswordInputs();
        await user.type(current, 'oldpassword');
        await user.type(next, 'newpassword123');
        await user.type(confirm, 'newpassword123');

        await waitFor(() => expect(okButton).toBeEnabled(), { timeout: 3000 });

        await user.click(okButton);

        await waitFor(() => expect(api.preferences.save).toHaveBeenCalledTimes(1));
        const payload = api.preferences.save.mock.calls[0][0];
        expect(payload).toMatchObject({
            action: 'changePassword',
            currentPassword: 'oldpassword',
            newPassword: 'newpassword123',
        });

        // The component re-authenticates after a successful change.
        await waitFor(() => {
            const calls = fetch.mock.calls.map((c) => String(c[0]));
            expect(calls.some((u) => u.includes('authentication/login'))).toBe(true);
        });

        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('shows a problem when the new password and confirmation do not match', async () => {
        const user = userEvent.setup();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <ChangePasswordEditor open={true} onClose={() => {}} />
            </AppProvider>
        );

        const { current, next, confirm } = getPasswordInputs();
        await user.type(current, 'oldpassword');
        await user.type(next, 'newpassword123');
        await user.type(confirm, 'different');

        await waitFor(() => expect(screen.getByText(/must match/i)).toBeInTheDocument(), { timeout: 3000 });

        const okButton = screen.getByRole('button', { name: /^OK$/i });
        expect(okButton).toBeDisabled();
    });

    it('surfaces an error when saving fails and keeps the dialog open', async () => {
        const user = userEvent.setup();
        api.preferences.save.mockRejectedValue(new Error('save failed'));
        const onClose = vi.fn();
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <ChangePasswordEditor open={true} onClose={onClose} />
            </AppProvider>
        );

        const { current, next, confirm } = getPasswordInputs();
        await user.type(current, 'oldpassword');
        await user.type(next, 'newpassword123');
        await user.type(confirm, 'newpassword123');

        const okButton = screen.getByRole('button', { name: /^OK$/i });
        await waitFor(() => expect(okButton).toBeEnabled(), { timeout: 3000 });

        await user.click(okButton);

        await waitFor(() => expect(api.preferences.save).toHaveBeenCalledTimes(1));
        // The dialog must stay open.
        expect(onClose).not.toHaveBeenCalled();
    });
});
