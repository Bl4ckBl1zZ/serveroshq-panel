/** resources/js/components/WorkspaceSlugInput.vue */
import { Check, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Label } from '@/ui/components/ui/label';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { availability } from '@/ui/routes/workspaces';

type Availability = {
    slug: string;
    available: boolean;
    message: string | null;
    suggestions: string[];
};

type Props = {
    domain: string;
    error?: string;
    tabindex?: number;
    hint?: string;
    className?: string;
};

function normalize(value: string): string {
    return value
        .toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/[^a-z0-9-]/g, '')
        .replace(/-{2,}/g, '-')
        .replace(/^-/, '')
        .slice(0, 32);
}

export default function WorkspaceSlugInput({ domain, error, tabindex, hint, className }: Props) {
    const [slug, setSlug] = useState('');
    const [status, setStatus] = useState<'idle' | 'checking' | 'available' | 'unavailable'>('idle');
    const [message, setMessage] = useState<string | null>(null);
    const [suggestions, setSuggestions] = useState<string[]>([]);

    const slugRef = useRef('');
    const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const pendingRequest = useRef<AbortController | undefined>(undefined);

    useEffect(
        () => () => {
            clearTimeout(debounceTimer.current);
            pendingRequest.current?.abort();
        },
        [],
    );

    async function check(value: string): Promise<void> {
        pendingRequest.current?.abort();
        const request = new AbortController();
        pendingRequest.current = request;

        try {
            const response = await fetch(availability.url({ query: { slug: value } }), {
                headers: { Accept: 'application/json' },
                signal: request.signal,
            });

            if (!response.ok) {
                setStatus('idle');

                return;
            }

            const result = (await response.json()) as Availability;

            if (result.slug !== slugRef.current.replace(/-$/, '')) {
                return;
            }

            setStatus(result.available ? 'available' : 'unavailable');
            setMessage(result.message);
            setSuggestions(result.suggestions);
        } catch (cause) {
            if ((cause as Error).name !== 'AbortError') {
                setStatus('idle');
            }
        }
    }

    // Vue's watch(slug): normalise what was typed, then check it after a pause.
    function update(value: string): void {
        const normalized = normalize(value);
        const previous = slugRef.current;

        slugRef.current = normalized;
        setSlug(normalized);

        if (normalized === value && normalized === previous) {
            return;
        }

        clearTimeout(debounceTimer.current);
        pendingRequest.current?.abort();
        setMessage(null);
        setSuggestions([]);

        const candidate = normalized.replace(/-$/, '');

        if (candidate === '') {
            setStatus('idle');

            return;
        }

        setStatus('checking');
        debounceTimer.current = setTimeout(() => void check(candidate), 350);
    }

    function pickSuggestion(suggestion: string): void {
        update(suggestion);
    }

    return (
        <div className={cn('grid gap-2', className)}>
            <Label htmlFor="workspace">{trans('Workspace')}</Label>
            <div
                data-slot="slug-input"
                className={cn(
                    'flex h-8 w-full items-center rounded-md border border-(--ds-border-strong) bg-(--ds-field) text-[13px] transition-[color,box-shadow] focus-within:border-[#3B7BFF] focus-within:ring-[3px] focus-within:ring-[#3B7BFF]/20',
                    (status === 'unavailable' || error) && 'border-destructive',
                )}
            >
                <span className="shrink-0 pl-3 text-muted-foreground select-none">{domain}/</span>
                <input
                    id="workspace"
                    value={slug}
                    onChange={(e) => update(e.target.value)}
                    name="workspace"
                    type="text"
                    inputMode="url"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck="false"
                    maxLength={32}
                    placeholder={trans('kernel-panic')}
                    tabIndex={tabindex}
                    aria-invalid={status === 'unavailable' || !!error}
                    aria-describedby="workspace-status"
                    className="h-full min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
                />
                <span className="flex w-6 shrink-0 justify-center pr-2">
                    {status === 'checking' ? (
                        <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
                    ) : status === 'available' ? (
                        <Check className="size-3.5 text-emerald-400" />
                    ) : null}
                </span>
            </div>

            <div id="workspace-status" aria-live="polite" className="text-[13px]/4">
                {status === 'unavailable' ? (
                    <>
                        <p className="text-red-500">{message}</p>
                        {suggestions.length ? (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                <span className="text-muted-foreground">{trans('Available:')}</span>
                                {suggestions.map((suggestion) => (
                                    <button
                                        key={suggestion}
                                        type="button"
                                        className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-foreground transition-colors hover:bg-white/10 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                                        onClick={() => pickSuggestion(suggestion)}
                                    >
                                        {suggestion}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                    </>
                ) : status === 'available' ? (
                    <p className="text-muted-foreground">
                        {trans(':domain/:value is available.', {
                            value: slug.replace(/-$/, ''),
                            domain,
                        }) + ' '}
                    </p>
                ) : error ? (
                    <InputError message={error} />
                ) : (
                    <p className="text-muted-foreground">{hint ?? trans("Optional. We'll create one from your name if you skip it.")}</p>
                )}
            </div>
        </div>
    );
}
