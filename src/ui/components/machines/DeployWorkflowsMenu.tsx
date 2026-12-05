/** resources/js/components/machines/DeployWorkflowsMenu.vue */
import { ChevronDown } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarWorkflows as Workflows } from '@/ui/lib/solarIcons';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import workflowsRoutes from '@/ui/routes/workspace/workflows';

const templates = [
    {
        key: 'ci-deploy',
        label: 'Deploy when CI passes',
        detail: 'Your CI calls a webhook after tests pass',
    },
    {
        key: 'smoke-test',
        label: 'Check the site after each deploy',
        detail: 'Alert if it stops answering',
    },
    {
        key: 'deploy-notify',
        label: 'Post deploys to Slack or Discord',
        detail: 'Every deploy, and loudly when one fails',
    },
] as const;

export default function DeployWorkflowsMenu({ available }: { available: boolean }) {
    const upgrade = useUpgradeLink();
    const page = usePage<{ workspace: { slug: string } }>();

    function create(template: string): void {
        if (available) router.post(onWorkspace(workflowsRoutes.store(page.props.workspace.slug)).url, { template });
    }

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button type="button" className="ds-raised-button cursor-pointer text-[13px]!">
                    <Workflows className="size-3.5 text-(--ds-text-muted)" strokeWidth={1.75} />
                    <span className="font-medium">{trans('Automate')}</span>
                    <ChevronDown className="size-2.5 text-(--ds-text-muted)" strokeWidth={2} />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="ds-modal w-72 font-ui" align="end">
                <DropdownMenuLabel className="text-xs/4 font-normal text-(--ds-text-muted)">
                    {available ? trans('Start a workflow. It opens switched off.') : trans('Workflows aren’t included in this workspace’s plan.')}
                </DropdownMenuLabel>
                {templates.map((template) => (
                    <DropdownMenuItem key={template.key} disabled={!available} className="flex-col items-start gap-0" onSelect={() => create(template.key)}>
                        <span>{trans(template.label)}</span>
                        <span className="text-xs/4 text-(--ds-text-muted)">{trans(template.detail)}</span>
                    </DropdownMenuItem>
                ))}
                {!available && upgrade ? (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => router.visit(upgrade.href)}>{trans('See plans')}</DropdownMenuItem>
                    </>
                ) : null}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
