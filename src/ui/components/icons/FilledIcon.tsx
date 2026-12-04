/** resources/js/components/icons/FilledIcon.vue */
import type { HTMLAttributes } from 'react';
import { cn } from '@/ui/lib/utils';
import { filledIcons } from './filledIcons';
import type { FilledIconName } from './filledIcons';

type Props = Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'dangerouslySetInnerHTML'> & {
    name: FilledIconName;
    size?: number;
};

export default function FilledIcon({ name, size = 16, className, style, ...rest }: Props) {
    const svg = filledIcons[name] ?? '';

    return (
        <span
            {...rest}
            className={cn('inline-flex shrink-0 [&>svg]:size-full', className)}
            style={{ width: `${size}px`, height: `${size}px`, ...style }}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}
