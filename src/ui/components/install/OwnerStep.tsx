/** resources/js/components/install/OwnerStep.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import PasswordStrength from '@/ui/components/PasswordStrength';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import StepHeading from './StepHeading';
import * as ui from './styles';
import { stepUrl } from './types';
import type { OwnerProps } from './types';

export default function OwnerStep({ owner }: { owner: OwnerProps }) {
    const [password, setPassword] = useState('');
    const [workspace, setWorkspace] = useState(owner.saved?.workspace ?? '');

    return (
        <>
            <StepHeading
                title={trans('Your account')}
                description={trans('You’ll own this install. Your email is trusted as it is, so you can sign in before email is set up.')}
            />

            <Form action="/install/owner" method="post" resetOnError={['password', 'password_confirmation']} className="flex flex-col gap-4">
                {({ errors, processing }) => (
                    <>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="name" className={ui.label}>
                                {trans('Name')}
                            </Label>
                            <Input id="name" name="name" required autoFocus autoComplete="name" className={ui.field} defaultValue={owner.saved?.name ?? ''} />
                            <InputError message={errors.name} />
                        </div>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="email" className={ui.label}>
                                {trans('Email address')}
                            </Label>
                            <Input id="email" name="email" type="email" required autoComplete="email" className={ui.field} defaultValue={owner.saved?.email ?? ''} />
                            <InputError message={errors.email} />
                        </div>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="password" className={ui.label}>
                                {trans('Password')}
                            </Label>
                            <PasswordInput
                                id="password"
                                name="password"
                                required
                                autoComplete="new-password"
                                className={cn(ui.field, 'pr-10')}
                                passwordrules={owner.passwordRules}
                                onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                            />
                            <InputError message={errors.password} />
                            <PasswordStrength password={password} rules={owner.passwordRules} />
                        </div>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="password_confirmation" className={ui.label}>
                                {trans('Confirm password')}
                            </Label>
                            <PasswordInput
                                id="password_confirmation"
                                name="password_confirmation"
                                required
                                autoComplete="new-password"
                                className={cn(ui.field, 'pr-10')}
                                passwordrules={owner.passwordRules}
                            />
                            <InputError message={errors.password_confirmation} />
                        </div>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="workspace" className={ui.label}>
                                {trans('Workspace name')}
                            </Label>
                            <Input
                                id="workspace"
                                value={workspace}
                                onChange={(e) => setWorkspace(e.target.value)}
                                name="workspace"
                                required
                                className={ui.field}
                                placeholder={trans('Acme')}
                            />
                            <p className={ui.hint}>{trans('Your first workspace, for your machines and your team. You can make more later.')}</p>
                            <InputError message={errors.workspace} />
                        </div>

                        <div className="flex gap-2">
                            <DashButton href={stepUrl('mail')} className={ui.button} label={trans('Back')} />
                            <DashButton variant="primary" type="submit" className={cn(ui.button, 'grow')} label={trans('Continue')} loading={processing} />
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}
