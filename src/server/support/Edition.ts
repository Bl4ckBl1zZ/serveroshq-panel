/** App\Support\Edition (the parts with no model dependencies; the rest is ported with its domain). */
import { config } from '@/server/laravel/config';

export const Edition = {
    selfHosted(): boolean {
        return config('serveros.edition') === 'self-hosted';
    },
    current(): 'cloud' | 'self-hosted' {
        return config('serveros.edition') === 'self-hosted' ? 'self-hosted' : 'cloud';
    },
    /**
     * Edition::installAdmin: on self-hosted, the workspace's owner who installed the
     * panel (its first account) or was made an admin with admin:grant. Models and the
     * gate are imported lazily: they import this module.
     */
    async installAdmin(user: { getKey(): unknown; getAttribute(key: string): unknown } | null, workspace: { getAttribute(key: string): unknown }): Promise<boolean> {
        if (!Edition.selfHosted() || user === null || workspace.getAttribute('owner_id') !== user.getKey()) return false;
        const { can } = await import('@/server/auth/gate');
        if (!(await can(user as never, 'manageSettings', workspace))) return false;
        if (user.getAttribute('is_admin')) return true;
        const { db } = await import('@/server/db');
        const row = await db().selectFrom('users').select((eb) => eb.fn.min('id').as('id')).executeTakeFirst();
        return row !== undefined && row.id !== null && Number(row.id) === Number(user.getKey());
    },
    /**
     * Edition::withoutBilling(): self-hosted with no upgrade link from a package.
     * Async because Extensions is imported lazily (models import this module).
     */
    async withoutBilling(): Promise<boolean> {
        if (!Edition.selfHosted()) return false;
        const { extensions } = await import('@/server/support/Extensions/Extensions');
        return extensions().upgradeLink() === null;
    },
};
