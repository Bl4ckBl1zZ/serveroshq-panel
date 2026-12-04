/** resources/js/components/code/CodeLines.vue */
import { yamlParts } from '@/ui/components/code/yaml';
import type { YamlTone } from '@/ui/components/code/yaml';

const tones: Record<YamlTone, string> = {
    comment: 'text-fg-faint',
    key: 'text-fg-tertiary',
    value: 'text-fg-primary',
    ref: 'text-[#3d5ee0] dark:text-[#87a3ff]',
};

export default function CodeLines({ lines, start = 1 }: { lines: string[]; start?: number }) {
    const rows = lines.map((line, index) => ({
        no: start + index,
        parts: yamlParts(line),
    }));

    return (
        <div className="flex min-w-max flex-col py-2.5 font-ui-mono">
            {rows.map((row) => (
                <div key={row.no} className="flex h-5 items-center pr-4">
                    <span className="flex w-12 shrink-0 justify-end pr-4 text-[11px]/4 text-fg-faint select-none" aria-hidden="true">
                        {row.no}
                    </span>
                    <span className="flex text-[12px]/4 whitespace-pre">
                        {row.parts.map((part, index) => (
                            <span key={index} className={tones[part.tone]}>
                                {part.text}
                            </span>
                        ))}
                    </span>
                </div>
            ))}
        </div>
    );
}
