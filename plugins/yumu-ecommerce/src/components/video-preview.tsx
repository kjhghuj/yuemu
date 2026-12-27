import { Maximize2, Play } from "lucide-react";
import { useRef, useState } from "react";

type Props = { src: string; poster?: string; className?: string };

/** 节点内的视频预览：先展示封面，点击后播放，可全屏；使用签名地址在线播放，不下载整段视频。 */
export function VideoPreview({ src, poster, className }: Props) {
    const video = useRef<HTMLVideoElement>(null);
    const [playing, setPlaying] = useState(false);
    return (
        <div
            className={`group/node relative flex min-h-0 items-center justify-center overflow-hidden rounded-xl bg-black ${className ?? ""}`}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
        >
            <video
                ref={video}
                src={src}
                poster={poster}
                preload="metadata"
                playsInline
                controls={playing}
                className="h-full max-h-full w-full max-w-full object-contain"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
            />
            {!playing && (
                <button
                    type="button"
                    aria-label="播放"
                    className="absolute grid size-12 place-items-center rounded-full bg-black/55 text-white transition hover:bg-black/70"
                    onClick={() => void video.current?.play()}
                >
                    <Play className="ml-0.5 size-5" />
                </button>
            )}
            <button
                type="button"
                aria-label="全屏"
                className="absolute right-2 top-2 grid size-7 place-items-center rounded-md bg-black/50 text-white opacity-0 transition focus-visible:opacity-100 any-pointer-coarse:opacity-100 hover:bg-black/70 group-hover/node:opacity-100"
                onClick={() => void video.current?.requestFullscreen()}
            >
                <Maximize2 className="size-3.5" />
            </button>
        </div>
    );
}
