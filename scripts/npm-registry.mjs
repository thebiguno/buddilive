// Shared helpers for the supply-chain scripts that consult the npm registry:
// lockfile parsing, publish-time / deprecation metadata fetching, and an
// on-disk cache so repeated runs only hit the registry for unseen packages.
//
// Cache schema: { <name>: { fetchedAt, versions: { <version>: { published, deprecated? } } } }
// in build/npm-registry-cache.json (gitignored). Publish times for a
// published version never change, so they are safe to cache indefinitely;
// deprecation notices CAN be added after the fact (`npm deprecate` works on
// published versions), so callers that report deprecations pass a maxAgeMs
// and stale name entries are refetched. Missing or invalid entries are
// always refetched; entries that lack one of the versions a lockfile needs
// are refetched too, so a legitimate `npm update` never wedges the gates.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const CACHE_FILE = path.join(root, 'build', 'npm-registry-cache.json');
const REGISTRY = 'https://registry.npmjs.org/';
const FETCH_CONCURRENCY = 8;
const FETCH_TIMEOUT_MS = 30_000;

export async function loadCache() {
    try {
        const data = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            return data;
        }
    }
    catch {
        // fall through to an empty cache
    }
    return {};
}

// Writes atomically (temp file + rename) so a crash mid-write cannot leave a
// truncated cache that a concurrent run would read.
export async function saveCache(cache) {
    await mkdir(path.dirname(CACHE_FILE), { recursive: true });
    const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(cache, null, 2)}\n`);
    await rename(tmp, CACHE_FILE);
}

function isVersionMeta(meta) {
    return !!meta && typeof meta === 'object' && !Array.isArray(meta)
        && typeof meta.published === 'string';
}

// A cached name entry is valid only when it is a non-empty object of valid
// version entries with a fetch timestamp; empty or malformed entries (e.g.
// from a torn write or an older cache schema) are treated as missing.
function isNameMeta(meta) {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        return false;
    }
    const versions = meta.versions;
    if (!versions || typeof versions !== 'object' || Array.isArray(versions)) {
        return false;
    }
    return Object.keys(versions).length > 0 && Object.values(versions).every(isVersionMeta);
}

// Fetches the abbreviated packument (carries `time` and per-version
// `deprecated`, but not the per-version tarball metadata) and returns
// { version: { published, deprecated? } }.
export async function fetchVersionMeta(name) {
    const url = REGISTRY + name.replace('/', '%2F');
    const res = await fetch(url, {
        headers: { Accept: 'application/vnd.npm.install-v2+json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
        throw new Error(`registry returned HTTP ${res.status} for ${name}`);
    }
    const packument = await res.json();
    if (!packument || typeof packument.time !== 'object' || typeof packument.versions !== 'object') {
        throw new Error(`registry response for ${name} is missing time or versions`);
    }
    const meta = {};
    for (const [version, info] of Object.entries(packument.versions)) {
        const published = packument.time[version];
        if (typeof published !== 'string') {
            continue;
        }
        const entry = { published };
        if (info && typeof info.deprecated === 'string' && info.deprecated.length > 0) {
            entry.deprecated = info.deprecated;
        }
        meta[version] = entry;
    }
    return meta;
}

// Fills the cache for every locked {name, version} pair that the cache does
// not already cover, at most FETCH_CONCURRENCY fetches at a time. A name is
// refetched when its entry is missing/invalid, when the entry lacks any
// version the lockfile needs (e.g. after an upgrade), or — when maxAgeMs is
// set — when the entry was fetched longer ago than that (deprecation
// notices can be added to a published version after the fact; publish times
// cannot, so callers that only check ages pass 0). Calls onError(name,
// message) for each failed fetch and records a null entry so callers fail
// closed for that package.
export async function ensureCached(cache, locked, onError, maxAgeMs = 0) {
    const needed = new Map();
    for (const { name, version } of locked) {
        if (!needed.has(name)) {
            needed.set(name, new Set());
        }
        needed.get(name).add(version);
    }

    const now = Date.now();
    const missing = [];
    for (const [name, versions] of needed) {
        const entry = cache[name];
        if (!isNameMeta(entry)) {
            missing.push(name);
            continue;
        }
        const stale = maxAgeMs > 0
            && (typeof entry.fetchedAt !== 'number' || now - entry.fetchedAt > maxAgeMs);
        if (stale) {
            missing.push(name);
            continue;
        }
        for (const version of versions) {
            if (!(version in entry.versions)) {
                missing.push(name);
                break;
            }
        }
    }

    let cursor = 0;
    const workers = Array.from({ length: Math.min(FETCH_CONCURRENCY, missing.length) }, async () => {
        while (cursor < missing.length) {
            const name = missing[cursor++];
            try {
                cache[name] = { fetchedAt: Date.now(), versions: await fetchVersionMeta(name) };
            }
            catch (e) {
                cache[name] = null;
                onError(name, e.message);
            }
        }
    });
    await Promise.all(workers);
}

// Reads the locked {name, version} pairs from a lockfile v3 `packages` map.
// Throws on anything else (missing packages map = lockfile v1/v2 or a
// mis-rooted file) — a gate must never vacuously pass on an unparsed tree.
export function lockedPackages(lockfile) {
    const packages = lockfile && typeof lockfile === 'object' ? lockfile.packages : undefined;
    if (!packages || typeof packages !== 'object' || Array.isArray(packages)) {
        throw new Error('lockfile has no packages map (unsupported lockfile version?)');
    }
    const locked = [];
    for (const [key, entry] of Object.entries(packages)) {
        if (key === '') {
            continue; // the project root itself
        }
        // Nested installs look like "node_modules/a/node_modules/b"; the
        // package name is everything after the last node_modules/ segment.
        const marker = 'node_modules/';
        const idx = key.lastIndexOf(marker);
        if (idx === -1) {
            throw new Error(`unexpected lockfile package key: ${key}`);
        }
        const name = key.slice(idx + marker.length);
        if (!entry || typeof entry !== 'object' || typeof entry.version !== 'string') {
            throw new Error(`lockfile entry ${key} has no version`);
        }
        locked.push({ name, version: entry.version });
    }
    return locked;
}