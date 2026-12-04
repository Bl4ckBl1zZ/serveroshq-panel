import { describe, it } from 'vitest';
import { json } from '@/server/http';
import { UpdateWorkspaceRequest } from '@/server/http/requests/UpdateWorkspaceRequest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, testRoute } from '@tests/harness';

describe('form requests', () => {
    it('authorizes, then validates, like FormRequest', async () => {
        testRoute('patch', 'test/{workspace}/rename', async (req) => json(await UpdateWorkspaceRequest.resolve(req)), {
            middleware: ['web', 'auth'],
            bindings: { workspace: 'App\\Models\\Workspace' },
        });
        const owner = await UserFactory.new().create();
        const workspace = await WorkspaceFactory.new().create({ owner_id: owner.id });
        const stranger = await UserFactory.new().create();

        (await actingAs(stranger).patchJson(`/test/${workspace.id}/rename`, { name: 'x' })).assertForbidden();
        (await actingAs(owner).patchJson(`/test/${workspace.id}/rename`, { name: '' })).assertUnprocessable().assertJsonValidationErrors({ name: 'The name field is required.' });
        (await actingAs(owner).patchJson(`/test/${workspace.id}/rename`, { name: 'Acme', extra: 1 })).assertOk().assertExactJson({ name: 'Acme' });
    });
});
