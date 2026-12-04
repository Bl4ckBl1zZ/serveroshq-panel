/** resources/js/components/service/ServiceVariables.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import type { AppVariable, LinkedDatabase } from '@/ui/components/service/serviceTypes';
import { trans } from '@/ui/lib/i18n';

type Props = {
    variables: AppVariable[] | null;
    linked: LinkedDatabase;
    canManage: boolean;
    online: boolean;
    container?: boolean;
    onEdit?: () => void;
    onConfig?: () => void;
};

export default function ServiceVariables({ variables, linked, canManage, online, container, onEdit, onConfig }: Props) {
    return (
        <DashTray
            icon="key-fill"
            title={trans('Environment variables')}
            className="shrink-0"
            actions={
                variables && canManage ? (
                    <DashButton size="sm" label={trans('Edit')} disabled={!online} onClick={() => onEdit?.()} />
                ) : container ? (
                    <DashButton size="sm" label={trans('Show config')} onClick={() => onConfig?.()} />
                ) : undefined
            }
        >
            <div className="px-[18px] pt-3 pb-3.5">
                {variables?.length ? (
                    <dl className="flex flex-col text-[12px]/4">
                        {variables.map((variable) => (
                            <div key={variable.name} className="flex min-w-0 items-center gap-3 border-b-[0.5px] border-edge-tabs py-2 last:border-b-0">
                                <dt className="w-[220px] shrink-0 truncate font-ui-mono text-fg-primary max-sm:w-32" title={variable.name}>
                                    {variable.name}
                                </dt>
                                {variable.from ? (
                                    <dd className="min-w-0 flex-1 truncate tracking-[-0.005em] text-fg-secondary">
                                        {trans('from') + ' '}
                                        {linked?.url && linked.name === variable.from ? (
                                            <a href={linked.url} className="underline decoration-from-font underline-offset-2 hover:text-fg-primary">
                                                {trans(':name on :machine', {
                                                    name: variable.from,
                                                    machine: linked.machine,
                                                })}
                                            </a>
                                        ) : (
                                            <span>{variable.from}</span>
                                        )}
                                    </dd>
                                ) : (
                                    <dd className="min-w-0 flex-1 truncate font-ui-mono text-fg-muted" title={trans('Values are never shown here')}>
                                        ••••••••••••••••
                                    </dd>
                                )}
                            </div>
                        ))}
                    </dl>
                ) : (
                    <p className="py-2 text-[13px]/5 text-fg-muted">
                        {variables
                            ? trans('None yet. Saving one deploys it again.')
                            : container
                              ? trans('ServerOS keeps variables for the apps it deploys. This container’s own are in its config.')
                              : trans('ServerOS keeps variables for the apps it deploys. This service sets its own.')}
                    </p>
                )}
            </div>
        </DashTray>
    );
}
