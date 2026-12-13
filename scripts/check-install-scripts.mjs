// Fails when any dependency has install scripts that are not yet covered by
// an allowScripts entry (approved or denied) in the project's package.json.
// npm 11.21+ blocks unapproved install scripts by default; this turns the
// pending list into a hard gate so a new dependency can never silently ship
// unreviewed lifecycle scripts (a common supply-chain vector).
//
// The gate fails closed: a missing project directory, a missing install, an
// npm error, or output whose shape does not match what we validated all
// count as failures — a gate that cannot verify anything must not pass.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const projects = ['WebContent/react-ui', 'scripts/screenshot'];

function check(project) {
    const dir = path.join(root, project);
    if (!fs.existsSync(path.join(dir, 'package.json'))) {
        return Promise.resolve({ project, ok: false, message: `no package.json in ${project}` });
    }
    if (!fs.existsSync(path.join(dir, 'node_modules'))) {
        return Promise.resolve({ project, ok: false, message: `${project} has no node_modules — run npm install there first` });
    }
    return new Promise((resolve) => {
        const child = spawn('npm', ['install-scripts', 'ls', '--json'], {
            cwd: dir,
            stdio: ['ignore', 'pipe', 'pipe'],
            shell: process.platform === 'win32',
        });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('error', (e) => resolve({ project, ok: false, message: `failed to run npm install-scripts: ${e.message}` }));
        child.on('close', (code) => {
            if (code !== 0) {
                resolve({ project, ok: false, message: err.trim() || `npm install-scripts exited with ${code}` });
                return;
            }
            let data;
            try {
                data = JSON.parse(out);
            }
            catch {
                resolve({ project, ok: false, message: `could not parse npm install-scripts output: ${out.trim().slice(0, 300)}` });
                return;
            }
            // Fail closed on schema drift: only the exact shape we validated
            // counts as "reviewed"; anything else is a failure, not a pass.
            if (!data || typeof data !== 'object' || !Array.isArray(data.allowScripts)) {
                resolve({ project, ok: false, message: `unexpected npm install-scripts output shape: ${out.trim().slice(0, 300)}` });
                return;
            }
            const pending = [];
            for (const entry of data.allowScripts) {
                if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || !Array.isArray(entry.changes)) {
                    resolve({ project, ok: false, message: `unexpected allowScripts entry shape: ${JSON.stringify(entry).slice(0, 300)}` });
                    return;
                }
                for (const change of entry.changes) {
                    if (!change || typeof change !== 'object' || typeof change.key !== 'string' || typeof change.change !== 'string') {
                        resolve({ project, ok: false, message: `unexpected changes entry shape: ${JSON.stringify(change).slice(0, 300)}` });
                        return;
                    }
                    if (change.change === 'pending') {
                        pending.push(change.key);
                    }
                }
            }
            resolve({ project, ok: pending.length === 0, pending });
        });
    });
}

let failed = false;
for (const project of projects) {
    const result = await check(project);
    if (result.ok) {
        console.log(`${project}: all install scripts reviewed`);
    }
    else {
        failed = true;
        if (result.pending) {
            console.error(`${project}: ${result.pending.length} package(s) have install scripts not covered by allowScripts:`);
            for (const key of result.pending) {
                console.error(`  - ${key}`);
            }
            console.error(`Review them (cd ${project} && npm install-scripts ls), then run`);
            console.error(`'npm install-scripts approve <pkg>' (pinned) or 'npm install-scripts deny <pkg>' in that project.`);
        }
        else {
            console.error(`${project}: ${result.message}`);
        }
    }
}

if (failed) {
    process.exit(1);
}
console.log('All install-script policies reviewed.');