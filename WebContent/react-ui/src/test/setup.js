import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

import '@testing-library/jest-dom/vitest';

// Per-test teardown, independent of vitest `globals`:
//  - unmount the rendered DOM (RTL does not auto-cleanup without globals),
//  - remove any stubbed globals (e.g. fetch),
//  - restore any spies (e.g. the api methods created by mockApi()).
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
