/** resources/js/components/icons/FilledIcon.vue */
import type { HTMLAttributes } from 'react';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { cn } from '@/ui/lib/utils';
import { filledIcons } from './filledIcons';
import type { FilledIconName } from './filledIcons';
import { filledToReicon, reicons } from './reicons';

type Props = Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'dangerouslySetInnerHTML'> & {
    name: FilledIconName;
    size?: number;
};

export default function FilledIcon({ name, size = 16, className, style, ...rest }: Props) {
    const { isNew } = useDashboardDesign();

    // The new dashboard draws the matching Reicon. Those sit in a padded 24px box, so they're
    // scaled up a little to look the same size as the panel's own.
    const match = isNew ? filledToReicon[name] : undefined;
    const reicon = match ? reicons[match] : null;
    const svg = reicon ?? filledIcons[name] ?? '';

    return (
        <span
            {...rest}
            className={cn('inline-flex shrink-0 [&>svg]:size-full', reicon && '[&>svg]:scale-[1.14]', className)}
            style={{ width: `${size}px`, height: `${size}px`, ...style }}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}
