import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { checkPostgres, repoRoot, resolveClasspath, resolveJava, testSessionKeyFile } from './helpers.mjs';

test('starting Buddi over HTTP leaves the servlet thread free of Liquibase scope state', () => {
    checkPostgres();
    const probe = spawnSync(resolveJava(), [
        '--add-opens=java.base/java.lang=ALL-UNNAMED',
        '--source', '21',
        '-cp', resolveClasspath(),
        'test/backend/fixtures/MigrationThreadProbe.java',
    ], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, BUDDI_SESSION_KEY_FILE: testSessionKeyFile() },
        timeout: 60_000,
    });
    assert.ifError(probe.error);
    assert.equal(probe.status, 0, probe.stdout + probe.stderr);
});
