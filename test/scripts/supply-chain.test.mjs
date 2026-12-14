// Unit tests for the supply-chain gate helpers in scripts/npm-registry.mjs
// (used by check-release-age.mjs and check-deprecations.mjs). These are
// pure-logic tests: globalThis.fetch is stubbed, so they run offline and
// never touch the real cache file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    lockedPackages,
    fetchVersionMeta,
    ensureCached,
    directDependencyNames,
    classifyPublishAges,
    findDeprecated,
    deprecationReportState,
} from '../../scripts/npm-registry.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

// Builds an abbreviated-packument-shaped response from { version: { published, deprecated? } }.
function packument(versions) {
    const time = {};
    const out = {};
    for (const [version, info] of Object.entries(versions)) {
        time[version] = info.published;
        const entry = {};
        if (info.deprecated !== undefined) {
            entry.deprecated = info.deprecated;
        }
        out[version] = entry;
    }
    return { time, versions: out };
}

const PUBLISHED_2020 = '2020-01-01T00:00:00.000Z';

function stubFetch(handler) {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
        calls.push(String(url));
        return handler(url, opts);
    };
    return {
        calls,
        restore() {
            globalThis.fetch = original;
        },
    };
}

const okResponse = (body) => ({ ok: true, status: 200, json: async () => body });

// ---------------------------------------------------------------- lockedPackages

test('lockedPackages: skips the root entry and parses nested node_modules keys', () => {
    const locked = lockedPackages({
        packages: {
            '': { name: 'the-project' },
            'node_modules/a': { version: '1.0.0' },
            'node_modules/@scope/b': { version: '2.0.0' },
            'node_modules/a/node_modules/c': { version: '3.0.0' },
        },
    });
    assert.deepEqual(locked, [
        { name: 'a', version: '1.0.0' },
        { name: '@scope/b', version: '2.0.0' },
        { name: 'c', version: '3.0.0' },
    ]);
});

test('lockedPackages: throws on a lockfile without a usable packages map (fail closed)', () => {
    // A v1 lockfile or a mis-rooted file must never pass vacuously.
    assert.throws(() => lockedPackages({ lockfileVersion: 1, dependencies: {} }), /no packages map/);
    assert.throws(() => lockedPackages(null), /no packages map/);
    assert.throws(() => lockedPackages({ packages: [] }), /no packages map/);
    assert.throws(() => lockedPackages({ packages: 'x' }), /no packages map/);
});

test('lockedPackages: throws on unexpected keys or entries without a version', () => {
    assert.throws(
        () => lockedPackages({ packages: { weird: { version: '1.0.0' } } }),
        /unexpected lockfile package key: weird/,
    );
    assert.throws(() => lockedPackages({ packages: { 'node_modules/a': null } }), /no version/);
    assert.throws(() => lockedPackages({ packages: { 'node_modules/a': { version: 1 } } }), /no version/);
    assert.throws(() => lockedPackages({ packages: { 'node_modules/a': {} } }), /no version/);
});

// ---------------------------------------------------------------- fetchVersionMeta

test('fetchVersionMeta: returns published dates and deprecation notices', async () => {
    const stub = stubFetch(async () => okResponse(packument({
        '1.0.0': { published: PUBLISHED_2020 },
        '1.1.0': { published: '2021-01-01T00:00:00.000Z', deprecated: 'use 2.x' },
    })));
    try {
        const meta = await fetchVersionMeta('some-pkg');
        assert.deepEqual(meta, {
            '1.0.0': { published: PUBLISHED_2020 },
            '1.1.0': { published: '2021-01-01T00:00:00.000Z', deprecated: 'use 2.x' },
        });
        assert.equal(stub.calls[0], 'https://registry.npmjs.org/some-pkg');
    }
    finally {
        stub.restore();
    }
});

test('fetchVersionMeta: scoped names are URL-encoded into one path segment', async () => {
    const stub = stubFetch(async () => okResponse(packument({ '1.0.0': { published: PUBLISHED_2020 } })));
    try {
        await fetchVersionMeta('@scope/pkg');
        assert.equal(stub.calls[0], 'https://registry.npmjs.org/@scope%2Fpkg');
    }
    finally {
        stub.restore();
    }
});

test('fetchVersionMeta: skips versions without a publish time entry', async () => {
    const stub = stubFetch(async () => okResponse({
        time: { '1.0.0': PUBLISHED_2020 },
        versions: { '1.0.0': {}, '2.0.0': {} },
    }));
    try {
        const meta = await fetchVersionMeta('p');
        assert.deepEqual(Object.keys(meta), ['1.0.0']);
    }
    finally {
        stub.restore();
    }
});

test('fetchVersionMeta: fails on HTTP errors and malformed packuments', async () => {
    let stub = stubFetch(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    try {
        await assert.rejects(fetchVersionMeta('p'), /HTTP 503/);
    }
    finally {
        stub.restore();
    }
    stub = stubFetch(async () => okResponse({ versions: {} })); // no time map
    try {
        await assert.rejects(fetchVersionMeta('p'), /missing time or versions/);
    }
    finally {
        stub.restore();
    }
    stub = stubFetch(async () => okResponse(null));
    try {
        await assert.rejects(fetchVersionMeta('p'), /missing time or versions/);
    }
    finally {
        stub.restore();
    }
});

// ---------------------------------------------------------------- ensureCached

test('ensureCached: fetches each missing name once and reuses the cache afterwards', async () => {
    let count = 0;
    const stub = stubFetch(async () => {
        count++;
        return okResponse(packument({ '1.0.0': { published: PUBLISHED_2020 } }));
    });
    try {
        const cache = {};
        const errors = [];
        // The same name@version appears twice (e.g. nested lockfile entries).
        const locked = [{ name: 'a', version: '1.0.0' }, { name: 'a', version: '1.0.0' }];
        await ensureCached(cache, locked, (name, message) => errors.push(`${name}: ${message}`));
        assert.equal(count, 1, 'one fetch per name even with duplicate locked entries');
        assert.equal(cache.a.versions['1.0.0'].published, PUBLISHED_2020);
        assert.deepEqual(errors, []);

        await ensureCached(cache, locked, (name, message) => errors.push(`${name}: ${message}`));
        assert.equal(count, 1, 'cached entry is not refetched');
        assert.deepEqual(errors, []);
    }
    finally {
        stub.restore();
    }
});

test('ensureCached: refetches when the cached entry lacks a version the lockfile needs', async () => {
    let count = 0;
    const stub = stubFetch(async () => {
        count++;
        return okResponse(packument({ '2.0.0': { published: '2021-01-01T00:00:00.000Z' } }));
    });
    try {
        const cache = {
            a: { fetchedAt: Date.now(), versions: { '1.0.0': { published: PUBLISHED_2020 } } },
        };
        await ensureCached(cache, [{ name: 'a', version: '2.0.0' }], () => {});
        assert.equal(count, 1, 'a legitimate upgrade must not wedge the gate on a stale entry');
        assert.ok(cache.a.versions['2.0.0'], 'refetch result is cached');
    }
    finally {
        stub.restore();
    }
});

test('ensureCached: maxAgeMs=0 never refetches a valid entry (publish times are immutable)', async () => {
    let count = 0;
    const stub = stubFetch(async () => {
        count++;
        return okResponse(packument({ '1.0.0': { published: PUBLISHED_2020 } }));
    });
    try {
        const cache = { a: { fetchedAt: 0, versions: { '1.0.0': { published: PUBLISHED_2020 } } } };
        await ensureCached(cache, [{ name: 'a', version: '1.0.0' }], () => {});
        assert.equal(count, 0);
    }
    finally {
        stub.restore();
    }
});

test('ensureCached: refetches stale or timestamp-less entries when maxAgeMs is set', async () => {
    let count = 0;
    const stub = stubFetch(async () => {
        count++;
        return okResponse(packument({ '1.0.0': { published: PUBLISHED_2020, deprecated: 'gone' } }));
    });
    try {
        // Deprecation notices can be added retroactively, so the report refetches.
        const cache = {
            stale: { fetchedAt: Date.now() - 8 * DAY_MS, versions: { '1.0.0': { published: PUBLISHED_2020 } } },
            noTimestamp: { versions: { '1.0.0': { published: PUBLISHED_2020 } } },
        };
        await ensureCached(
            cache,
            [{ name: 'stale', version: '1.0.0' }, { name: 'noTimestamp', version: '1.0.0' }],
            () => {},
            7 * DAY_MS,
        );
        assert.equal(count, 2);
        assert.equal(cache.stale.versions['1.0.0'].deprecated, 'gone');
        assert.equal(typeof cache.noTimestamp.fetchedAt, 'number');
    }
    finally {
        stub.restore();
    }
});

test('ensureCached: malformed cached entries are treated as missing and refetched', async () => {
    let count = 0;
    const stub = stubFetch(async () => {
        count++;
        return okResponse(packument({ '1.0.0': { published: PUBLISHED_2020 } }));
    });
    try {
        const cache = {
            a: {},                                                          // no versions map
            b: { fetchedAt: Date.now(), versions: {} },                     // empty versions
            c: { fetchedAt: Date.now(), versions: { '1.0.0': { published: 42 } } }, // non-string date
            d: null,                                                        // failed-fetch marker
        };
        const locked = ['a', 'b', 'c', 'd'].map((name) => ({ name, version: '1.0.0' }));
        await ensureCached(cache, locked, () => {});
        assert.equal(count, 4, 'every malformed entry is refetched');
    }
    finally {
        stub.restore();
    }
});

test('ensureCached: a failed fetch reports via onError and caches null (fail closed downstream)', async () => {
    const stub = stubFetch(async () => {
        throw new Error('network down');
    });
    try {
        const cache = {};
        const errors = [];
        await ensureCached(cache, [{ name: 'a', version: '1.0.0' }], (name, message) => errors.push(`${name}: ${message}`));
        assert.deepEqual(errors, ['a: network down']);
        assert.equal(cache.a, null, 'null marker makes callers treat the package as unverifiable');
    }
    finally {
        stub.restore();
    }
});

// ---------------------------------------------------------------- classifyPublishAges

test('classifyPublishAges: old versions pass; too-new and unverifiable ones fail', () => {
    const now = Date.parse('2026-12-14T00:00:00Z');
    const cache = {
        old: { versions: { '1.0.0': { published: PUBLISHED_2020 } } },
        recent: { versions: { '1.0.0': { published: new Date(now - 3 * DAY_MS).toISOString() } } },
        garbage: { versions: { '1.0.0': { published: 'not-a-date' } } },
        failed: null,
    };
    const locked = [
        { name: 'old', version: '1.0.0' },
        { name: 'recent', version: '1.0.0' },
        { name: 'garbage', version: '1.0.0' },
        { name: 'failed', version: '1.0.0' },
        { name: 'absent', version: '1.0.0' },
    ];
    const { tooNew, unknown } = classifyPublishAges(cache, locked, 7 * DAY_MS, now);
    assert.deepEqual(tooNew.map((e) => `${e.name}@${e.version}`), ['recent@1.0.0']);
    // A garbage date is not verifiable evidence of age: it fails closed like a missing entry.
    assert.deepEqual(unknown.map((e) => `${e.name}@${e.version}`).sort(), [
        'absent@1.0.0',
        'failed@1.0.0',
        'garbage@1.0.0',
    ]);
    assert.match(unknown.find((e) => e.name === 'garbage').reason, /unparseable publish date/);
    assert.equal(unknown.find((e) => e.name === 'absent').reason, undefined);
});

test('classifyPublishAges: a version exactly at the minimum age passes', () => {
    const now = Date.parse('2026-12-14T00:00:00Z');
    const cache = {
        edge: { versions: { '1.0.0': { published: new Date(now - 7 * DAY_MS).toISOString() } } },
    };
    const { tooNew, unknown } = classifyPublishAges(cache, [{ name: 'edge', version: '1.0.0' }], 7 * DAY_MS, now);
    assert.deepEqual(tooNew, []);
    assert.deepEqual(unknown, []);
});

// ---------------------------------------------------------------- findDeprecated

test('findDeprecated: reports notices, dedupes name@version, skips empty/missing', () => {
    const cache = {
        dep: { versions: { '1.0.0': { published: PUBLISHED_2020, deprecated: 'no longer maintained' } } },
        empty: { versions: { '1.0.0': { published: PUBLISHED_2020, deprecated: '' } } },
        clean: { versions: { '1.0.0': { published: PUBLISHED_2020 } } },
        failed: null,
    };
    const locked = [
        { name: 'dep', version: '1.0.0' },
        { name: 'dep', version: '1.0.0' }, // nested duplicate: reported once
        { name: 'empty', version: '1.0.0' },
        { name: 'clean', version: '1.0.0' },
        { name: 'failed', version: '1.0.0' },
        { name: 'absent', version: '1.0.0' },
    ];
    const deprecated = findDeprecated(cache, locked);
    assert.deepEqual(deprecated, [
        { name: 'dep', version: '1.0.0', notice: 'no longer maintained' },
    ]);
});

// ---------------------------------------------------------------- directDependencyNames

test('directDependencyNames: covers all dependency types including peerDependencies', () => {
    const names = directDependencyNames({
        dependencies: { a: '^1.0.0' },
        devDependencies: { b: '^1.0.0' },
        optionalDependencies: { c: '^1.0.0' },
        peerDependencies: { d: '^1.0.0' },
    });
    assert.deepEqual([...names].sort(), ['a', 'b', 'c', 'd']);
});

test('directDependencyNames: tolerates a manifest with no dependency fields', () => {
    assert.deepEqual([...directDependencyNames({})], []);
    assert.deepEqual([...directDependencyNames(null)], []);
});

test('deprecationReportState: found wins over incomplete; incomplete only when nothing found and a fetch failed', () => {
    assert.equal(deprecationReportState(3, false), 'found');
    assert.equal(deprecationReportState(3, true), 'found', 'a report that found deprecations is never called merely incomplete');
    assert.equal(deprecationReportState(0, true), 'incomplete', 'clean output with a failed fetch must not read as a complete report');
    assert.equal(deprecationReportState(0, false), 'clean');
});