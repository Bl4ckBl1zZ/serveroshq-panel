/** resources/js/components/install/CodeStep.vue */
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import CommandLine from './CommandLine';
import StepHeading from './StepHeading';
import * as ui from './styles';

export default function CodeStep({ command, docker }: { command: string; docker: boolean }) {
    return (
        <>
            <StepHeading title={trans('Set up ServerOS')} description={trans('Enter the setup code to start. Only someone who can get into this server has it.')} />

            <Form action="/install/code" method="post" className="flex flex-col gap-4">
                {({ errors, processing }) => (
                    <>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="code" className={ui.label}>
                                {trans('Setup code')}
                            </Label>
                            <Input
                                id="code"
                                name="code"
                                required
                                autoFocus
                                autoComplete="off"
                                autoCapitalize="characters"
                                spellCheck="false"
                                placeholder="ABCD-EFGH-JKMN"
                                className={cn(ui.field, 'font-ui-mono tracking-[0.06em] uppercase')}
                                aria-invalid={!!(errors.code || errors.step)}
                            />
                            <InputError message={errors.code ?? errors.step} />
                        </div>

                        <DashButton variant="primary" type="submit" block className={ui.button} label={trans('Continue')} loading={processing} />
                    </>
                )}
            </Form>

            <div className={cn('flex flex-col gap-2.5', ui.divider)}>
                <p className="text-[13px]/5 text-fg-muted">
                    {docker
                        ? trans('The install script showed it when it finished, and the web container prints it as it starts. To see it again, run this on the server:')
                        : trans('To see it, run this on the server, in the panel’s folder, as the web server’s user:')}
                </p>
                <CommandLine command={command} />
            </div>
        </>
    );
}
