/** resources/js/components/services/TreeGuide.vue */

/**
 * One column of a row's tree lines. `start` drops from an open group's icon,
 * `middle` and `last` join a row to its group, `pass` carries an outer group's
 * line past a row of a group inside it. `depth` picks the column.
 */
export type Guide = 'pass' | 'none' | 'middle' | 'last';

/** How far each level of a group sits in from the one around it. */
export const TREE_STEP = 53;

export default function TreeGuide({ kind, depth = 0, height = 51.5 }: { kind: 'start' | Guide; depth?: number; height?: number }) {
    if (kind === 'none') return null;

    const left = 50.5 + TREE_STEP * depth;
    const className = 'pointer-events-none absolute text-[#d4d4d4] dark:text-[#424242]';
    const middle = Math.round(height / 2) + 0.5;
    const tall = height + 1.5;

    if (kind === 'start') {
        return (
            <svg width="1" height="12" viewBox="0 0 1 12" fill="none" className={className} style={{ top: height - 11, left }} aria-hidden="true">
                <path d="M0.5 0.5V11.5" stroke="currentColor" strokeLinecap="round" />
            </svg>
        );
    }
    if (kind === 'pass') {
        return (
            <svg width="1" height={tall} viewBox={`0 0 1 ${tall}`} fill="none" className={className} style={{ top: -0.5, left }} aria-hidden="true">
                <path d={`M0.5 0.5V${tall - 0.5}`} stroke="currentColor" strokeLinecap="round" />
            </svg>
        );
    }
    if (kind === 'middle') {
        return (
            <svg width="15" height={tall} viewBox={`0 0 15 ${tall}`} fill="none" className={className} style={{ top: -0.5, left }} aria-hidden="true">
                <path d={`M0.5 0.5V${tall - 0.5}M0.5 ${middle}H14.5`} stroke="currentColor" strokeLinecap="round" />
            </svg>
        );
    }

    return (
        <svg width="15" height={middle + 0.5} viewBox={`0 0 15 ${middle + 0.5}`} fill="none" className={className} style={{ top: -0.5, left }} aria-hidden="true">
            <path d={`M0.5 0.5V${middle - 6}C0.5 ${middle - 2} 2.5 ${middle} 6.5 ${middle}H14.5`} stroke="currentColor" strokeLinecap="round" />
        </svg>
    );
}

/** A row's tree lines, one column per level it sits in. */
export function TreeGuides({ guides, height }: { guides: Guide[]; height?: number }) {
    return (
        <>
            {guides.map((kind, depth) => (
                <TreeGuide key={depth} kind={kind} depth={depth} height={height} />
            ))}
        </>
    );
}
