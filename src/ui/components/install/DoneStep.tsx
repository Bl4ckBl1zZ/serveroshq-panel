/** resources/js/components/install/DoneStep.vue */
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import StepHeading from './StepHeading';
import * as ui from './styles';
import { stepUrl } from './types';
import type { Summary } from './types';

export default function DoneStep({ summary }: { summary: Summary }) {
    const row = 'flex gap-4 border-t-[0.5px] border-edge-tray-panel py-[11px]';
    return (
        <>
            <StepHeading
                title={trans('Ready to finish')}
                description={trans('Finishing makes your account and workspace, and closes this installer for good. The setup code stops working.')}
            />

            <dl className={cn(ui.rows, 'text-[13px]/5')}>
                <div className={row}>
                    <dt className="w-24 shrink-0 text-fg-muted">{trans('Address')}</dt>
                    <dd className="min-w-0 break-words text-fg-primary">{summary.address}</dd>
                </div>
                <div className={row}>
                    <dt className="w-24 shrink-0 text-fg-muted">{trans('Database')}</dt>
                    <dd className="min-w-0 break-words text-fg-primary">{summary.database}</dd>
                </div>
                <div className={row}>
                    <dt className="w-24 shrink-0 text-fg-muted">{trans('Email')}</dt>
                    <dd className="min-w-0 break-words text-fg-primary">{summary.mail ?? trans('Not set up: emails go to the log')}</dd>
                </div>
                <div className={row}>
                    <dt className="w-24 shrink-0 text-fg-muted">{trans('Owner')}</dt>
                    <dd className="min-w-0 break-words text-fg-primary">
                        {summary.owner.name} <span className="text-fg-muted">{' ' + summary.owner.email}</span>
                    </dd>
                </div>
                <div className={row}>
                    <dt className="w-24 shrink-0 text-fg-muted">{trans('Workspace')}</dt>
                    <dd className="min-w-0 break-words text-fg-primary">
                        {summary.workspace.name} <span className="text-fg-muted">{' ' + summary.workspace.address}</span>
                    </dd>
                </div>
            </dl>

            <Form action="/install/finish" method="post" className="flex flex-col gap-3">
                {({ errors, processing }) => (
                    <>
                        <InputError message={errors.email ?? errors.step} />
                        <div className="flex gap-2">
                            <DashButton href={stepUrl('owner')} className={ui.button} label={trans('Back')} />
                            <DashButton variant="primary" type="submit" className={cn(ui.button, 'grow')} label={trans('Finish setup')} loading={processing} />
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}
