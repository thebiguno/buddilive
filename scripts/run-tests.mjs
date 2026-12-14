// Runs the gate-script unit tests (fast, offline), the supply-chain gates
// (dependency audit, install-script policy, release-age quarantine, plus a
// non-fatal deprecation report), and then the backend and frontend test
// suites. The unit tests run first so the gate tooling itself is verified
// before the gates rely on it; the gates run before the slow test suites so
// a dependency problem is reported early; every suite always runs so a
// failure in one does not mask the others; exits non-zero if any fails.
import { spawn } from 'node:child_process';

const suites = ['test:scripts', 'audit', 'check:install-scripts', 'check:release-age', 'check:deprecations', 'test:backend', 'test:frontend'];
const results = [];
for (const suite of suites) {
    console.log(`\n=== ${suite} ===`);
    const ok = await new Promise((resolve) => {
        const child = spawn('npm', ['run', suite], {
            stdio: 'inherit',
            shell: process.platform === 'win32',
        });
        child.on('error', () => resolve(false));
        child.on('close', (code) => resolve(code === 0));
    });
    results.push({ suite, ok });
}

const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
    console.error(`\nFailing suites: ${failed.map((r) => r.suite).join(', ')}`);
    process.exit(1);
}
console.log('\nAll suites passed.');
