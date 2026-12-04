/** tests/TestCase.php's RequestHandled check: an #[Audited] write that records nothing fails the test. */
import { describe, expect, it } from 'vitest';
import { json } from '@/server/http';
import type { Handler } from '@/server/http/types';
import { routeByName } from '@/server/http/router';
import { Audited, NotAudited, inScope, markRecorded } from '@/server/support/Audit/AuditCoverage';
import { postJson, testRoute } from '@tests/harness';

const ACTION = 'App\\Http\\Controllers\\AuditProbeController@store';

function probe(handler: Handler, audit: Record<string, unknown>): void {
    testRoute('post', 'test/audit-probe', handler, { name: 'workspace.audit-probe', action: ACTION, module: { audit } });
}

describe('audit coverage', () => {
    it('fails a request to an #[Audited] action that writes and records nothing', async () => {
        probe(() => json({ ok: true }), { class: Audited });
        await expect(postJson('/test/audit-probe')).rejects.toThrow(/is #\[Audited\] but recorded nothing/);
    });

    it('passes when the action records', async () => {
        probe((req) => {
            markRecorded(req);
            return json({ ok: true });
        }, { store: Audited });
        (await postJson('/test/audit-probe')).assertOk();
    });

    it('passes when the action is #[NotAudited]', async () => {
        probe(() => json({ ok: true }), { store: NotAudited('Only clears a cache.'), class: Audited });
        (await postJson('/test/audit-probe')).assertOk();
    });

    it('leaves out-of-scope routes alone, as in PHP', () => {
        expect(inScope(routeByName('locale.update')!)).toBe(false);
        expect(inScope(routeByName('workspace.settings.update')!)).toBe(true);
    });
});
