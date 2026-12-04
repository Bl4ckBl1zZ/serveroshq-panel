/* eslint-disable @next/next/no-img-element -- a fixed-size decorative SVG, as in the Vue component */
import { cn } from '@/ui/lib/utils';

export type EmptyArtKind = 'art' | 'drop' | 'drop-blue' | 'project-graph' | 'project-graph-blue' | 'upload';

const art = {
    art: { src: '/images/dash/empty-art.svg', width: 468, height: 228 },
    drop: { src: '/images/dash/empty-drop.svg', width: 317, height: 173 },
    'drop-blue': { src: '/images/dash/empty-drop-blue.svg', width: 317, height: 173 },
    'project-graph': { src: '/images/dash/empty-project-graph.svg', width: 424, height: 170 },
    'project-graph-blue': { src: '/images/dash/empty-project-graph-blue.svg', width: 424, height: 170 },
    upload: { src: '/images/dash/empty-upload.png', width: 600, height: 260 },
} as const;

export default function EmptyArt({ kind = 'art', className }: { kind?: EmptyArtKind; className?: string }) {
    const current = art[kind];

    return (
        <img
            src={current.src}
            alt=""
            width={current.width}
            height={current.height}
            className={cn('pointer-events-none max-w-none shrink-0 select-none', className)}
            draggable="false"
        />
    );
}
