/** resources/js/pages/errors/Error.vue */
import { ArrowLeft, RotateCw } from 'lucide-react';
import { appButtonClasses } from '@/ui/lib/appButton';
import { bloom, grain } from '@/ui/lib/brand';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';
import type { SharedProps } from '@/ui/types';

type Props = {
    status: number;
    home: { href: string; label: string };
    site: string;
    support: string;
};

const onBloom = 'h-9 border-white bg-white px-4 text-[14px]/5 text-[#16161a] hover:border-[#f1f0ff] hover:bg-[#f1f0ff] focus-visible:outline-white';

export default function Error({ status, home, site, support }: Props) {
    const page = usePage<SharedProps>();

    const copy: Record<number, { title: string; body: string }> = {
        403: {
            title: trans('You can’t open this'),
            body: trans('Your role doesn’t include this page. Ask an owner or admin of the workspace if you need it.'),
        },
        404: {
            title: trans('This page doesn’t exist'),
            body: trans('It may have moved, or the link has a typo. Check the address, or head back and find it from there.'),
        },
        419: {
            title: trans('This page expired'),
            body: trans('It was open for a while, so it needs a refresh before you carry on.'),
        },
        429: {
            title: trans('Slow down a little'),
            body: trans('That was a lot of requests in a short time. Wait a minute, then try again.'),
        },
        500: {
            title: trans('Something broke on our side'),
            body: trans('It’s not you. We’ve been told about it. Try again in a minute, and if it keeps happening, email :address.', { address: support }),
        },
        503: {
            title: trans('Back in a moment'),
            body: trans('We’re updating ServerOS right now. Your machines and apps keep running. Try again in a minute.'),
        },
    };

    const message = copy[status] ?? copy[500];
    const retry = [419, 429, 500, 503].includes(status);

    function reload(): void {
        window.location.reload();
    }

    function back(): void {
        if (window.history.length > 1) window.history.back();
        else window.location.href = home.href;
    }

    return (
        <>
            <Head title={message.title} />

            <div className="ds-root relative isolate flex min-h-svh flex-col overflow-hidden bg-[#f7f7f8] font-ui text-white antialiased [color-scheme:light]">
                <div aria-hidden="true" className="absolute inset-0 -z-10" style={{ backgroundImage: bloom }}>
                    <div className="absolute inset-0 opacity-[0.05]" style={{ backgroundImage: grain }} />
                </div>

                <header className="mx-auto flex h-16 w-full max-w-[1300px] items-center px-5 sm:px-8">
                    <a href={site} className="flex items-center gap-2.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/images/landing/serveros-logo.svg" alt="" className="size-[22px] object-contain" />
                        <span className="text-[17px] font-semibold tracking-[-0.025em]">ServerOS</span>
                    </a>
                </header>

                <main className="mx-auto flex w-full max-w-[1300px] grow flex-col items-center px-5 pt-[14vh] pb-40 text-center sm:px-8 sm:pt-[18vh]">
                    <p className="rounded-full bg-[linear-gradient(180deg,rgb(255_255_255/0.2),rgb(255_255_255/0.08))] px-3.5 py-1.5 font-ui-mono text-[12px]/[18px] font-medium text-white/85 tabular-nums shadow-[inset_0_0_4px_rgb(255_255_255/0.2),inset_0_1px_1px_rgb(255_255_255/0.1)]">
                        {trans('Error :status', { status: String(status) })}
                    </p>
                    <h1 className="mt-8 max-w-[640px] text-[38px]/[44px] font-medium tracking-[-0.035em] text-balance text-white sm:text-[52px]/[56px]">{message.title}</h1>
                    <p className="mt-4 max-w-[480px] text-[17px]/[26px] tracking-[-0.01em] text-pretty text-[#bcd0fb]">{message.body}</p>
                    <div className="mt-9 flex flex-wrap items-center justify-center gap-2.5">
                        {retry ? (
                            <button type="button" className={appButtonClasses('primary', 'md', onBloom)} onClick={reload}>
                                <RotateCw className="size-3.5" strokeWidth={2} />
                                {status === 419 ? trans('Refresh') : trans('Try again')}
                            </button>
                        ) : (
                            <a href={home.href} className={appButtonClasses('primary', 'md', onBloom)}>
                                {trans(home.label)}
                            </a>
                        )}
                        <button
                            type="button"
                            className={appButtonClasses(
                                'secondary',
                                'md',
                                'group h-9 border-white/15 bg-white/[0.06] px-4 text-[14px]/5 text-white hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline-white',
                            )}
                            onClick={back}
                        >
                            <ArrowLeft className="size-3.5 opacity-70 transition-transform group-hover:-translate-x-0.5" strokeWidth={2} />
                            {trans('Go back')}
                        </button>
                    </div>
                </main>

                {page.props.brand?.company ? (
                    <footer className="py-6 text-center text-[12px]/4 text-[#777880]">{`© ${new Date().getFullYear()} ${page.props.brand?.company}.`}</footer>
                ) : null}
            </div>
        </>
    );
}
