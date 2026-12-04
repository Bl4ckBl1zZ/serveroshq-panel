/** resources/js/components/fixes/FixShockwave.vue */
import { accentPair, createShader, playSweep } from 'glimm';
import type { ShaderController } from 'glimm';
import { useEffect, useImperativeHandle, useRef } from 'react';
import type { Ref } from 'react';

export type FixShockwaveHandle = {
    play: (x: number, y: number) => { peak: Promise<void>; done: Promise<void> };
};

const DURATION = 1600;
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const palette = accentPair('#00E5D6', '#C2FF3D');

export default function FixShockwave({ target, ref }: { target?: HTMLElement | null; ref?: Ref<FixShockwaveHandle> }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const ring = useRef<HTMLSpanElement>(null);
    const haze = useRef<HTMLDivElement>(null);
    const shader = useRef<ShaderController | null>(null);
    const reduced = useRef(false);

    useEffect(() => {
        reduced.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!canvas.current || reduced.current) return;
        shader.current = createShader({
            canvas: canvas.current,
            palette,
            direction: 'ttb',
            bandTight: 11,
            swellAmount: 0.5,
            waveAmount: 0.6,
            rippleAmount: 0.4,
        });

        return () => {
            shader.current?.destroy();
            shader.current = null;
        };
    }, []);

    useImperativeHandle(ref, () => ({
        play(x: number, y: number) {
            if (reduced.current) {
                return { peak: Promise.resolve(), done: Promise.resolve() };
            }

            const animations: Animation[] = [];
            if (ring.current) {
                ring.current.style.left = `${x}px`;
                ring.current.style.top = `${y}px`;
                animations.push(
                    ring.current.animate(
                        [
                            { transform: 'translate(-50%, -50%) scale(0.02)', opacity: 0 },
                            { transform: 'translate(-50%, -50%) scale(0.12)', opacity: 1, offset: 0.08 },
                            { transform: 'translate(-50%, -50%) scale(1)', opacity: 0 },
                        ],
                        { duration: DURATION, easing: EASE_OUT, fill: 'both' },
                    ),
                );
            }
            if (haze.current) {
                animations.push(haze.current.animate([{ opacity: 0 }, { opacity: 1, offset: 0.28 }, { opacity: 0 }], { duration: DURATION, easing: 'ease-in-out', fill: 'both' }));
            }
            if (target) {
                animations.push(
                    target.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.988)', offset: 0.3 }, { transform: 'scale(1)' }], {
                        duration: DURATION,
                        easing: 'cubic-bezier(0.45, 0, 0.2, 1)',
                    }),
                );
            }

            const sweep = shader.current
                ? playSweep(shader.current, {
                      sweepMs: 1500,
                      outroMs: 500,
                      midpoint: 0.4,
                      palette,
                      direction: 'ttb',
                      easing: 'easeInOutCubic',
                      brightness: 0.6,
                      peakAlpha: 0.5,
                      bandTight: 11,
                      waveAmount: 0.6,
                  })
                : null;

            const settled = Promise.all([...animations.map((a) => a.finished.catch(() => undefined)), sweep?.done ?? Promise.resolve()]).then(() => {
                for (const a of animations) a.cancel();
            });

            return {
                peak: sweep?.midpoint ?? new Promise<void>((resolve) => setTimeout(resolve, DURATION * 0.4)),
                done: settled,
            };
        },
    }));

    return (
        <div className="fix-shockwave pointer-events-none absolute inset-0 z-20 overflow-hidden" aria-hidden="true">
            <div ref={haze} className="fix-haze" />
            <canvas ref={canvas} className="relative size-full" />
            <span ref={ring} className="fix-ring" />
        </div>
    );
}
