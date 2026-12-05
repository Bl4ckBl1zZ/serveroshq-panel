/**
 * Gives a service imported from Railway a domain of Railway's own (POST
 * workspace.external-services.railway.domain), then reloads the page's `railway` and `service`
 * props. Railway's refusal shows as an error toast.
 *
 *   <RailwayDomainButton workspaceSlug={workspace.slug} serviceId={service.id} disabled={!railway.can.manage || hasRailwayDomain} />
 */
import { Globe } from 'lucide-react';
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { domain } from '@/ui/routes/workspace/external-services/railway';

export type RailwayDomainButtonProps = {
    workspaceSlug: string;
    /** The external service's id. */
    serviceId: number;
    disabled?: boolean;
    className?: string;
};

export default function RailwayDomainButton({ workspaceSlug, serviceId, disabled = false, className }: RailwayDomainButtonProps) {
    const [sending, setSending] = useState(false);

    function add(): void {
        if (sending || disabled) return;
        router.post(
            onWorkspace(domain({ workspace: workspaceSlug, externalService: serviceId })).url,
            {},
            {
                preserveScroll: true,
                only: ['railway', 'service', 'flash'],
                onStart: () => setSending(true),
                onError: (errors) => toast.error(errors.railway ?? Object.values(errors)[0] ?? trans('That didn’t work. Try again.')),
                onFinish: () => setSending(false),
            },
        );
    }

    return <DashButton size="sm" icon={Globe} label={trans('Add a Railway domain')} loading={sending} disabled={disabled} className={className} onClick={add} />;
}
