/** resources/js/components/integrations/AiAccount.vue */
import DashTray from '@/ui/components/dash/DashTray';
import type { AiAccount as AiAccountData } from '@/ui/components/integrations/ai';
import AiModelChoices from '@/ui/components/integrations/AiModelChoices';
import AiTest from '@/ui/components/integrations/AiTest';
import AiUsage from '@/ui/components/integrations/AiUsage';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';

export default function AiAccount({ account, workspaceSlug, disabled = false }: { account: AiAccountData; workspaceSlug: string; disabled?: boolean }) {
    function tested(): void {
        router.reload({ only: ['account'] });
    }

    return (
        <>
            <DashTray icon="sliders" title={trans('Models')} meta={trans('Which model each feature uses')} panelClass="py-0.5">
                <AiModelChoices features={account.features} options={account.options} workspaceSlug={workspaceSlug} canManage={account.canManage} />
            </DashTray>

            <AiTest
                provider={account.provider}
                providerName={account.options.find((o) => o.provider === account.provider)?.label}
                models={account.models}
                defaultModel={account.defaultModel}
                workspaceSlug={workspaceSlug}
                disabled={disabled || !account.canManage}
                onTested={tested}
            />

            <AiUsage usage={account.usage} />
        </>
    );
}
