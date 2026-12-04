import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProvider } from '../context/AppContext';
import { RestoreForm } from '../components/restore/RestoreForm';

function renderForm(onClose = vi.fn()) {
    const utils = render(
        <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
            <RestoreForm open={true} onClose={onClose} />
        </AppProvider>
    );
    return { ...utils, onClose };
}

function chooseFile(container, name = 'backup.json') {
    // The dialog renders inside a Radix portal, so query the document, not the container.
    const fileInput = document.querySelector('input[type="file"]');
    const file = new File(['{}'], name, { type: 'application/json' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    return file;
}

async function saveAndGetBody(user, container, { check }) {
    const checkbox = screen.getByRole('checkbox');
    if (check) await user.click(checkbox);
    chooseFile(container);

    const okButton = await screen.findByRole('button', { name: /^OK$/i });
    await waitFor(() => expect(okButton).toBeEnabled());
    await user.click(okButton);

    await waitFor(() => {
        const calls = fetch.mock.calls.map((c) => String(c[0]));
        expect(calls.some((u) => u.includes('data/restore'))).toBe(true);
    });
    const restoreCall = fetch.mock.calls.find((c) => String(c[0]).includes('data/restore'));
    const init = restoreCall[1];
    expect(init.method).toBe('POST');
    const body = init.body;
    expect(body).toBeInstanceOf(FormData);
    return body;
}

describe('RestoreForm', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async (url) => {
            const u = String(url);
            if (u.includes('stores/translations')) {
                return { ok: false, json: async () => ({}) };
            }
            return { ok: true, json: async () => ({ success: true }) };
        }));
        vi.stubGlobal('location', { reload: vi.fn() });
    });

    it('sends the replace-existing-data checkbox as a multipart form field', async () => {
        const user = userEvent.setup();
        const { container } = renderForm();

        const body = await saveAndGetBody(user, container, { check: true });
        expect(body.get('deleteData')).toBe('true');
        expect(body.get('file')).toBeInstanceOf(File);
    });

    it('sends deleteData=false when the replace-existing-data checkbox is not checked', async () => {
        const user = userEvent.setup();
        const { container } = renderForm();

        const body = await saveAndGetBody(user, container, { check: false });
        expect(body.get('deleteData')).toBe('false');
    });
});
