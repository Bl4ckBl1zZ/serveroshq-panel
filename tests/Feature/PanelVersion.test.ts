/** tests/Feature/PanelVersionTest.php */
import { test } from 'vitest';
import { version } from '@/server/http/middleware/app/HandleInertiaRequests';
import { Request } from '@/server/http/Request';
import type { User } from '@/server/models/User';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

test('an open dashboard can ask which build is live', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const url = `${workspace.url()}/panel-version`;

    (await actingAs((await workspace.related<User>('owner'))!).getJson(url))
        .assertOk()
        .assertHeader('Cache-Control', 'no-store, private')
        .assertExactJson({ version: version(new Request(url)) });

    (await actingAs(await UserFactory.new().create()).getJson(url)).assertForbidden();
});
