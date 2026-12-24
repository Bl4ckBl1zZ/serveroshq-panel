/** resources/js/components/icons/ReIcon.vue */
import type { HTMLAttributes } from 'react';
import { cn } from '@/ui/lib/utils';
import { reicons } from './reicons';
import type { ReiconName } from './reicons';

type Props = Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'dangerouslySetInnerHTML'> & {
    name: ReiconName;
    size?: number;
};

export default function ReIcon({ name, size = 18, className, style, ...rest }: Props) {
    return (
        <span
            {...rest}
            className={cn('inline-flex shrink-0 [&>svg]:size-full', className)}
            style={{ width: `${size}px`, height: `${size}px`, ...style }}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: reicons[name] ?? '' }}
        />
    );
}
