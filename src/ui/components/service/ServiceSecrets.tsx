/** resources/js/components/service/ServiceSecrets.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import type { ServiceApp } from '@/ui/components/service/serviceTypes';
import { trans } from '@/ui/lib/i18n';

type Props = {
    secrets: NonNullable<ServiceApp['secrets']>;
    canManage: boolean;
    canRedeploy: boolean;
    redeploying: boolean;
    onRedeploy: () => void;
};

const row = 'flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0';

export default function ServiceSecrets({ secrets, canManage, canRedeploy, redeploying, onRedeploy }: Props) {
    return (
        <DashTray icon="key-fill" title={trans('Secrets')} meta={secrets.account} panelClass="py-0.5">
            <ul>
                {secrets.newer.length > 0 ? (
                    <li className={row}>
                        <span className="min-w-0 flex-1 text-[13px]/5 text-fg-secondary">
                            {trans('A secret this app uses changed in OpenBao (:secrets). Deploy it again to pick it up.', { secrets: secrets.newer.join(', ') })}
                        </span>
                        {canManage ? (
                            <DashButton
                                size="sm"
                                variant="primary"
                                label={trans('Deploy again')}
                                loading={redeploying}
                                disabled={!canRedeploy || redeploying || secrets.gone.length > 0}
                                onClick={onRedeploy}
                            />
                        ) : null}
                    </li>
                ) : null}
                {secrets.gone.length > 0 ? (
                    <li className={row}>
                        <span className="min-w-0 flex-1 text-[13px]/5 text-fg-secondary">
                            {trans('A secret this app uses can’t be read in OpenBao (:secrets). Deploying it again fails until there’s a version to read.', { secrets: secrets.gone.join(', ') })}
                        </span>
                    </li>
                ) : null}
            </ul>
        </DashTray>
    );
}
