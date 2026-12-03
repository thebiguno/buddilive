// Runs the backend and frontend test suites. Both halves always run so a
// failure in one does not mask the other; exits non-zero if either fails.
import { spawn } from 'node:child_process';

const suites = ['test:backend', 'test:frontend'];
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
