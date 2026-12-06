/** resources/js/components/workspace/SsoLinkedPeople.vue */
import AppButton from '@/ui/components/workspace/AppButton';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import type { SsoConnection, SsoIdentity } from './sso';

function unlink(identity: SsoIdentity): void {
    if (!window.confirm(trans('Unlink :name? Their next SSO sign-in links their account again, by email. They stay in the workspace.', { name: identity.name }))) return;
    router.delete(workspacePath(`/settings/sso/identities/${identity.id}`), {
        preserveScroll: true,
    });
}

export default function SsoLinkedPeople({ connection }: { connection: SsoConnection }) {
    return (
        <div className="flex flex-col gap-2">
            <span className="text-[12.5px]/4 text-(--ds-text-muted)">
                {connection.members === 1 ? trans('1 person linked') : trans(':count people linked', { count: String(connection.members) })}
            </span>
            {connection.identities.length ? (
                <ul className="flex max-h-56 flex-col divide-y divide-(--ds-divider) overflow-y-auto rounded-lg border border-(--ds-border)">
                    {connection.identities.map((identity) => (
                        <li key={identity.id} className="flex items-center gap-3 px-3.5 py-2">
                            <div className="flex min-w-0 grow flex-col">
                                <span className="truncate text-[13px]/5">{identity.name}</span>
                                <span className="truncate font-ui-mono text-[11.5px]/4 text-(--ds-text-faint)" suppressHydrationWarning>
                                    {identity.email} · {timeAgo(identity.lastLoginAt)}
                                </span>
                            </div>
                            {identity.canUnlink ? (
                                <AppButton size="xs" variant="quiet" onClick={() => unlink(identity)}>
                                    {trans('Unlink')}
                                </AppButton>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
