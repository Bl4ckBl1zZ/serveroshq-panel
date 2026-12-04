/** resources/js/components/install/CheckStep.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import { trans } from '@/ui/lib/i18n';
import { Form, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import CheckRow from './CheckRow';
import CommandLine from './CommandLine';
import StepHeading from './StepHeading';
import * as ui from './styles';
import type { CheckItem } from './types';

export default function CheckStep({ checks }: { checks: CheckItem[] }) {
    const failed = checks.some((check) => check.status === 'fail');

    const [reloading, setReloading] = useState(false);
    function checkAgain(): void {
        router.reload({
            onStart: () => setReloading(true),
            onFinish: () => setReloading(false),
        });
    }

    return (
        <>
            <StepHeading
                title={trans('Check the server')}
                description={trans('What ServerOS needs from this server. Anything in red has to be fixed first; the rest is advice.')}
            />

            <ul className={ui.rows}>
                {checks.map((check) => (
                    <CheckRow key={check.key} status={check.status}>
                        <p className="text-fg-muted">
                            <span className="font-medium text-fg-primary">{check.label}</span>
                            {' ' + check.detail}
                        </p>
                        {check.fix ? <p className="text-fg-secondary">{check.fix}</p> : null}
                        {check.command ? <CommandLine command={check.command} /> : null}
                    </CheckRow>
                ))}
            </ul>

            <Form action="/install/check" method="post" className="flex flex-col gap-3">
                {({ errors, processing }) => (
                    <>
                        <InputError message={errors.check} />
                        <div className="flex gap-2">
                            <DashButton className={ui.button} label={trans('Check again')} loading={reloading} onClick={checkAgain} />
                            <DashButton variant="primary" type="submit" className={cn(ui.button, 'grow')} label={trans('Continue')} loading={processing} disabled={failed} />
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}
