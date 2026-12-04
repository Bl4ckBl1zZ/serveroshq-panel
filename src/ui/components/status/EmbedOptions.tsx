/** resources/js/components/status/EmbedOptions.vue */
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import { trans } from '@/ui/lib/i18n';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

type View = 'card' | 'bar';
type Theme = 'light' | 'dark' | 'auto';

// Split so it can't close a <script> block it is pasted into.
const SCRIPT_END = '</' + 'script>';

const backdrop = {
    light: 'bg-[#f6f7f9]',
    dark: 'bg-[#0f1013]',
    auto: 'bg-[#f6f7f9] [@media(prefers-color-scheme:dark)]:bg-[#0f1013]',
} as const;

export default function EmbedOptions({ url, title }: { url: string; title: string }) {
    const [view, setView] = useState<View>('card');
    const [theme, setTheme] = useState<Theme>('light');

    const origin = new URL(url).origin;

    const params = new URLSearchParams();
    if (view === 'bar') params.set('view', 'bar');
    if (theme !== 'light') params.set('theme', theme);
    const query = params.toString();
    const embedUrl = `${url}/embed${query ? `?${query}` : ''}`;

    const startHeight = view === 'bar' ? 42 : 320;

    const resizer = `<script>addEventListener("message",function(e){if(e.origin!=="${origin}"||!e.data||e.data.type!=="serveros:status-height")return;document.querySelectorAll('iframe[src^="${origin}/status/"]').forEach(function(f){if(f.contentWindow===e.source)f.style.height=e.data.height+"px"})});${SCRIPT_END}`;

    const snippet = `<iframe src="${embedUrl}" title="${title.replace(/"/g, '&quot;')} status" width="100%" height="${startHeight}" style="border:0;border-radius:${view === 'bar' ? '8px' : '10px'};max-width:${view === 'bar' ? '360px' : '480px'};" loading="lazy"></iframe>\n${resizer}`;

    const badgeUrl = `${url}/badge.svg`;
    const badgeMarkdown = `[![Status](${badgeUrl})](${url})`;
    const jsonUrl = `${url}/status.json`;

    // ref(startHeight.value): the first height only.
    const [previewHeight, setPreviewHeight] = useState(startHeight);
    const preview = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        function onMessage(event: MessageEvent): void {
            if (event.origin !== origin || event.source !== preview.current?.contentWindow || event.data?.type !== 'serveros:status-height') return;
            setPreviewHeight(Number(event.data.height) || startHeight);
        }

        window.addEventListener('message', onMessage);

        return () => window.removeEventListener('message', onMessage);
    }, [origin, startHeight]);

    const [copied, setCopied] = useState<string | null>(null);

    async function copy(key: string, value: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(key);
            setTimeout(() => {
                setCopied((current) => (current === key ? null : current));
            }, 1600);
        } catch {}
    }

    const views = [
        { value: 'card', label: trans('Card') },
        { value: 'bar', label: trans('One line') },
    ] as const;
    const themes = [
        { value: 'light', label: trans('Light') },
        { value: 'dark', label: trans('Dark') },
        { value: 'auto', label: trans('Match visitor') },
    ] as const;

    const rows = [
        { key: 'badge', value: badgeMarkdown, name: 'badge Markdown' },
        { key: 'json', value: jsonUrl, name: 'JSON address' },
    ];

    return (
        <div className="flex max-w-xl flex-col gap-3 pt-1.5">
            <div className="flex flex-wrap items-center gap-2">
                <div className="ds-segments" role="group" aria-label={trans('Widget style')}>
                    {views.map((option) => (
                        <button key={option.value} type="button" className="cursor-pointer" aria-pressed={view === option.value} onClick={() => setView(option.value)}>
                            {option.label}
                        </button>
                    ))}
                </div>
                <div className="ds-segments" role="group" aria-label={trans('Widget theme')}>
                    {themes.map((option) => (
                        <button key={option.value} type="button" className="cursor-pointer" aria-pressed={theme === option.value} onClick={() => setTheme(option.value)}>
                            {option.label}
                        </button>
                    ))}
                </div>
            </div>

            <div className={cn('rounded-lg border border-(--ds-border) p-4', backdrop[theme])}>
                <iframe
                    ref={preview}
                    key={embedUrl}
                    src={embedUrl}
                    title={trans(':title status widget preview', { title: String(title) })}
                    className="block w-full border-0"
                    style={{
                        height: `${previewHeight}px`,
                        borderRadius: view === 'bar' ? '8px' : '10px',
                        maxWidth: view === 'bar' ? '360px' : '480px',
                    }}
                />
            </div>

            <div className="flex items-start gap-2">
                <code className="min-w-0 grow rounded-md bg-(--ds-subtle) px-3 py-2 font-ui-mono text-xs/4.5 break-all whitespace-pre-wrap text-(--ds-text-secondary) select-all">{snippet}</code>
                <AppButton size="sm" variant="quiet" aria-label={trans("Copy the widget's HTML")} onClick={() => void copy('widget', snippet)}>
                    {copied === 'widget' ? <Check className="mi-pop size-3.5 text-(--ds-green)" strokeWidth={2.25} /> : <Copy className="mi-copy size-3.5" strokeWidth={1.75} />}
                </AppButton>
            </div>
            <p className="text-xs/4.5 text-(--ds-text-muted)">
                {' ' + trans('Paste it where the widget should go. The script line sizes the frame to fit; leave it out and set the height yourself.') + ' '}
            </p>

            <div className="flex items-center gap-3 pt-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- the status page's own badge, as in the Vue component */}
                <img src={badgeUrl} alt={trans('Status badge')} className="h-5" />
            </div>
            {rows.map((row) => (
                <div key={row.key} className="flex items-center gap-2">
                    <code className="min-w-0 grow truncate rounded-md bg-(--ds-subtle) px-3 py-2 font-ui-mono text-xs/4 text-(--ds-text-secondary) select-all">{row.value}</code>
                    <AppButton size="sm" variant="quiet" aria-label={trans('Copy the :name', { name: String(row.name) })} onClick={() => void copy(row.key, row.value)}>
                        {copied === row.key ? <Check className="mi-pop size-3.5 text-(--ds-green)" strokeWidth={2.25} /> : <Copy className="mi-copy size-3.5" strokeWidth={1.75} />}
                    </AppButton>
                </div>
            ))}
        </div>
    );
}
