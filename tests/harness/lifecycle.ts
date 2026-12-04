/**
 * What tests/TestCase.php + RefreshDatabase do before/after every test:
 * fresh config, container (fakes) and clock, a fresh migrated database, a
 * fresh test session/client, the TestCase fakes, a temp install path, and the
 * audit-coverage check after every request.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from '@/server/laravel/container';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { travelBack } from '@/server/laravel/clock';
import { resetRootScope } from '@/server/context';
import { onRequestHandled } from '@/server/http/kernel';
import { removeExtraRoutes, flushRouteCache } from '@/server/http/router';
import { forgetRuntimeClosures } from '@/server/http/handlers';
import { missedRecording, missedToolRecordings } from '@/server/support/Audit/AuditCoverage';
import { refreshDatabase } from './database';
import { resetTestClient } from './client';
import { installTestCaseFakes } from './fakes';
import { resetHttpFakes } from '@/server/httpClient';
import { resetBackgroundFakes } from '@/server/queue/testing';
import { Auth } from '@/server/auth';

const resetters: (() => unknown)[] = [];
/** Subsystems register extra per-test resets here (e.g. a module-level cache). */
export function registerHarnessReset(fn: () => unknown): void {
    resetters.push(fn);
}

const hasDbTesting = fs.existsSync(path.resolve(import.meta.dirname, '../../src/server/db/testing.ts'));
let installDir: string | null = null;
let auditUnhook: (() => void) | null = null;
/** Errors raised by the audit check, rethrown by the test that made the request. */
export const auditFailures: string[] = [];

export async function setUpTest(): Promise<void> {
    resetConfig();
    app.forgetInstances();
    resetHttpFakes();
    resetBackgroundFakes();
    travelBack();
    resetRootScope();
    removeExtraRoutes();
    forgetRuntimeClosures();
    flushRouteCache();
    resetTestClient();
    // A new app per test in Laravel: nobody is acting as anyone yet.
    Auth.forgetTestUser();
    if (hasDbTesting) await refreshDatabase();
    installTestCaseFakes();
    installDir = fs.mkdtempSync(path.join(os.tmpdir(), `serveros-install-${process.pid}-`));
    setConfig({ 'serveros.install.path': installDir });
    auditFailures.length = 0;
    auditUnhook ??= onRequestHandled(async (req, res) => {
        const problem = await missedRecording(req, res);
        if (problem) throw new Error(problem);
        const missed = missedToolRecordings(req);
        if (missed.length) throw new Error(missed.join(' '));
    });
    for (const fn of resetters) await fn();
}

export async function tearDownTest(): Promise<void> {
    if (installDir) fs.rmSync(installDir, { recursive: true, force: true });
    installDir = null;
    travelBack();
}
