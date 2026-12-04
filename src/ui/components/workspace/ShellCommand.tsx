/** resources/js/components/workspace/ShellCommand.vue */
import { Fragment } from 'react';
import { cn } from '@/ui/lib/utils';

type Kind = 'prompt' | 'command' | 'flag' | 'string' | 'operator' | 'text';
type Token = { text: string; kind: Kind; glue?: boolean };

function tokenize(command: string): Token[][] {
    const words = command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    const result: Token[][] = [[{ text: '$', kind: 'prompt' }]];
    let commandNext = true;
    let afterSeparator = false;

    for (const word of words) {
        const line = result[result.length - 1];

        if (afterSeparator && word.startsWith('--')) {
            line.push({ text: '\\', kind: 'operator' });
            result.push([]);
        }

        const current = result[result.length - 1];

        if (word === '|' || word === '&&' || word === ';') {
            current.push({ text: word, kind: 'operator' });
            result.push([]);
            commandNext = true;
            continue;
        }

        if (word === '--') {
            current.push({ text: word, kind: 'operator' });
            afterSeparator = true;
            continue;
        }

        const option = word.match(/^(--?[\w-]+=)(.+)$/);

        if (option) {
            current.push({ text: option[1], kind: 'flag' }, { text: option[2], kind: 'string', glue: true });
            continue;
        }

        if (commandNext || word === 'sudo') {
            current.push({ text: word, kind: 'command' });
            commandNext = word === 'sudo';
            continue;
        }

        current.push({
            text: word,
            kind: word.startsWith('-') ? 'flag' : /^['"]/.test(word) ? 'string' : 'text',
        });
    }

    return result;
}

const colours: Record<Kind, string> = {
    prompt: 'text-(--ds-text-faint) select-none',
    command: 'text-(--ds-blue-strong)',
    flag: 'text-(--ds-text-muted)',
    string: 'text-(--ds-green) break-all',
    operator: 'text-(--ds-text-faint)',
    text: 'text-(--ds-text)',
};

export default function ShellCommand({ command }: { command: string }) {
    const lines = tokenize(command);

    return (
        <code className="block font-ui-mono text-[12.5px]/5.5 whitespace-pre-wrap" aria-label={command}>
            {lines.map((line, index) => (
                <span key={index} className={cn('block', index > 0 && 'pl-6')} aria-hidden="true">
                    {line.map((token, tokenIndex) => (
                        <Fragment key={tokenIndex}>
                            {tokenIndex > 0 && !token.glue ? ' ' : ''}
                            <span className={colours[token.kind]}>{token.text}</span>
                        </Fragment>
                    ))}
                </span>
            ))}
        </code>
    );
}
