import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import dusk from "./dusk.svg?url";

type Context = CanvasRenderingContext2D;

function planet(w: number, h: number) {
    const radius = Math.min(Math.max(420, h * 1.28), w * .59);
    return { radius, y: radius + h * .215 };
}

function glow(ctx: Context, x: number, y: number, width: number, height: number, color: string) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(width, height);
    const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    light.addColorStop(0, color);
    light.addColorStop(1, color.slice(0, 7) + "00");
    ctx.fillStyle = light;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
}

// 天幕和行星只在尺寸变化时绘制，轨道和星光在独立透明层上运动。
function sky(ctx: Context, w: number, h: number, bottom: number) {
    ctx.fillStyle = "#060914";
    ctx.fillRect(0, 0, w, bottom);
    const x = w / 2;
    const { radius, y } = planet(w, h);
    glow(ctx, x - radius * .85, h * .87, w * .56, h * .93, "#245cdfbc");
    glow(ctx, x + radius * .85, h * .8, w * .55, h * .88, "#a0446499");
    glow(ctx, x, h * .72, radius * 1.45, h * .84, "#7248d695");
    const halo = ctx.createRadialGradient(x, y, 0, x, y, radius * 1.35);
    for (const [at, color] of [
        [0, "#030716"], [.86, "#080c20"], [.96, "#131837"], [.99, "#413b6c"],
        [.998, "#c8b8fd"], [1, "#fff5eb"], [1.005, "#ada3ffb0"], [1.04, "#7264fc54"], [1.35, "#312f9200"],
    ] as const) halo.addColorStop(at / 1.35, color);
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, bottom);
    const shade = ctx.createLinearGradient(0, h * .64, 0, bottom);
    shade.addColorStop(0, "#06091400");
    shade.addColorStop(1, "#060914");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, bottom);
}

function orbit(ctx: Context, w: number, h: number, time: number) {
    const x = w / 2;
    const { radius: r, y: center } = planet(w, h);
    const angle = -.83 + .12 * Math.sin(time * .32);
    const sx = x + r * Math.cos(angle);
    const sy = center + r * Math.sin(angle);
    glow(ctx, sx, sy, 110, 96, "#ff946866");
    glow(ctx, sx, sy, 68, 1.6, "#fff4cebd");
    glow(ctx, sx, sy, 16, 16, "#ffca87bc");
    glow(ctx, sx, sy, 4, 4, "#fffaf0");

    ctx.save();
    ctx.translate(x, h * .9);
    ctx.globalCompositeOperation = "lighter";
    const span = x * 1.15;
    const rise = Math.min(h * .58, x * .52 - 52);
    const tilt = rise * (.05 + .115 * Math.cos(time * .43));
    const tint = ctx.createLinearGradient(-x, 0, x, 0);
    for (const [at, color] of [
        [0, "#477bff"], [.14, "#63edff"], [.33, "#647cff"], [.5, "#a888eb"],
        [.68, "#ff82ad"], [.86, "#ffd6a1"], [1, "#ff7547"],
    ] as const) tint.addColorStop(at, color);
    ctx.strokeStyle = tint;
    ctx.lineCap = "round";

    // 两段三次曲线在画面中心共用切线，光点与光带使用同一组控制点。
    const wing = (phase: number) => ({
        bend: -rise * (.44 + .34 * Math.sin(phase)),
        end: -rise * (1 + .37 * Math.cos(phase)),
        fan: rise * (.45 + .33 * Math.sin(phase + 1)),
    });
    const left = wing(time * .48 - 1.35);
    const right = wing(time * .48 + .7);
    function ribbon(d: number, width: number, opacity: number) {
        const y = d * 7;
        ctx.globalAlpha = opacity;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(-span, left.end + d * rise);
        ctx.bezierCurveTo(-span * 2 / 3, left.bend - d * left.fan, -span / 3, y - tilt, 0, y);
        ctx.bezierCurveTo(span / 3, y + tilt, span * 2 / 3, right.bend - d * right.fan, span, right.end + d * rise);
        ctx.stroke();
    }
    for (let i = 1; i <= 14; i++) ribbon(0, i * i * .65, .072 / Math.sqrt(i));
    for (let i = -30; i <= 30; i++) {
        const offset = i / 30;
        ribbon(offset * Math.abs(offset), .72, .21 - .16 * Math.abs(offset));
    }
    ribbon(0, 1.2, .86);
    for (const side of [-1, 1]) {
        const { bend, end } = side < 0 ? left : right;
        for (let i = 0; i < 7; i++) {
            const u = (time * (.068 + i * .006) + i * .618 + side * .21 + 1) % 1;
            const v = 1 - u;
            const y = 3 * v * v * u * tilt * side + 3 * v * u * u * bend + u ** 3 * end;
            ctx.globalAlpha = Math.sin(u * Math.PI);
            glow(ctx, u * span * side, y, 38, 12, side < 0 ? "#398fff79" : "#ff805779");
            glow(ctx, u * span * side, y, 4, 3, side < 0 ? "#a3ffff" : "#fff5c9");
        }
    }
    ctx.restore();
}

export function Eclipse() {
    const layer = useRef<HTMLDivElement>(null);
    const elapsed = useRef(0);
    const [fallback, setFallback] = useState(false);
    const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    useEffect(() => {
        const root = layer.current;
        if (!root) return;
        const [base, motion] = root.querySelectorAll("canvas");
        const background = base.getContext("2d");
        const ctx = motion.getContext("2d");
        if (!background || !ctx) {
            setFallback(true);
            return;
        }
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
        let visible = false;
        let frame = 0;
        let last = 0;
        let w = 0, h = 0, bottom = 0;
        const paint = (now: number) => {
            if (!w || !h) return;
            if (last) elapsed.current += (now - last) / 1000;
            last = now;
            const t = elapsed.current;
            ctx.clearRect(0, 0, w, bottom);
            ctx.fillStyle = "#e2eeff";
            for (let i = 1; i < w * .34; i++) {
                const x = ((i * .618034 + t * .001 * (i % 3 + 1)) % 1) * w;
                const y = ((i * i * .1031) % 1) * h;
                const size = i % 17 === 0 ? 1.8 : .85;
                ctx.globalAlpha = (.42 + .34 * Math.sin(t * 1.3 + i)) * Math.min(1, Math.abs(x / w - .5) * 3);
                ctx.fillRect(x, y, size, size);
            }
            ctx.globalAlpha = 1;
            orbit(ctx, w, h, t);
            if (visible && !paused && !document.hidden) frame = requestAnimationFrame(paint);
        };
        function restart() {
            cancelAnimationFrame(frame);
            last = 0;
            paint(performance.now());
        }
        const size = new ResizeObserver(() => {
            w = root.clientWidth;
            h = root.clientHeight;
            bottom = base.clientHeight;
            if (!w || !h || !bottom) return;
            const scale = window.devicePixelRatio;
            for (const canvas of [base, motion]) {
                canvas.width = w * scale;
                canvas.height = bottom * scale;
                canvas.getContext("2d")!.scale(scale, scale);
            }
            sky(background, w, h, bottom);
            restart();
        });
        const view = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; restart(); });
        size.observe(root);
        view.observe(root);
        const preference = () => setPaused(reduce.matches);
        reduce.addEventListener("change", preference);
        document.addEventListener("visibilitychange", restart);
        return () => {
            cancelAnimationFrame(frame);
            size.disconnect();
            view.disconnect();
            reduce.removeEventListener("change", preference);
            document.removeEventListener("visibilitychange", restart);
        };
    }, [paused]);
    if (fallback) return <img alt="" src={dusk} className="absolute inset-0 -z-20 size-full object-cover brightness-50" />;
    const label = paused ? "播放背景动画" : "暂停背景动画";
    return <>
        <div ref={layer} aria-hidden className="pointer-events-none absolute inset-0 -z-20">
            <canvas className="absolute inset-x-0 top-0 w-full" style={{ height: "calc(100% + 200px)" }} />
            <canvas className="absolute inset-x-0 top-0 w-full" style={{ height: "calc(100% + 200px)" }} />
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label}
            className="absolute right-4 bottom-3 z-10 rounded-full bg-black/20 text-white/75 hover:bg-black/40 hover:text-white sm:right-6"
            onClick={() => setPaused(!paused)}>{paused ? <Play /> : <Pause />}</Button>
    </>;
}
