// Reports dependencies locked in either package-lock.json that the npm
// registry marks as deprecated, with the maintainer's reason. Deprecation is
// not a security failure and does not fail the build — but a deprecated
// package usually means no more maintenance or security fixes, so the
// warnings are surfaced on every test run. Direct dependencies (listed in the
// project's package.json) are marked so upgrades can be prioritised.
//
// This is a reporting step, not a gate: everything that goes wrong here
// (missing lockfile, unreachable registry) prints a WARNING and the script
// still exits 0. The gates that must fail closed (release age, audit,
// install scripts) cover the security-critical checks.
import { readFile } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCache, saveCache, ensureCached, lockedPackages } from './npm-registry.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const projects = ['WebContent/react-ui', 'scripts/screenshot'];
// Deprecation notices can be added to a published version after the fact
// (npm deprecate works retroactively), unlike publish times — so cached
// entries older than this are refetched rather than trusted forever.
const NOTICE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const cache = await loadCache();
let sawDeprecation = false;
let anyFetchFailed = false;

for (const project of projects) {
    const dir = path.join(root, project);
    const lockfilePath = path.join(dir, 'package-lock.json');
    console.log(`\n=== deprecated dependencies: ${project} ===`);
    if (!fs.existsSync(lockfilePath)) {
        console.error(`${project}: WARNING — no package-lock.json, cannot check deprecations (run npm install there)`);
        continue;
    }

    let lockfile;
    let manifest;
    try {
        lockfile = JSON.parse(await readFile(lockfilePath, 'utf8'));
        manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    }
    catch (e) {
        console.error(`${project}: WARNING — could not read manifests: ${e.message}`);
        continue;
    }

    let locked;
    try {
        locked = lockedPackages(lockfile);
    }
    catch (e) {
        console.error(`${project}: WARNING — ${e.message}`);
        continue;
    }

    const direct = new Set([
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.devDependencies ?? {}),
        ...Object.keys(manifest.optionalDependencies ?? {}),
    ]);

    await ensureCached(cache, locked, (name, message) => {
        console.error(`${project}: WARNING — could not fetch registry metadata for ${name}: ${message}`);
        anyFetchFailed = true;
    }, NOTICE_MAX_AGE_MS);

    const deprecated = [];
    const seen = new Set();
    for (const { name, version } of locked) {
        const key = `${name}@${version}`;
        if (seen.has(key)) {
            continue; // the same name@version can appear in nested lockfile entries
        }
        seen.add(key);
        const entry = cache[name];
        const notice = entry && typeof entry === 'object' && entry.versions ? entry.versions[version]?.deprecated : undefined;
        if (typeof notice === 'string' && notice.length > 0) {
            deprecated.push({ name, version, notice, isDirect: direct.has(name) });
        }
    }

    if (deprecated.length === 0 && anyFetchFailed) {
        console.log(`${project}: cannot report deprecations — registry data incomplete (see warnings above)`);
    }
    else if (deprecated.length === 0) {
        console.log(`${project}: no deprecated dependencies`);
    }
    else {
        sawDeprecation = true;
        console.log(`${project}: ${deprecated.length} deprecated package(s):`);
        for (const d of deprecated) {
            console.log(`  - ${d.name}@${d.version}${d.isDirect ? ' (direct)' : ''}: ${d.notice}`);
        }
        console.log('Deprecation does not fail the build. Check for compatible upgrades with');
        console.log(`'cd ${project} && npm outdated' and 'npm explain <package>'`);
    }
}

await saveCache(cache);

if (sawDeprecation) {
    console.log('\nDeprecated dependencies found — warnings above are non-fatal.');
}
else if (anyFetchFailed) {
    console.log('\nDeprecation report incomplete — some registry data could not be fetched (warnings above).');
}
else {
    console.log('\nNo deprecated dependencies found.');
}