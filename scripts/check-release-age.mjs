// Supply-chain quarantine gate: fails when any package version locked in a
// package-lock.json was published less than MIN_AGE_DAYS ago. npm has no
// native "minimum release age" setting for committed lockfiles (the
// min-release-age .npmrc setting only gates resolution, and npm ci installs
// the lockfile as-is), so the quarantine is enforced here instead: a freshly
// published version — the window in which a compromised or
// hijacked-maintainer release is most likely to be detected — can never sit
// in a lockfile silently.
//
// Publish times come from the npm registry via scripts/npm-registry.mjs and
// are cached in build/npm-registry-cache.json (gitignored) so repeated runs
// only hit the registry for packages not seen before.
//
// The gate fails closed, like the other supply-chain gates: a missing
// lockfile, an unreachable registry, a version missing from the registry's
// time map, or an unparsable lockfile all count as failures — a gate that
// cannot verify anything must not pass.
import { readFile } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCache, saveCache, ensureCached, lockedPackages } from './npm-registry.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const projects = ['WebContent/react-ui', 'scripts/screenshot'];
// The quarantine window can be raised via RELEASE_AGE_MIN_DAYS (used to
// exercise the failure path) but never lowered below 7 days.
const MIN_AGE_DAYS = Math.max(7, Number.parseInt(process.env.RELEASE_AGE_MIN_DAYS, 10) || 7);
const MIN_AGE_MS = MIN_AGE_DAYS * 24 * 60 * 60 * 1000;

const cache = await loadCache();
const now = Date.now();
let failed = false;

for (const project of projects) {
    const lockfilePath = path.join(root, project, 'package-lock.json');
    console.log(`\n=== release age (>= ${MIN_AGE_DAYS} days): ${project} ===`);
    if (!fs.existsSync(lockfilePath)) {
        failed = true;
        console.error(`${project}: FAILED (no package-lock.json — run npm install there first)`);
        continue;
    }

    let projectFailed = false;
    let lockfile;
    try {
        lockfile = JSON.parse(await readFile(lockfilePath, 'utf8'));
    }
    catch (e) {
        failed = true;
        projectFailed = true;
        console.error(`${project}: FAILED (could not parse package-lock.json: ${e.message})`);
        continue;
    }

    let locked;
    try {
        locked = lockedPackages(lockfile);
    }
    catch (e) {
        failed = true;
        projectFailed = true;
        console.error(`${project}: FAILED (${e.message})`);
        continue;
    }

    // Fill the cache for every locked version we have not seen yet.
    await ensureCached(cache, locked, (name, message) => {
        console.error(`${project}: FAILED to fetch registry metadata for ${name}: ${message}`);
        failed = true;
        projectFailed = true;
    });

    const tooNew = [];
    const unknown = [];
    for (const { name, version } of locked) {
        const entry = cache[name];
        const published = entry && typeof entry === 'object' && entry.versions ? entry.versions[version]?.published : undefined;
        if (published === undefined) {
            unknown.push(`${name}@${version}`);
            continue;
        }
        const age = now - Date.parse(published);
        if (Number.isNaN(age)) {
            // A garbage publish date is not verifiable evidence of age —
            // fail closed like a missing entry rather than passing silently.
            unknown.push(`${name}@${version} (unparseable publish date: ${published})`);
            continue;
        }
        if (age < MIN_AGE_MS) {
            const ageDays = (age / (24 * 60 * 60 * 1000)).toFixed(1);
            tooNew.push(`${name}@${version} (published ${published}, ${ageDays} days ago)`);
        }
    }

    if (unknown.length > 0) {
        failed = true;
        projectFailed = true;
        console.error(`${project}: FAILED — no registry publish time for: ${unknown.join(', ')}`);
    }
    if (tooNew.length > 0) {
        failed = true;
        projectFailed = true;
        console.error(`${project}: FAILED — ${tooNew.length} locked package(s) published within the last ${MIN_AGE_DAYS} days (quarantined):`);
        for (const entry of tooNew) {
            console.error(`  - ${entry}`);
        }
        console.error('Wait out the quarantine window, or pin the previous version.');
    }
    if (!projectFailed) {
        console.log(`${project}: all ${locked.length} locked package(s) are at least ${MIN_AGE_DAYS} days old`);
    }
}

await saveCache(cache);

if (failed) {
    console.error('\nRelease-age quarantine failed: see the output above.');
    process.exit(1);
}
console.log('\nRelease-age quarantine passed for all packages.');