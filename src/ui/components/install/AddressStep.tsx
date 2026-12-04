/** resources/js/components/install/AddressStep.vue */
import { useEffect, useEffectEvent, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { postJson } from '@/ui/lib/install';
import type { Check } from '@/ui/lib/install';
import { cn } from '@/ui/lib/utils';
import CheckLines from './CheckLines';
import StepHeading from './StepHeading';
import * as ui from './styles';
import { stepUrl } from './types';
import type { AddressProps } from './types';

export default function AddressStep({ address, docker }: { address: AddressProps; docker: boolean }) {
    const [url, setUrl] = useState(address.editable ? address.suggested : address.url);
    const [checking, setChecking] = useState(false);
    const [lines, setLines] = useState<Check[] | null>(null);

    async function check(): Promise<void> {
        setChecking(true);
        try {
            setLines((await postJson<{ lines: Check[] }>('/install/address/check', { url })).lines);
        } catch (error) {
            setLines([{ status: 'fail', text: errorMessage(error) }]);
        } finally {
            setChecking(false);
        }
    }

    const checkOnMount = useEffectEvent(() => {
        if (!address.editable) void check();
    });
    useEffect(() => {
        const timer = setTimeout(checkOnMount);
        return () => clearTimeout(timer);
    }, []);

    return (
        <>
            <StepHeading
                title={trans('The panel’s address')}
                description={trans('Where you and your team open ServerOS. Workspaces open on its subdomains, like acme.panel.example.com.')}
            />

            <Form action="/install/address" method="post" className="flex flex-col gap-4">
                {({ errors, processing }) => (
                    <>
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="url" className={ui.label}>
                                {trans('Address')}
                            </Label>
                            <Input
                                id="url"
                                value={url}
                                onChange={(e) => {
                                    setUrl(e.target.value);
                                    setLines(null);
                                }}
                                name="url"
                                required
                                inputMode="url"
                                autoComplete="off"
                                spellCheck="false"
                                placeholder="https://panel.example.com"
                                readOnly={!address.editable}
                                className={cn(ui.field, !address.editable ? ui.readonlyField : '')}
                            />
                            {!address.editable ? (
                                <p className={ui.hint}>
                                    {docker
                                        ? trans('Set by the install. To change it, set SERVEROS_DOMAIN in /opt/serveros/.env, then run: cd /opt/serveros && docker compose up -d')
                                        : trans('Set outside the panel (APP_URL), so it’s changed there.')}
                                </p>
                            ) : null}
                            {address.tunnel ? <p className={ui.hint}>{trans('Through a Cloudflare Tunnel')}</p> : null}
                            <InputError message={errors.url} />
                        </div>

                        {lines ? <CheckLines lines={lines} /> : null}

                        <div className="flex gap-2">
                            <DashButton href={stepUrl('database')} className={ui.button} label={trans('Back')} />
                            <DashButton className={ui.button} label={trans('Check DNS')} loading={checking} disabled={!url} onClick={() => void check()} />
                            <DashButton
                                variant="primary"
                                type="submit"
                                className={cn(ui.button, 'grow')}
                                label={address.editable ? trans('Save') : trans('Continue')}
                                loading={processing}
                            />
                        </div>
                    </>
                )}
            </Form>
        </>
    );
}
