import { Clapperboard, Film, FolderClosed, Images, ImagePlus, ReceiptText, Shirt, SlidersHorizontal, Smartphone, Sofa, Sparkles, Upload } from "lucide-react";
import { api, formatFen, useAuthStore, type VideoOptions } from "@infinite-canvas/yumu-client";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useVideoProjects } from "../../hooks/use-video-projects";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import { Water } from "./water";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

const steps = [
    { icon: Upload, title: "上传素材", description: "添加一条参考视频和 1～6 张商品图片，第一张作为主图。" },
    { icon: SlidersHorizontal, title: "选择参数", description: "选好市场、语言、清晰度与画幅，可以补充创作要求。" },
    { icon: Sparkles, title: "审核并生成", description: "审核提示词并确认报价后开始生成，进度实时可见，完成即可预览和下载。" },
];

const scenes = [
    { icon: Shirt, title: "服饰鞋包", description: "同一版型换色换款，沿用爆款节奏快速上新。" },
    { icon: Sparkles, title: "美妆个护", description: "对照热门种草脚本，替换为自家产品实拍。" },
    { icon: Sofa, title: "家居日用", description: "复用高转化展示镜头，突出卖点与使用场景。" },
    { icon: Smartphone, title: "数码配件", description: "跟进热门开箱与对比视频，保持多市场同步上新。" },
];

const shortcuts = [
    { to: "/canvas", title: "我的项目", icon: FolderClosed, color: "from-amber-100 to-orange-400" },
    { to: "/assets", title: "我的素材", icon: Images, color: "from-sky-100 to-indigo-400" },
    { to: "/history", title: "历史作品", icon: Film, color: "from-pink-100 to-rose-400" },
    { to: "#price", title: "查看价格", icon: ReceiptText, color: "from-teal-100 to-teal-500" },
];

function Section({ id, title, description, children }: { id?: string; title: string; description: string; children: ReactNode }) {
    return (
        <section id={id} className="border-t border-border py-14">
            <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{description}</p>
            <div className="mt-8">{children}</div>
        </section>
    );
}

export default function HomePage() {
    const compact = useCompactLayout();
    const user = useAuthStore((state) => state.user);
    const ready = useCanvasStore((state) => state.hydrated);
    const error = useCanvasStore((state) => state.loadError);
    const { create, creating } = useVideoProjects();
    const [options, setOptions] = useState<VideoOptions>();
    useEffect(() => {
        let active = true;
        void api.getVideoOptions().then(value => { if (active) setOptions(value); }).catch(() => {});
        return () => { active = false; };
    }, []);
    const model = options?.videos?.find(item => item.value === options.default_video);
    const perCall = model?.unit === "call" || model?.unit === "video_call";
    const price = options?.priced_resolutions.includes("720p")
        ? model?.prices[model.unit === "call" ? "call" : "720p"] : undefined;
    const quote = [["视频时长", "20 秒"], ["生成单价", price == null ? "以生成前报价为准" : formatFen(price) + (perCall ? " / 次" : " / 秒")]];
    const tile = "group flex items-center rounded-2xl border border-white/20 bg-black/45 backdrop-blur-lg transition hover:border-white/45 hover:bg-black/50 focus-visible:outline-2 focus-visible:outline-offset-2";
    const createLabel = <>
        <Clapperboard className="size-8! transition-transform group-hover:-rotate-6" />
        {creating ? "正在创建…" : "视频快速创作"}
    </>;
    return (
        <>
            <section className="relative isolate overflow-clip bg-[#060914] text-white">
                <div className="relative">
                    <Water />
                    <div className="flex h-[320px] flex-col items-center justify-center gap-5 px-4 pt-14 text-center drop-shadow-[0_2px_10px_#030619] sm:h-[360px] [@media(orientation:landscape)_and_(max-height:500px)]:h-auto [@media(orientation:landscape)_and_(max-height:500px)]:py-20">
                        <h1 className="bg-linear-to-b from-white via-white to-sky-200 bg-clip-text text-[clamp(2rem,5vw,4rem)] font-bold tracking-[0.1em] text-transparent"
                            style={{ fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif', transform: "skewX(-7deg) scaleX(1.06)" }}>让商品成为主角</h1>
                        <p className="text-sm tracking-wide text-white/90">用商品实拍图制作<span className="inline-block">封面、副图、详情图和短片</span></p>
                    </div>
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-12 bg-gradient-to-t from-background to-transparent" />
                <div className="mx-auto max-w-[1248px] px-4 pb-12 sm:px-6">
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <Button variant="ghost" disabled={(!!user && !ready && !error) || creating}
                            className={`${tile} h-32 flex-col justify-center gap-3 text-base hover:text-white lg:row-span-2 lg:h-40`}
                            asChild={!user || !!error} onClick={user && !error ? () => void create("quick") : undefined}>
                            {!user || error ? <Link to="/quick">{createLabel}</Link> : createLabel}
                        </Button>
                        <Link to="/product-images" className={`${tile} h-32 flex-col justify-center gap-3 font-medium lg:row-span-2 lg:h-40`}>
                            <ImagePlus className="size-8 transition-transform group-hover:rotate-6" />电商作图
                        </Link>
                        {shortcuts.map(({ to, title, icon: Icon, color }) => {
                            const content = <>{title}<span className={`grid size-9 rotate-6 place-items-center rounded-lg bg-gradient-to-br ${color} text-black/65 shadow-lg transition-transform group-hover:rotate-0 sm:size-11`}><Icon className="size-5 sm:size-6" /></span></>;
                            const className = `${tile} min-h-[74px] justify-between gap-1 px-2 min-[400px]:px-4 text-sm font-medium sm:px-8`;
                            return to === "#price" ? <a key={to} href={to} className={className}>{content}</a>
                                : <Link key={to} to={compact && to === "/canvas" ? "/quick" : to} className={className}>{content}</Link>;
                        })}
                    </div>
                </div>
            </section>
            <div className="mx-auto w-full max-w-[1248px] px-4 pb-10 sm:px-6">
                <ol aria-label="创作步骤" className="grid gap-3 pb-12 md:grid-cols-3">
                    {steps.map(({ icon: Icon, title, description }, index) => (
                        <li key={title} className={`relative isolate overflow-hidden rounded-2xl bg-gradient-to-br p-6 text-white ${["from-[#15443f] to-[#101b29]", "from-[#47336c] to-[#15152e]", "from-[#843836] to-[#281731]"][index]}`}>
                            <Icon aria-hidden className="absolute -right-4 -bottom-6 -z-10 size-36 -rotate-12 opacity-15" strokeWidth={1} />
                            <span className="text-xs tracking-widest opacity-70">0{index + 1} / 03</span>
                            <h2 className="mt-4 text-xl font-semibold">{title}</h2>
                            <p className="mt-2 max-w-64 text-sm leading-6 text-white/80">{description}</p>
                        </li>
                    ))}
                </ol>

            <Section id="price" title="生成前先看报价" description="确认费用后才开始生成。以下为默认模型 20 秒 720P 的示例，实际以生成时显示的报价为准。">
                <div className="grid gap-4 md:grid-cols-2">
                    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 wrap-anywhere sm:gap-x-6 gap-y-3 rounded-2xl border border-border bg-card p-6 text-sm">
                        {quote.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>)}
                        <div className="col-span-2 border-t border-border" />
                        <dt className="font-medium">本次费用</dt>
                        <dd className="text-2xl font-semibold tabular-nums">{price == null ? "待报价" : formatFen(price * (perCall ? 1 : 20))}</dd>
                    </dl>
                    <ul className="grid content-start gap-3 rounded-2xl border border-border bg-card p-6 text-sm leading-6">
                        {["余额不足时先去充值，已上传的素材和参数保持不变。", "确认未提交的任务终止后全额解冻。渠道结果不明时先核账，请勿重复提交。", "请在保留期内预览并下载成片。"].map((text) => (
                            <li key={text} className="flex gap-3"><Sparkles className="mt-1 size-4 shrink-0 text-brand-ink" />{text}</li>
                        ))}
                    </ul>
                </div>
            </Section>

            <Section title="适用场景" description="围绕常见的跨境上新节奏，把一条验证过的视频延展到更多商品和市场。">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    {scenes.map(({ icon: Icon, title, description }) => (
                        <div key={title} className="rounded-2xl border border-border bg-card p-6">
                            <span className="grid size-10 place-items-center rounded-xl bg-muted text-foreground"><Icon className="size-5" /></span>
                            <h3 className="mt-4 font-medium">{title}</h3>
                            <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
                        </div>
                    ))}
                </div>
            </Section>

            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-8 text-xs text-muted-foreground">
                <p>生成前确认费用 · 异常订单可核查</p>
                <p>
                    基于开源项目 <a href="https://github.com/basketikun/infinite-canvas" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">Infinite Canvas</a>
                    {" "}构建，遵循 <a href="https://github.com/basketikun/infinite-canvas/blob/main/LICENSE" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">MIT License</a>
                </p>
            </footer>
        </div>
        </>
    );
}
