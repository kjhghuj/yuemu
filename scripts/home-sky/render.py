# /// script
# dependencies = ["moderngl==5.13.0"]
# ///
"""首页背景离线渲染。安装 FFmpeg 后运行 uv run scripts/home-sky/render.py。"""

import math
import random
import subprocess
from pathlib import Path

import moderngl

HERE = Path(__file__).resolve().parent
HOME = HERE.parents[1] / "apps/web/src/pages/home"
FPS = 30
FRAMES = 12 * FPS


def frames(width, height):
    ctx = moderngl.create_standalone_context()
    program = ctx.program(
        vertex_shader="""#version 330
        void main() {
            vec2 p = vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1);
            gl_Position = vec4(p, 0, 1);
        }""",
        fragment_shader=(HERE / "dawn.frag").read_text(encoding="utf-8"),
    )
    program["resolution"] = (width, height)
    noise = ctx.texture((512, 512), 1, random.Random(71).randbytes(512**2))
    noise.use()
    quad = ctx.vertex_array(program, [])
    target = ctx.simple_framebuffer((width, height))
    target.use()
    # 一圈不重复终点，尾帧到首帧也刚好相差一帧。
    for index in range(FRAMES):
        program["phase"] = math.tau * index / FRAMES
        quad.render(vertices=3)
        yield target.read()
    ctx.release()


def render(name, width, height):
    movie = HOME / f"{name}.mp4"
    ffmpeg = ["ffmpeg", "-loglevel", "error", "-y"]
    with subprocess.Popen([
        *ffmpeg, "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}",
        "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-preset", "slow", "-crf", "19", "-movflags", "+faststart", movie,
    ], stdin=subprocess.PIPE) as encoder:
        for frame in frames(width, height):
            encoder.stdin.write(frame)
    if encoder.returncode:
        raise RuntimeError(f"{movie} 编码失败")
    subprocess.run([
        *ffmpeg, "-i", movie, "-frames:v", "1", "-quality", "90", movie.with_suffix(".webp"),
    ], check=True)


if __name__ == "__main__":
    render("dawn", 1920, 800)
    render("dawn-compact", 1152, 960)
