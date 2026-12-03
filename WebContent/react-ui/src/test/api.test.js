import { describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';

// Exercises the real request() wrapper (no module mock): a stubbed global
// fetch stands in for the network. The stub is removed by the global
// afterEach in setup.js (vi.unstubAllGlobals).

function stubFetch(impl) {
    vi.stubGlobal('fetch', vi.fn(impl));
}

describe('api', () => {
    it('parses JSON responses', async () => {
        stubFetch(async () => ({ ok: true, text: async () => JSON.stringify({ success: true, data: [1, 2] }) }));
        const result = await api.get('data/accounts.json');
        expect(result).toEqual({ success: true, data: [1, 2] });
    });

    it('returns null for an empty body', async () => {
        stubFetch(async () => ({ ok: true, text: async () => '' }));
        expect(await api.get('data/accounts.json')).toBeNull();
    });

    it('returns raw text for non-JSON bodies', async () => {
        stubFetch(async () => ({ ok: true, text: async () => 'not json' }));
        expect(await api.get('data/accounts.json')).toBe('not json');
    });

    it('throws an error carrying the server message on failure', async () => {
        stubFetch(async () => ({ ok: false, status: 500, statusText: 'Internal Server Error', json: async () => ({ msg: 'boom' }) }));
        await expect(api.get('data/accounts.json')).rejects.toThrow('boom');
    });

    it('falls back to statusText when the error body has no msg', async () => {
        stubFetch(async () => ({ ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('no json'); } }));
        const err = await api.get('data/accounts.json').catch((e) => e);
        expect(err.message).toBe('Not Found');
        expect(err.status).toBe(404);
    });

    it('posts JSON with the content type header', async () => {
        stubFetch(async (url, options) => {
            expect(url).toBe('data/accounts');
            expect(options.method).toBe('POST');
            expect(options.headers['Content-Type']).toBe('application/json');
            expect(JSON.parse(options.body)).toEqual({ action: 'insert', name: 'X' });
            return { ok: true, text: async () => JSON.stringify({ success: true }) };
        });
        const result = await api.post('data/accounts', { action: 'insert', name: 'X' });
        expect(result).toEqual({ success: true });
    });

    it('posts FormData without a JSON content type', async () => {
        const form = new FormData();
        form.append('file', 'x');
        stubFetch(async (url, options) => {
            expect(url).toBe('data/backup');
            expect(options.body).toBe(form);
            expect(options.headers['Content-Type']).toBeUndefined();
            return { ok: true, text: async () => JSON.stringify({ success: true }) };
        });
        await api.post('data/backup', form);
    });
});
