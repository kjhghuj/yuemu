import { useEffect, useRef, useState } from "react";
import { useSiteStore } from "@infinite-canvas/yumu-client";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import poster from "./dawn.webp";
import compactPoster from "./dawn-compact.webp";

type Context = CanvasRenderingContext2D;
const tau = Math.PI * 2;
const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
const dawn = new URL("./dawn.mp4", import.meta.url).href;
const compactDawn = new URL("./dawn-compact.mp4", import.meta.url).href;

function glow(ctx: Context, x: number, y: number, radius: number, color: string) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, color);
    light.addColorStop(1, "transparent");
    ctx.fillStyle = light;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function planetBounds(w: number, h: number) {
    return {
        x: w * (w < 640 ? 0.97 : w < 1024 ? 0.92 : 0.84),
        y: h * (w < 640 ? 0.22 : 0.33),
        radius: Math.min(w * 0.13, h * 0.19),
    };
}

function planet(ctx: Context, w: number, h: number) {
    const { x, y, radius } = planetBounds(w, h);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.34);
    glow(ctx, 0, 0, radius * 1.65, "#9173ff99");

    // 同一组椭圆分前后两半绘制，让行星遮住远侧的星环。
    const rings = (start: number) => {
        for (let i = 0; i < 110; i++) {
            const size = radius * (1.38 + i * 0.011 + (i > 68 ? 0.08 : 0));
            ctx.beginPath();
            ctx.ellipse(0, 0, size, size * 0.17, 0, start, start + Math.PI);
            ctx.lineWidth = radius * 0.002 + Math.random() * 0.7;
            ctx.strokeStyle = i % 3 ? "#cca7ff" : "#fff2f8";
            ctx.globalAlpha = Math.random() * (i > 68 ? 0.16 : 0.45);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
    };
    rings(Math.PI);
    const surface = ctx.createRadialGradient(radius * 0.39, -radius * 0.32, 0, 0, 0, radius);
    surface.addColorStop(0, "#0c102e");
    surface.addColorStop(0.65, "#201a4c");
    surface.addColorStop(0.93, "#5b428f");
    surface.addColorStop(1, "#ebbaff");
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, tau);
    ctx.fillStyle = surface;
    ctx.fill();
    ctx.save();
    ctx.clip();
    glow(ctx, -radius * 0.78, radius * 0.66, radius * 1.52, "#ffc0ceee");
    glow(ctx, radius * 0.7, -radius * 0.53, radius * 1.54, "#080e2bfc");
    for (let i = 0; i < 180; i++) {
        const latitude = (Math.random() - 0.5) * 2;
        ctx.beginPath();
        ctx.ellipse(0, latitude * radius, radius * 1.03, radius * 0.16, 0, 0, Math.PI);
        ctx.strokeStyle = i % 2 ? "#fdb1ed09" : "#10072b0c";
        ctx.lineWidth = Math.random() * 2;
        ctx.stroke();
    }
    ctx.restore();
    rings(0);
    ctx.restore();
}

// 叠加不同尺度的噪声形成云气。星云在画面两侧升起，中央留给标题。
function createNebula() {
    const w = 720, h = 280;
    const cloud = document.createElement("canvas");
    cloud.width = w;
    cloud.height = h;
    const layer = cloud.getContext("2d")!;
    const map = layer.createImageData(w, h);
    const grid = Float32Array.from({ length: 256 * 256 }, () => Math.random() - 0.5);
    const noise = (x: number, y: number) => {
        const ix = Math.floor(x), iy = Math.floor(y);
        const dx = x - ix, dy = y - iy;
        const a = (iy & 255) * 256, b = ((iy + 1) & 255) * 256;
        const left = ix & 255, right = (ix + 1) & 255;
        return (grid[a + left] * (1 - dx) + grid[a + right] * dx) * (1 - dy)
            + (grid[b + left] * (1 - dx) + grid[b + right] * dx) * dy;
    };
    for (let x = 0; x < w; x++) {
        const u = x / w * 2 - 1;
        const center = h * (0.62 - 0.39 * u * u + 0.11 * u);
        for (let y = 0; y < h; y++) {
            const v = (y - center) / h;
            if (Math.abs(v) > 0.46) continue;
            let mist = 0;
            for (let i = 1; i <= 32; i *= 2) {
                mist += noise((x / 73 + mist * 0.35) * i, (v * 5 + mist * 0.4) * i) / Math.sqrt(i);
            }
            const alpha = (0.56 + mist) ** 2 / (1 + ((v + mist * 0.14) * 9) ** 2);
            const offset = (y * w + x) * 4;
            map.data[offset] = 232 + u * 135;
            map.data[offset + 1] = 137 + mist * 60;
            map.data[offset + 2] = 255;
            map.data[offset + 3] = alpha * 155;
        }
    }
    layer.putImageData(map, 0, 0);
    return cloud;
}

// 星云、远山和行星只在画幅变化时重绘，逐帧只更新上层的星光。
function paintSky(ctx: Context, w: number, h: number, nebula: HTMLCanvasElement) {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#050717");
    sky.addColorStop(0.38, "#100f36");
    sky.addColorStop(0.57, "#44367b");
    sky.addColorStop(0.68, "#eb8595");
    sky.addColorStop(1, "#18142e");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    glow(ctx, 0, h * 0.46, h * 0.96, "#1641a7a0");
    glow(ctx, w, h * 0.51, h * 0.8, "#913abc92");
    glow(ctx, w * 0.5, h * 0.69, h * 0.17, "#ffca8aec");
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(nebula, 0, 0, w, h);
    ctx.fillStyle = "#ebf5ff";
    for (let i = 0; i < w * 2; i++) {
        ctx.globalAlpha = Math.random() ** 2 * 0.82;
        const size = Math.random() ** 3 * 1.25 + 0.4;
        ctx.fillRect(Math.random() * w, Math.random() * h * 0.75, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    planet(ctx, w, h);
    glow(ctx, w * 0.5, h * 0.34, Math.min(w * 0.6, h * 0.58), "#0a0a2ac4");

    for (let layer = 0; layer < 4; layer++) {
        ctx.beginPath();
        ctx.moveTo(0, h);
        let ridge = 0;
        for (let x = 0; x <= w; x++) {
            const u = x / w;
            ridge = ridge * 0.994 + Math.random() * 3 - 1.5;
            const slope = Math.abs(u - 0.5) * (0.49 + 0.06 * Math.sin(u * 23 + layer));
            ctx.lineTo(x, h * (0.675 + layer * 0.065 - slope) + ridge + 9 * Math.sin(x * 0.022 + layer * 8));
        }
        ctx.lineTo(w, h);
        ctx.fillStyle = ["#31275a86", "#15153cc2", "#10122ee8", "#090b1e"][layer];
        ctx.fill();
    }
}

function createStar() {
    const star = document.createElement("canvas");
    star.width = star.height = 64;
    const ctx = star.getContext("2d")!;
    glow(ctx, 32, 32, 32, "#9dbeff55");
    glow(ctx, 32, 32, 10, "#91c4ffaa");
    ctx.fillStyle = "#fff";
    ctx.fillRect(20, 31, 24, 2);
    ctx.fillRect(31, 20, 2, 24);
    ctx.beginPath();
    ctx.arc(32, 32, 3, 0, tau);
    ctx.fill();
    return star;
}

const meteors = [
    [0.45, 0.08, 0.14], [1.02, 0.22, 0.38], [0.28, 0.15, 0.75],
    [0.84, 0.02, 0.63], [0.55, 0.31, 0.85], [0.7, 0.11, 0.05],
];

function paintLight(ctx: Context, w: number, h: number, time: number, sprite: HTMLCanvasElement) {
    const star = (x: number, y: number, size: number) => ctx.drawImage(sprite, x - size, y - size, size * 2, size * 2);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    const planet = planetBounds(w, h);
    for (let i = 1; i < w / 28; i++) {
        const x = (i * 0.618 % 1) * w;
        const y = (i * 0.423 % 1) * h * 0.62;
        if (Math.hypot(x - planet.x, y - planet.y) < planet.radius) continue;
        ctx.globalAlpha = 0.55 + 0.45 * Math.sin(time * 1.6 + i * 42);
        star(x, y, i % 7 === 0 ? 16 : 7);
    }
    for (const [i, [startX, startY, phase]] of meteors.entries()) {
        const progress = (time / (4 + i * 0.45) + phase) % 1 * 2.5;
        if (progress > 1) continue;
        const angle = 0.42 + 0.032 * i;
        const distance = Math.min(w * 0.8, h * 1.18) * progress;
        const length = Math.min(210, w * 0.28) * (1 - i * 0.09);
        ctx.globalAlpha = Math.sin(progress * Math.PI) ** 2;
        ctx.save();
        ctx.translate(startX * w, startY * h);
        ctx.rotate(-angle);
        ctx.translate(-distance, 0);
        const tail = ctx.createLinearGradient(0, 0, length, 0);
        tail.addColorStop(0, "#ffffff");
        tail.addColorStop(0.12, "#b4dfff");
        tail.addColorStop(1, "#9479ff00");
        ctx.fillStyle = tail;
        ctx.beginPath();
        ctx.moveTo(0, -1);
        ctx.lineTo(length, 0);
        ctx.lineTo(0, 1);
        ctx.fill();
        star(0, 0, 21);
        ctx.globalAlpha *= 0.12;
        ctx.strokeStyle = tail;
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.restore();
    }
    // 亮点沿近侧星环运行，尾迹随透视变化。
    ctx.save();
    ctx.translate(planet.x, planet.y);
    ctx.rotate(-0.34);
    for (let i = 0; i < 3; i++) {
        const angle = (time / (6 + i * 3) + i * 0.29) % 1 * Math.PI;
        const orbit = planet.radius * (1.56 + 0.37 * i);
        ctx.globalAlpha = Math.sin(angle);
        ctx.strokeStyle = "#f4d4ffbf";
        ctx.beginPath();
        ctx.ellipse(0, 0, orbit, orbit * 0.17, 0, Math.max(0, angle - 0.3), angle);
        ctx.stroke();
        star(orbit * Math.cos(angle), orbit * 0.17 * Math.sin(angle), 25 - i * 5);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
}

function SkyAnimation({ playing }: { playing: boolean }) {
    const scene = useRef<HTMLDivElement>(null);
    const backdrop = useRef<HTMLCanvasElement>(null);
    const light = useRef<HTMLCanvasElement>(null);
    const star = useRef<HTMLCanvasElement>(null);
    const elapsed = useRef(0);
    useEffect(() => {
        const sky = backdrop.current!;
        const layer = light.current!;
        const base = sky.getContext("2d"), stars = layer.getContext("2d");
        if (!base || !stars) return;
        const sprite = createStar();
        star.current = sprite;
        let nebula: HTMLCanvasElement;
        const resize = new ResizeObserver(([{ contentRect: { width, height } }]) => {
            const scale = window.devicePixelRatio;
            sky.width = layer.width = width * scale;
            sky.height = height * scale;
            layer.height = layer.clientHeight * scale;
            base.scale(scale, scale);
            stars.scale(scale, scale);
            nebula ??= createNebula();
            paintSky(base, width, height, nebula);
            paintLight(stars, width, height, elapsed.current, sprite);
        });
        resize.observe(sky);
        return () => resize.disconnect();
    }, []);
    useEffect(() => {
        const sky = backdrop.current!;
        const view = scene.current!;
        const ctx = light.current!.getContext("2d");
        const sprite = star.current;
        if (!ctx || !sprite || !playing) return;
        const pan = (event: PointerEvent) => {
            if (event.pointerType !== "mouse") return;
            const x = (0.5 - event.clientX / window.innerWidth) * 18;
            const y = (0.5 - event.clientY / window.innerHeight) * 12;
            view.style.transform = `translate3d(${x}px,${y}px,0)`;
        };
        window.addEventListener("pointermove", pan);
        let last = performance.now();
        const frame = (now: number) => {
            elapsed.current += (now - last) / 1000;
            last = now;
            paintLight(ctx, sky.clientWidth, sky.clientHeight, elapsed.current, sprite);
            animation = requestAnimationFrame(frame);
        };
        let animation = requestAnimationFrame(frame);
        return () => {
            window.removeEventListener("pointermove", pan);
            cancelAnimationFrame(animation);
        };
    }, [playing]);
    return <div ref={scene} className="absolute -inset-2.5 motion-safe:transition-transform motion-safe:duration-700 motion-safe:ease-out">
        <canvas ref={backdrop} className="absolute inset-0 size-full" />
        <canvas ref={light} className="absolute inset-x-0 top-0 h-[68%] w-full" />
    </div>;
}

export function Sky() {
    const settings = useSiteStore(state => state.settings);
    const compact = useCompactLayout();
    const container = useRef<HTMLDivElement>(null);
    const player = useRef<HTMLVideoElement>(null);
    const [visible, setVisible] = useState(false);
    const [reduced, setReduced] = useState(motion.matches);
    const [failed, setFailed] = useState<string>();
    const animated = settings?.home_background === "animation";
    const cover = compact ? compactPoster : poster;
    const movie = compact ? compactDawn : dawn;
    const src = settings && !animated && !reduced && failed !== movie ? movie : undefined;
    const framing = "size-full object-cover object-[55%_35%] lg:object-[55%_22%]";

    useEffect(() => {
        let inView = false;
        const syncVisibility = () => setVisible(inView && !document.hidden);
        const syncMotion = () => setReduced(motion.matches);
        const observer = new IntersectionObserver(([entry]) => {
            inView = entry.isIntersecting;
            syncVisibility();
        });
        observer.observe(container.current!);
        document.addEventListener("visibilitychange", syncVisibility);
        motion.addEventListener("change", syncMotion);
        return () => {
            observer.disconnect();
            document.removeEventListener("visibilitychange", syncVisibility);
            motion.removeEventListener("change", syncMotion);
        };
    }, []);

    useEffect(() => {
        const video = player.current;
        if (!video || !visible) return;
        void video.play().catch(error => {
            if (video === player.current && error.name !== "AbortError") setFailed(src);
        });
        return () => video.pause();
    }, [src, visible]);

    return <div ref={container} aria-hidden className="pointer-events-none absolute inset-0 bottom-28 -z-10 overflow-hidden bg-[#10112b] lg:bottom-0">
        {animated ? <SkyAnimation playing={visible && !reduced} />
            : src ? <video key={src} ref={player} src={src} poster={cover} className={framing} muted loop playsInline
                preload="none" disablePictureInPicture onError={() => setFailed(src)} />
            : <img src={cover} className={framing} alt="" />}
        <div className="absolute inset-0 bg-linear-to-t from-background via-transparent via-40% to-transparent" />
    </div>;
}
