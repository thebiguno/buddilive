import { vi } from 'vitest';
import { api } from '../lib/api';

/**
 * Replaces every method on the shared api object with a vi.fn() that resolves
 * to {}, so component tests never reach the network. Per-test overrides still
 * work, e.g. `api.accounts.list.mockResolvedValue(TREE)`.
 *
 * The spies are restored automatically by the global afterEach in setup.js
 * (vi.restoreAllMocks), so each test gets a fresh mock — call this in your
 * beforeEach.
 */
export function mockApi() {
    for (const key of Object.keys(api)) {
        const value = api[key];
        if (typeof value === 'function') {
            vi.spyOn(api, key).mockImplementation(() => Promise.resolve({}));
        }
        else if (value && typeof value === 'object') {
            for (const sub of Object.keys(value)) {
                if (typeof value[sub] === 'function') {
                    vi.spyOn(value, sub).mockImplementation(() => Promise.resolve({}));
                }
            }
        }
    }
}
