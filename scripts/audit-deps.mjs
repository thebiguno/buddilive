// Runs `npm audit` (moderate severity and above, prod + dev dependencies)
// for every JS package in the repo and fails if any of them reports an
// advisory. Both packages are always audited and reported, so one failure
// does not hide the other's result.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const projects = ['WebContent/react-ui', 'scripts/screenshot'];

function audit(project) {
    const dir = path.join(root, project);
    if (!fs.existsSync(path.join(dir, 'package.json'))) {
        return Promise.resolve({ project, ok: false, message: `no package.json in ${project}` });
    }
    return new Promise((resolve) => {
        const child = spawn('npm', ['audit', '--audit-level=moderate'], {
            cwd: dir,
            stdio: 'inherit',
            shell: process.platform === 'win32',
        });
        child.on('error', (e) => resolve({ project, ok: false, message: `failed to run npm audit: ${e.message}` }));
        child.on('close', (code) => resolve({ project, ok: code === 0 }));
    });
}

let failed = false;
for (const project of projects) {
    console.log(`\n=== npm audit: ${project} ===`);
    const result = await audit(project);
    if (!result.ok) {
        failed = true;
        console.error(`${project}: FAILED${result.message ? ` (${result.message})` : ''}`);
    }
}

if (failed) {
    console.error('\nDependency audit failed: see the advisory output above. Fix or exclude before merging.');
    process.exit(1);
}
console.log('\nDependency audit passed for all packages.');