/** resources/js/pages/workspace/settings/CommunityLicense.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import SettingsLine from '@/ui/components/workspace/SettingsLine';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { Head } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarKey as Key } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    paidFeatures: string[];
    image: string;
    docker: boolean;
};

const featureLabels: Record<string, string> = {
    sso: 'Single sign-on',
    scim: 'SCIM provisioning',
    custom_roles: 'Custom roles',
    custom_domains: 'Your own domains',
    own_log_storage: 'Your own log storage',
    fleet_status_page: 'A status page for every machine',
};

const upCommand = 'serveros-panel upgrade';

const pre = 'overflow-x-auto rounded-lg border border-(--ds-border) bg-(--ds-field) py-2.5 pr-11 pl-3.5 font-ui-mono text-[12px]/5';
const copyButton =
    'absolute top-1.5 right-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const muted = 'text-[13px]/5 text-(--ds-text-muted)';

export default function CommunityLicense({ paidFeatures, image, docker }: Props) {
    const imageName = image.replace(/:[^:/]+$/, '');
    const envLine = `SERVEROS_IMAGE=${image}`;

    const [copied, setCopied] = useState<string | null>(null);
    async function copy(text: string, what: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(what);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    const EnvIcon = copied === 'env' ? Check : Copy;
    const UpIcon = copied === 'up' ? Check : Copy;

    return (
        <>
            <Head title={trans('License')} />

            <Tile
                title={trans('License')}
                description={trans(
                    'This install is the community edition of ServerOS, built from its open source code (AGPL-3.0). It’s free and has everything except the paid features.',
                )}
                icon={Key}
                padded={false}
                actions={<span className="rounded-full bg-(--ds-active) px-2 py-px text-[11.5px]/4 font-medium text-(--ds-text-muted)">{trans('Community edition')}</span>}
            >
                <div className="ds-tile-rows">
                    <SettingsLine label={trans('Paid features')} hint={trans('They come with the official ServerOS image and turn on with a license key.')}>
                        <ul className="flex flex-col gap-1 text-[13px]/5 md:pt-1.5">
                            {paidFeatures.map((feature) => (
                                <li key={feature}>{trans(featureLabels[feature] ?? feature)}</li>
                            ))}
                        </ul>
                    </SettingsLine>

                    <SettingsLine
                        label={trans('Switch to the official image')}
                        hint={
                            docker
                                ? trans('Your workspaces, machines and data stay as they are. Without a key it works just like this install.')
                                : trans('The official image runs with Docker.')
                        }
                    >
                        {docker ? (
                            <>
                                <p className={cn(muted, 'md:pt-1.5')}>{trans('In the install’s folder (/opt/serveros unless you picked another), set this in .env:')}</p>
                                <div className="relative">
                                    <pre className={pre}>{envLine}</pre>
                                    <button type="button" className={copyButton} aria-label={trans('Copy')} onClick={() => void copy(envLine, 'env')}>
                                        <EnvIcon className="size-3.5" />
                                    </button>
                                </div>
                                <p className={muted}>{trans('Then run this. It backs up first, then starts on the new image:')}</p>
                                <div className="relative">
                                    <pre className={pre}>{upCommand}</pre>
                                    <button type="button" className={copyButton} aria-label={trans('Copy')} onClick={() => void copy(upCommand, 'up')}>
                                        <UpIcon className="size-3.5" />
                                    </button>
                                </div>
                                <p className={muted}>{trans('Or run install.sh again with --image=:image.', { image: imageName })}</p>
                            </>
                        ) : (
                            <p className={cn(muted, 'md:pt-1.5')}>
                                {trans(
                                    'This install runs from source without Docker. For the paid features, install ServerOS with Docker and the official image (:image), as the self-hosting guide shows.',
                                    { image: imageName },
                                )}
                            </p>
                        )}
                    </SettingsLine>

                    <SettingsLine label={trans('Add your key')} hint={trans('From your ServerOS account.')}>
                        <p className="text-[13px]/5 md:pt-1.5">
                            {trans('Once it runs the official image, come back here to Settings › License and paste your license key. That’s all: nothing to reinstall.')}
                        </p>
                    </SettingsLine>
                </div>
            </Tile>
        </>
    );
}
