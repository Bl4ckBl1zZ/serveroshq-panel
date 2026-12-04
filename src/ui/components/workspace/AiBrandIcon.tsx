/** resources/js/components/workspace/AiBrandIcon.vue */
import type { SVGProps } from 'react';
import { AI_BRANDS } from '@/ui/lib/aiBrands';
import type { AiBrand, AiBrandMark } from '@/ui/lib/aiBrands';

type Props = Omit<SVGProps<SVGSVGElement>, 'children'> & { brand: AiBrand; label?: boolean };

export default function AiBrandIcon({ brand, label, ...attrs }: Props) {
    const mark: AiBrandMark = AI_BRANDS[brand];

    return (
        <svg
            {...attrs}
            viewBox={mark.viewBox}
            fill="currentColor"
            xmlns="http://www.w3.org/2000/svg"
            role={label ? 'img' : undefined}
            aria-label={label ? mark.title : undefined}
            aria-hidden={label ? undefined : 'true'}
        >
            {mark.paths.map((path, i) => (
                <path key={i} d={path.d} fill={path.fill} fillRule={path.rule} clipRule={path.rule} />
            ))}
        </svg>
    );
}
