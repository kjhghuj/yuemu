import { useEffect, useState } from "react";
import { ScanLine, Sparkles } from "lucide-react";
import styles from "./image-progress.module.css";

type Props = {
    stage: "analysis" | "generation" | "loading" | "done";
    photo?: string;
    updatedAt?: number;
};

export function ImageProgress({ stage, photo, updatedAt }: Props) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (stage !== "generation") return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [stage]);

    // 同步画图接口没有百分比。水位仅作动画估计，收到成品后等原图加载完成再显示 100%。
    const elapsed = Math.max(0, now - (updatedAt ?? now)) / 1000;
    const percent = stage === "done" ? 100 : stage === "loading" ? 99 : Math.floor(98 * (1 - Math.exp(-elapsed / 45)));
    const analysis = stage === "analysis";
    return <div className={stage === "done" ? styles.done : "w-full"}>
        <div className="flex flex-col items-center gap-5 py-8">
            {analysis ? <div aria-hidden className={styles.scanner}>
                <div className="relative grid size-full place-items-center overflow-hidden rounded-[1.2rem] bg-background">
                    {photo ? <img src={photo} alt="" className="absolute size-full object-contain" /> : <ScanLine className="size-14 text-brand-ink" />}
                    <span className={styles.glare} />
                </div>
                <Sparkles className={styles.spark} />
            </div> : <div className={styles.orb} role="progressbar" aria-label="图片生成预估进度" aria-valuenow={percent}>
                <div className={styles.water} style={{ transform: stage === "done" ? "translateY(-12px)" : `translateY(${100 - percent}%)` }}>
                    {[0, 1].map(layer => <svg key={layer} viewBox="0 0 400 24" preserveAspectRatio="none" aria-hidden>
                        <path d="M0 12 Q50 -6 100 12 T200 12 T300 12 T400 12 V24 H0Z" fill="currentColor" />
                    </svg>)}
                </div>
                <div className="relative text-center tabular-nums">
                    <strong className="text-4xl font-semibold tracking-tight">{percent}<span className="ml-0.5 text-xl">%</span></strong>
                    <div className="mt-1 text-xs">{stage === "done" ? "已完成" : stage === "loading" ? "正在载入" : "预估进度"}</div>
                </div>
            </div>}
            <div className="space-y-1 text-center">
                <p role="status" className="text-base font-semibold">
                    {analysis ? "导演分析中…" : stage === "done" ? "图片已生成" : "生成图片中…"}
                </p>
                {stage !== "done" && <p className="text-xs text-muted-foreground">
                    {analysis ? "正在识别商品细节，设计构图和文案" : stage === "loading" ? "正在获取高清原图" : "完成后可在作图记录中查看"}
                </p>}
            </div>
        </div>
    </div>;
}
