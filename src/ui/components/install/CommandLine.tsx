/** resources/js/components/install/CommandLine.vue */
import { useEffect, useRef, useState } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';

export default function CommandLine({ command }: { command: string }) {
    const [copied, setCopied] = useState(false);
    const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(reset.current), []);

    async function copy(): Promise<void> {
        clearTimeout(reset.current);
        setCopied(true);
        try {
            await navigator.clipboard.writeText(command);
            reset.current = setTimeout(() => setCopied(false), 1500);
        } catch {
            setCopied(false);
        }
    }

    return (
        <div className="flex h-8 items-center gap-2 rounded-[7px] border-[0.5px] border-edge-strong bg-surface-field pr-1 pl-[11px]">
            <code className="min-w-0 flex-1 truncate font-ui-mono text-[12px]/4 text-fg-secondary select-all" title={command}>
                {command}
            </code>
            <button
                type="button"
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                aria-label={copied ? trans('Copied') : trans('Copy')}
                onClick={() => void copy()}
            >
                <FilledIcon name={copied ? 'check' : 'copy'} size={13} />
            </button>
        </div>
    );
}
