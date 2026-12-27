import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import dusk from "./dusk.svg?url";
import surface from "./water.frag?raw";

function waterSurface(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false });
    const program = gl?.createProgram();
    if (!gl || !program) return;
    for (const [type, source] of [
        [gl.VERTEX_SHADER, "attribute vec2 point; void main(){ gl_Position = vec4(point, 0., 1.); }"],
        [gl.FRAGMENT_SHADER, surface],
    ] as const) {
        const shader = gl.createShader(type);
        if (!shader) {
            gl.deleteProgram(program);
            return;
        }
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return;
    }
    gl.useProgram(program);
    const triangle = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const point = gl.getAttribLocation(program, "point");
    gl.enableVertexAttribArray(point);
    gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
    const resolution = gl.getUniformLocation(program, "resolution");
    const time = gl.getUniformLocation(program, "time");
    return {
        resize() {
            canvas.width = canvas.clientWidth;
            canvas.height = canvas.clientHeight;
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.uniform3f(resolution, canvas.width, canvas.height, canvas.parentElement!.clientHeight);
        },
        draw(seconds: number) {
            gl.uniform1f(time, seconds);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        },
        dispose() {
            gl.useProgram(null);
            gl.deleteBuffer(triangle);
            gl.deleteProgram(program);
        },
    };
}

const motionQuery = "(prefers-reduced-motion: reduce)";

export function Water() {
    const layer = useRef<HTMLCanvasElement>(null);
    const [fallback, setFallback] = useState(false);
    const [paused, setPaused] = useState(() => window.matchMedia(motionQuery).matches);
    const playback = useRef<(pause: boolean) => void>(null);
    useEffect(() => {
        const canvas = layer.current;
        if (!canvas) return;
        const water = waterSurface(canvas);
        if (!water) {
            setFallback(true);
            return;
        }
        const reduce = window.matchMedia(motionQuery);
        let stopped = reduce.matches;
        let visible = false;
        let frame = 0;
        let last = 0;
        let elapsed = 0;
        const paint = (now: number) => {
            if (last) elapsed += (now - last) / 1000;
            last = now;
            water.draw(elapsed);
            frame = requestAnimationFrame(paint);
        };
        const sync = () => {
            cancelAnimationFrame(frame);
            last = 0;
            if (visible && !stopped && !document.hidden) frame = requestAnimationFrame(paint);
        };
        playback.current = pause => {
            stopped = pause;
            sync();
        };
        const size = new ResizeObserver(() => {
            water.resize();
            water.draw(elapsed);
        });
        const view = new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            sync();
        });
        size.observe(canvas);
        view.observe(canvas);
        const lost = () => setFallback(true);
        canvas.addEventListener("webglcontextlost", lost);
        const preference = () => setPaused(reduce.matches);
        reduce.addEventListener("change", preference);
        document.addEventListener("visibilitychange", sync);
        return () => {
            cancelAnimationFrame(frame);
            size.disconnect();
            view.disconnect();
            canvas.removeEventListener("webglcontextlost", lost);
            reduce.removeEventListener("change", preference);
            document.removeEventListener("visibilitychange", sync);
            playback.current = null;
            water.dispose();
        };
    }, [fallback]);
    useEffect(() => playback.current?.(paused), [paused]);
    if (fallback) return <img alt="" src={dusk} className="absolute inset-0 -z-20 size-full object-cover brightness-50" />;
    const label = paused ? "播放背景动画" : "暂停背景动画";
    return <>
        <canvas ref={layer} aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-20 w-full" style={{ height: "calc(100% + 200px)" }} />
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label}
            className="absolute right-4 bottom-3 z-10 rounded-full bg-black/20 text-white/75 hover:bg-black/40 hover:text-white sm:right-6"
            onClick={() => setPaused(!paused)}>{paused ? <Play /> : <Pause />}</Button>
    </>;
}
