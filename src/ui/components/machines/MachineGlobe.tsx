/** resources/js/components/machines/MachineGlobe.vue */
import { useEffect, useRef, useState } from 'react';
import { isLand } from '@/ui/components/machines/landMask';
import { useIsDark } from '@/ui/composables/useAppearance';

const RADIUS = 125;
const CENTER_Y = 144;
const RING = 147;
const STEP = 1.5;
const TILT = 64.5;

function projector(lat: number, lon: number, width: number) {
    const phi0 = (Math.max(-85, Math.min(85, lat - TILT)) * Math.PI) / 180;
    const lam0 = (lon * Math.PI) / 180;

    return (latDeg: number, lonDeg: number) => {
        const phi = (latDeg * Math.PI) / 180;
        const lam = (lonDeg * Math.PI) / 180 - lam0;
        const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam);

        return {
            x: width / 2 + RADIUS * Math.cos(phi) * Math.sin(lam),
            y: CENTER_Y - RADIUS * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam)),
            front: cosc,
        };
    };
}

export default function MachineGlobe({ lat, lon, label }: { lat: number; lon: number; label: string }) {
    const stage = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const isDark = useIsDark();
    const [size, setSize] = useState({ width: 0, height: 0 });
    const { width, height } = size;

    useEffect(() => {
        const el = stage.current;
        function measure(): void {
            setSize({ width: stage.current?.clientWidth ?? 0, height: stage.current?.clientHeight ?? 0 });
        }
        measure();
        if (!el || !('ResizeObserver' in window)) return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);

        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const el = canvas.current;
        const ctx = el?.getContext('2d');
        if (!el || !ctx || !width || !height) return;
        const project = projector(lat, lon, width);

        const dpr = window.devicePixelRatio || 1;
        el.width = Math.round(width * dpr);
        el.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const cx = width / 2;
        const dot = isDark ? '160,160,160' : '90,90,90';

        for (let la = -90 + STEP / 2; la < 90; la += STEP) {
            for (let lo = -180 + STEP / 2; lo < 180; lo += STEP) {
                const p = project(la, lo);
                if (p.front <= 0.02 || p.y > height + 2 || p.y < -2) continue;
                if (!isLand(la, lo)) continue;
                const alpha = 0.35 + 0.6 * p.front;
                ctx.fillStyle = `rgba(${dot},${alpha.toFixed(3)})`;
                const r = 0.55 + 0.45 * p.front;
                ctx.beginPath();
                ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        const ring = ctx.createLinearGradient(cx - RING, 0, cx + RING, 0);
        const edge = isDark ? '255,255,255' : '0,0,0';
        ring.addColorStop(0, `rgba(${edge},0.12)`);
        ring.addColorStop(0.5, `rgba(${edge},0.45)`);
        ring.addColorStop(1, `rgba(${edge},0.12)`);
        ctx.strokeStyle = ring;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(cx, CENTER_Y + 5, RING, Math.PI * 1.22, Math.PI * 1.78);
        ctx.stroke();
    }, [lat, lon, isDark, width, height]);

    const pin = width ? projector(lat, lon, width)(lat, lon) : null;

    return (
        <div ref={stage} className="relative size-full overflow-hidden" aria-hidden="true">
            <canvas ref={canvas} className="absolute inset-0 size-full" />
            {pin && pin.front > 0 ? (
                <span
                    className="absolute flex h-3.5 -translate-1/2 items-center gap-[3px] rounded-full border-[0.55px] border-white/30 bg-linear-to-b from-[#0e1213] from-45% to-[#0e1213]/90 px-[5px] shadow-[0_2.7px_12px_0_rgb(0_0_0/0.25),inset_0_1.1px_6.6px_0_rgb(255_255_255/0.1)]"
                    style={{ left: `${pin.x}px`, top: `${pin.y}px` }}
                >
                    <span className="size-[4.8px] shrink-0 rounded-full bg-[radial-gradient(circle,rgb(255_255_255/0.9),#3ec46d)]" />
                    <span className="font-ui text-[7.5px]/[1.5] font-medium whitespace-nowrap text-white">{label}</span>
                </span>
            ) : null}
        </div>
    );
}
