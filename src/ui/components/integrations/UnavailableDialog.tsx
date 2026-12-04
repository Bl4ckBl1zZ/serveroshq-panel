/** resources/js/components/integrations/UnavailableDialog.vue */
import DashButton from '@/ui/components/dash/DashButton';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import type { Integration } from '@/ui/components/integrations/integrations';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { trans } from '@/ui/lib/i18n';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Props = {
    integration: Integration | null;
    requestUrl: string | null;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export default function UnavailableDialog({ integration, requestUrl, open = false, onOpenChange }: Props) {
    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-fg-primary sm:max-w-md">
                {integration ? (
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex items-start gap-3">
                            <IntegrationLogo logo={integration.logo} initials={integration.initials} />
                            <div className="flex min-w-0 flex-col gap-1">
                                <DialogTitle className="text-[15px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                                    {trans(':name isn’t available yet', { name: integration.name })}
                                </DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                    {requestUrl
                                        ? trans('You can’t connect it from ServerOS yet. Ask for it and we’ll use the requests to pick what we build next.')
                                        : trans('You can’t connect it from ServerOS yet.')}
                                </DialogDescription>
                            </div>
                        </div>
                        {integration.action?.hint ? (
                            <p className="rounded-[8px] border-[0.5px] border-edge-row bg-surface-well px-3 py-2.5 text-[13px]/5 text-fg-secondary">{integration.action.hint.text}</p>
                        ) : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <DashButton label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                            {integration.action?.hint?.href ? <DashButton href={workspacePath(integration.action.hint.href)} label={integration.action.hint.label ?? ''} /> : null}
                            {requestUrl ? <DashButton variant="primary" href={requestUrl} external label={trans('Request it')} /> : null}
                        </div>
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
