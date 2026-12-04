/** resources/js/pages/install/Install.vue */
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import AddressStep from '@/ui/components/install/AddressStep';
import CheckStep from '@/ui/components/install/CheckStep';
import CodeStep from '@/ui/components/install/CodeStep';
import DatabaseStep from '@/ui/components/install/DatabaseStep';
import DoneStep from '@/ui/components/install/DoneStep';
import MailStep from '@/ui/components/install/MailStep';
import OwnerStep from '@/ui/components/install/OwnerStep';
import type { AddressProps, CheckItem, DatabaseProps, InstallStep, MailProps, OwnerProps, Summary } from '@/ui/components/install/types';
import { trans } from '@/ui/lib/i18n';
import { Head } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Props = {
    step: InstallStep;
    current: InstallStep;
    progress: Record<InstallStep, boolean>;
    docker: boolean;
    codeCommand: string;
    guideUrl: string;
    checks?: CheckItem[];
    database?: DatabaseProps;
    address?: AddressProps;
    mail?: MailProps;
    owner?: OwnerProps;
    summary?: Summary;
};

export default function Install({ step, docker, codeCommand, guideUrl, checks, database, address, mail, owner, summary }: Props) {
    const steps: { key: InstallStep; label: string; icon: FilledIconName }[] = [
        { key: 'check', label: trans('Server'), icon: 'machines-fill' },
        { key: 'database', label: trans('Database'), icon: 'database-fill' },
        { key: 'address', label: trans('Address'), icon: 'globe-fill' },
        { key: 'mail', label: trans('Email'), icon: 'mail-fill' },
        { key: 'owner', label: trans('Account'), icon: 'user-fill' },
        { key: 'done', label: trans('Finish'), icon: 'list-checks' },
    ];

    const index = steps.findIndex((item) => item.key === step);
    const header = step === 'code' ? { label: trans('Setup code'), icon: 'key-fill' as const } : steps[index];

    return (
        <>
            <Head title={trans('Set up ServerOS')} />
            <div className="ds-root flex min-h-svh flex-col bg-surface-main font-ui text-fg-primary antialiased">
                <main className="flex grow flex-col items-center justify-center gap-[22px] px-4 py-12">
                    <span className="flex items-center gap-2.5 text-fg-primary">
                        <span className="flex h-5 w-[17.7px] shrink-0 [&>svg]:size-full" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                        <span className="text-[17px]/5 font-semibold tracking-[-0.02em]">ServerOS</span>
                    </span>

                    <DashTray
                        icon={header?.icon}
                        title={header?.label}
                        className="w-full max-w-[500px]"
                        panelClass="gap-[22px] px-5 pt-[22px] pb-6 sm:px-7 sm:pt-[26px] sm:pb-7"
                        actions={
                            step === 'code' ? (
                                <span className="text-[12px]/4 text-fg-muted">{trans('Self-hosted')}</span>
                            ) : (
                                <>
                                    <span className="flex gap-[3px]" aria-hidden="true">
                                        {steps.map((item, position) => (
                                            <span
                                                key={item.key}
                                                className={cn('h-[3px] w-3.5 rounded-[1.5px] transition-colors duration-300', position <= index ? 'bg-dash-blue' : 'bg-edge-tile')}
                                            />
                                        ))}
                                    </span>
                                    <span className="text-[12px]/4 whitespace-nowrap text-fg-muted">
                                        {trans(':step of :total', { step: String(index + 1), total: String(steps.length) })}
                                    </span>
                                </>
                            )
                        }
                    >
                        {step === 'code' ? (
                            <CodeStep command={codeCommand} docker={docker} />
                        ) : step === 'check' ? (
                            <CheckStep checks={checks ?? []} />
                        ) : step === 'database' && database ? (
                            <DatabaseStep database={database} docker={docker} />
                        ) : step === 'address' && address ? (
                            <AddressStep address={address} docker={docker} />
                        ) : step === 'mail' && mail ? (
                            <MailStep mail={mail} docker={docker} />
                        ) : step === 'owner' && owner ? (
                            <OwnerStep owner={owner} />
                        ) : step === 'done' && summary ? (
                            <DoneStep summary={summary} />
                        ) : null}
                    </DashTray>

                    <a
                        href={guideUrl}
                        target="_blank"
                        rel="noopener"
                        className="flex items-center gap-[7px] rounded-[4px] text-[12.5px]/4 text-fg-muted transition-colors hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                    >
                        <FilledIcon name="docs-fill" size={13} />
                        {trans('Self-hosting guide')}
                    </a>
                </main>
            </div>
        </>
    );
}
