'use client';

/** resources/js/pages/auth/SsoChooser.vue */
import { ChevronRight, KeyRound } from 'lucide-react';
import { trans } from '@/ui/lib/i18n';
import { Head } from '@/ui/lib/inertia';

type Props = {
    workspace: string;
    connections: { name: string; url: string }[];
};

export default function SsoChooser({ workspace, connections }: Props) {
    return (
        <>
            <Head title={trans('Sign in with SSO')} />

            <div className="flex flex-col gap-5">
                <div className="flex flex-col gap-1.5 text-center">
                    <h2 className="text-[15px]/5 font-medium text-(--ds-text)">{trans('Sign in to :workspace', { workspace })}</h2>
                    <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('Pick the account your company gave you.')}</p>
                </div>

                <div className="ds-tile ds-tile-rows flex flex-col">
                    {connections.map((connection) => (
                        <a
                            key={connection.url}
                            href={connection.url}
                            className="ds-tile-row flex items-center gap-3 px-4 py-3 text-[13.5px]/5 text-(--ds-text) hover:bg-(--ds-hover)"
                        >
                            <KeyRound className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                            <span className="grow">{connection.name}</span>
                            <ChevronRight className="size-3.5 text-(--ds-text-faint)" strokeWidth={1.75} />
                        </a>
                    ))}
                </div>
            </div>
        </>
    );
}

SsoChooser.layout = () => ({ title: '' });
