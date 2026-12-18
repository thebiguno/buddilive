import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProvider } from '../context/AppContext';
import { PreferencesEditor } from '../components/preferences/PreferencesEditor';
import { api } from '../lib/api';
import { mockApi } from './mock-api';

const AUTO_COPY_LABEL = 'Automatically Copy Budgeted Amounts to Next Period';

const PREFS = {
    encrypt: false,
    storeEmail: false,
    locale: 'en_US',
    currency: 'USD',
    dateFormat: null,
    useTwoFactor: false,
    showDeleted: true,
    autoCopyBudget: false,
    success: true,
};

function renderEditor(prefs) {
    api.preferences.get.mockResolvedValue(prefs);
    api.get.mockResolvedValue({ data: [] });
    api.preferences.save.mockResolvedValue({ success: true });
    const onClose = vi.fn();
    render(
        <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
            <PreferencesEditor open={true} onClose={onClose} />
        </AppProvider>
    );
    return { onClose };
}

describe('PreferencesEditor', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async (url) => {
            if (String(url).includes('stores/translations')) {
                return { ok: false, json: async () => ({}) };
            }
            return { ok: true, json: async () => ({ success: true }) };
        }));
        vi.stubGlobal('location', { reload: vi.fn() });
        mockApi();
    });

    it('shows the automatic budget copy checkbox off when the preference is off', async () => {
        renderEditor(PREFS);

        const checkbox = await screen.findByLabelText(AUTO_COPY_LABEL);
        expect(checkbox).not.toBeChecked();
    });

    it('shows the automatic budget copy checkbox checked when the preference is on', async () => {
        renderEditor({ ...PREFS, autoCopyBudget: true });

        expect(await screen.findByLabelText(AUTO_COPY_LABEL)).toBeChecked();
    });

    it('sends the automatic budget copy preference when saving', async () => {
        const user = userEvent.setup();
        renderEditor(PREFS);

        const checkbox = await screen.findByLabelText(AUTO_COPY_LABEL);
        await user.click(checkbox);
        expect(checkbox).toBeChecked();

        await user.click(await screen.findByRole('button', { name: /^OK$/i }));

        await waitFor(() => expect(api.preferences.save).toHaveBeenCalled());
        const payload = api.preferences.save.mock.calls[0][0];
        expect(payload.action).toBe('update');
        expect(payload.autoCopyBudget).toBe(true);
    });

    it('sends the preference as false when it is switched off', async () => {
        const user = userEvent.setup();
        renderEditor({ ...PREFS, autoCopyBudget: true });

        const checkbox = await screen.findByLabelText(AUTO_COPY_LABEL);
        await user.click(checkbox);
        expect(checkbox).not.toBeChecked();

        await user.click(await screen.findByRole('button', { name: /^OK$/i }));

        await waitFor(() => expect(api.preferences.save).toHaveBeenCalled());
        expect(api.preferences.save.mock.calls[0][0].autoCopyBudget).toBe(false);
    });

    it('offers a Default option for locale but not for currency', async () => {
        api.preferences.get.mockResolvedValue(PREFS);
        api.get.mockImplementation(async (url) => {
            if (String(url).includes('stores/locales')) {
                return { data: [{ value: 'en_US', text: 'English (United States)' }] };
            }
            if (String(url).includes('stores/currencies')) {
                return { data: [{ value: 'CAD', text: 'CAD' }, { value: 'USD', text: 'USD' }] };
            }
            return { data: [] };
        });
        api.preferences.save.mockResolvedValue({ success: true });
        render(
            <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
                <PreferencesEditor open={true} onClose={vi.fn()} />
            </AppProvider>
        );

        await screen.findByLabelText(AUTO_COPY_LABEL);
        const selects = [...document.querySelectorAll('select')];
        const localeSelect = selects.find(s => [...s.options].some(o => o.value === 'en_US'));
        const currencySelect = selects.find(s => [...s.options].some(o => o.value === 'CAD'));
        expect(localeSelect).toBeDefined();
        expect(currencySelect).toBeDefined();
        // Locale keeps its "Default" option; currency must be an explicit pick
        // (the backend rejects blank currency codes).
        expect([...localeSelect.options].some(o => o.value === '')).toBe(true);
        expect([...currencySelect.options].some(o => o.value === '')).toBe(false);
    });
});