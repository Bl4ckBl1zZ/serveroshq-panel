/** resources/js/components/workspace/CssEditor.vue */
import { useRef } from 'react';
import type { KeyboardEvent, UIEvent } from 'react';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const PIECES =
    /(\/\*[\s\S]*?(?:\*\/|$))|("(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?)|(@[\w-]+)|(--[\w-]+)|(#[0-9a-fA-F]{3,8}\b|-?\d*\.?\d+(?:%|[a-z]+)?\b)|([{}])|([;:])|([^\s{}:;"'/@#\d-]+|[\s\S])/gi;

function escape(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// A small CSS colourer: enough to tell selectors, properties and values apart.
function highlighted(value: string): string {
    let depth = 0;
    let inValue = false;
    let out = '';

    for (const match of value.matchAll(PIECES)) {
        const [text, comment, string, at, variable, number, brace, mark] = match;
        const safe = escape(text);
        let kind: string | null = null;

        if (comment) kind = 'comment';
        else if (string) kind = 'string';
        else if (at) kind = 'at';
        else if (brace) {
            depth += text === '{' ? 1 : -1;
            depth = Math.max(depth, 0);
            inValue = false;
            kind = 'mark';
        } else if (mark) {
            if (text === ':' && depth > 0) inValue = true;
            if (text === ';') inValue = false;
            kind = 'mark';
        } else if (variable) kind = inValue ? 'value' : 'variable';
        else if (number && (depth === 0 ? false : inValue)) kind = 'number';
        else if (/\s/.test(text)) kind = null;
        else if (depth === 0) kind = 'selector';
        else kind = inValue ? 'value' : 'property';

        out += kind ? `<span class="css-${kind}">${safe}</span>` : safe;
    }

    // A trailing line break needs something after it to take up a line.
    return `${out}\n `;
}

/** v-model → value / onValueChange. */
export default function CssEditor({
    value,
    onValueChange,
    id,
    invalid = false,
    placeholder = '',
    readonly = false,
}: {
    value: string;
    onValueChange?: (value: string) => void;
    id?: string;
    invalid?: boolean;
    placeholder?: string;
    readonly?: boolean;
}) {
    const highlight = useRef<HTMLPreElement>(null);
    const escaped = useRef(false);

    const lines = value.split('\n');
    const lineCount = lines.length;

    // The text box is as big as its text, so the one box around it does all the
    // scrolling and the colours, selection and line numbers can't drift apart.
    const columns = Math.max(0, ...lines.map((line) => line.length + (line.split('\t').length - 1) * 7));

    // The text box shouldn't scroll on its own, but if a wide character nudges
    // it, the colours follow.
    function sync(event: UIEvent<HTMLTextAreaElement>): void {
        const area = event.currentTarget;
        if (highlight.current) {
            highlight.current.scrollTop = area.scrollTop;
            highlight.current.scrollLeft = area.scrollLeft;
        }
    }

    // Tab indents, as in any code editor. Press Esc first to move on with Tab.
    function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
        if (event.key === 'Escape') {
            escaped.current = true;
            return;
        }
        if (event.key !== 'Tab' || escaped.current || event.metaKey || event.ctrlKey || event.altKey) {
            escaped.current = false;
            return;
        }
        event.preventDefault();
        const area = event.currentTarget;
        const { selectionStart: start, selectionEnd: end, value: text } = area;

        if (event.shiftKey) {
            const lineStart = text.lastIndexOf('\n', start - 1) + 1;
            const indent = text.slice(lineStart).match(/^ {1,4}/)?.[0] ?? '';
            if (!indent) return;
            onValueChange?.(text.slice(0, lineStart) + text.slice(lineStart + indent.length));
            requestAnimationFrame(() => area.setSelectionRange(Math.max(lineStart, start - indent.length), Math.max(lineStart, end - indent.length)));
            return;
        }

        onValueChange?.(text.slice(0, start) + '    ' + text.slice(end));
        requestAnimationFrame(() => area.setSelectionRange(start + 4, start + 4));
    }

    return (
        <div
            className={cn(
                'css-editor overflow-hidden rounded-[10px] border bg-(--ds-field) font-ui-mono text-[12.5px]/5 focus-within:outline-2 focus-within:outline-(--ds-ring)',
                invalid ? 'border-(--ds-red)' : 'border-(--ds-border-strong)',
            )}
        >
            <div className="max-h-[624px] overflow-auto overscroll-contain">
                <div className="flex w-max min-w-full">
                    <div
                        aria-hidden="true"
                        className="sticky left-0 z-10 w-11 shrink-0 border-r border-(--ds-divider) bg-(--ds-subtle) py-3 pr-2.5 text-right text-(--ds-text-faint) tabular-nums select-none"
                    >
                        {Array.from({ length: lineCount }, (_, i) => (
                            <div key={i + 1}>{i + 1}</div>
                        ))}
                    </div>
                    <div className="relative grow" style={{ minWidth: `calc(${columns + 2}ch + 1.5rem)` }}>
                        <pre
                            ref={highlight}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 m-0 overflow-hidden p-3 whitespace-pre text-(--ds-text)"
                            dangerouslySetInnerHTML={{ __html: highlighted(value) }}
                        />
                        <textarea
                            id={id}
                            value={value}
                            onChange={(e) => onValueChange?.(e.target.value)}
                            wrap="off"
                            spellCheck="false"
                            autoCapitalize="off"
                            autoComplete="off"
                            aria-invalid={invalid}
                            aria-describedby="css-editor-keys"
                            placeholder={placeholder}
                            readOnly={readonly}
                            rows={Math.max(lineCount, 10)}
                            className="relative block w-full resize-none overflow-hidden bg-transparent p-3 whitespace-pre text-transparent caret-(--ds-text) outline-none selection:bg-[color-mix(in_srgb,var(--ds-accent)_30%,transparent)] selection:text-transparent placeholder:text-(--ds-text-faint)"
                            onScroll={sync}
                            onKeyDown={onKeyDown}
                        />
                    </div>
                </div>
            </div>
            <span id="css-editor-keys" className="sr-only">
                {trans('Tab indents. Press Escape, then Tab, to move on.')}
            </span>
        </div>
    );
}
