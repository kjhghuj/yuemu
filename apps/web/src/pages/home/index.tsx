import { ArrowRight, Images, Play, Shirt, SlidersHorizontal, Smartphone, Sofa, Sparkles, Upload } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

const steps = [
    { icon: Upload, title: "上传素材", description: "拖入一条参考视频和 1～6 张商品图片，第一张作为主图。" },
    { icon: SlidersHorizontal, title: "选择参数", description: "选好市场、语言、清晰度与画幅，可以补充创作要求。" },
    { icon: Sparkles, title: "审核并生成", description: "审核提示词并确认报价后开始生成，进度实时可见，完成即可预览和下载。" },
];

const scenes = [
    { icon: Shirt, title: "服饰鞋包", description: "同一版型换色换款，沿用爆款节奏快速上新。" },
    { icon: Sparkles, title: "美妆个护", description: "对照热门种草脚本，替换为自家产品实拍。" },
    { icon: Sofa, title: "家居日用", description: "复用高转化展示镜头，突出卖点与使用场景。" },
    { icon: Smartphone, title: "数码配件", description: "跟进热门开箱与对比视频，保持多市场同步上新。" },
];

const quote = [["视频时长", "20 秒"], ["生成单价", "¥0.20 / 秒"]] as const;

/** 首页里示意画布上的创作组：参考视频与商品图片汇入 创作设置，产出成片。 */
function FlowPreview() {
    const card = "rounded-xl border border-border bg-background p-4";
    return (
        <div aria-hidden className="grid gap-3 rounded-2xl border border-border bg-card p-5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center sm:gap-2">
            <div className="grid gap-3">
                <div className={card}>
                    <p className="text-sm font-medium">参考视频</p>
                    <p className="mt-1 text-xs text-muted-foreground">20.0 秒 · 1080P</p>
                    <div className="mt-3 flex aspect-video items-center justify-center rounded-lg bg-muted">
                        <span className="grid size-9 place-items-center rounded-full bg-primary text-primary-foreground"><Play className="size-4 fill-current" /></span>
                    </div>
                </div>
                <div className={card}>
                    <p className="text-sm font-medium">商品图片</p>
                    <div className="mt-3 flex gap-2">
                        {[0, 1, 2].map((index) => <span key={index} className="grid aspect-square flex-1 place-items-center rounded-lg bg-muted text-muted-foreground"><Images className="size-4" /></span>)}
                    </div>
                </div>
            </div>
            <ArrowRight className="mx-auto hidden size-5 text-muted-foreground sm:block" />
            <div className={`${card} border-brand/50`}>
                <p className="text-sm font-medium">创作设置</p>
                <dl className="mt-3 grid gap-1.5 text-xs text-muted-foreground">
                    {[["市场", "菲律宾"], ["语言", "英语"], ["清晰度", "720P"], ["画幅", "9:16"]].map(([label, value]) => (
                        <div key={label} className="flex justify-between gap-4"><dt>{label}</dt><dd className="text-foreground">{value}</dd></div>
                    ))}
                </dl>
                <span className="mt-3 flex h-9 items-center justify-center rounded-md bg-brand text-sm font-medium text-on-brand">生成提示词</span>
            </div>
            <ArrowRight className="mx-auto hidden size-5 text-muted-foreground sm:block" />
            <div className={card}>
                <p className="text-sm font-medium">提示词审核</p>
                <p className="mt-2 text-xs text-muted-foreground">逐镜编辑 · 与导演对话</p>
                <p className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs"><span className="text-muted-foreground">预计费用</span><span className="text-sm font-semibold tabular-nums text-foreground">¥4.00</span></p>
                <span className="mt-3 flex h-9 items-center justify-center gap-2 rounded-md bg-brand text-sm font-medium text-on-brand">确认生成</span>
            </div>
            <ArrowRight className="mx-auto hidden size-5 text-muted-foreground sm:block" />
            <div className={`${card} flex flex-col items-center justify-center gap-3 text-center`}>
                <span className="grid size-12 place-items-center rounded-full border border-border bg-muted">
                    <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground"><Play className="size-3.5 fill-current" /></span>
                </span>
                <p className="text-sm font-medium">视频生成</p>
                <p className="text-xs text-muted-foreground">预览 · 原片 · 去重下载</p>
            </div>
        </div>
    );
}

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
    return (
        <div className="mx-auto w-full max-w-6xl px-4 pb-10 sm:px-6">
            <section className="grid items-center gap-10 py-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:py-20">
                <div>
                    <p className="text-sm font-medium text-brand-ink">AI 电商短视频 · 跨境带货</p>
                    <h1 className="mt-4 text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">参考爆款视频，<br />换成你的商品</h1>
                    <p className="mt-5 max-w-xl text-base leading-7 text-muted-foreground">上传一条参考视频和几张商品图片，悦目助手自动替换画面并配音，几分钟生成一条可投放的电商短视频。</p>
                    <div className="mt-8 flex flex-wrap gap-3">
                        <Button asChild size="lg" className="bg-brand text-on-brand shadow-lg shadow-brand/20 hover:bg-brand/90">
                            <Link to="/canvas"><Sparkles />开始创作</Link>
                        </Button>
                        <Button asChild variant="outline" size="lg"><a href="#price">查看价格</a></Button>
                    </div>
                </div>
                <FlowPreview />
            </section>

            <Section title="三步生成一条成片" description="不需要剪辑经验，也不用了解模型与工作流，整个过程只围绕素材、参数和成片。">
                <ol className="grid gap-4 md:grid-cols-3">
                    {steps.map(({ icon: Icon, title, description }, index) => (
                        <li key={title} className="rounded-2xl border border-border bg-card p-6">
                            <span aria-hidden className="grid size-10 place-items-center rounded-xl bg-muted text-foreground"><Icon className="size-5" /></span>
                            <h3 className="mt-4 flex items-center gap-2 font-medium"><span className="text-xs text-muted-foreground">0{index + 1}</span>{title}</h3>
                            <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
                        </li>
                    ))}
                </ol>
            </Section>

            <Section id="price" title="按秒计费，生成前先看报价" description="报价由视频时长和清晰度决定，确认费用后才开始生成。以下为 20 秒 720P 的示例，实际以生成时显示的报价为准。">
                <div className="grid gap-4 md:grid-cols-2">
                    <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-3 rounded-2xl border border-border bg-card p-6 text-sm">
                        {quote.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>)}
                        <div className="col-span-2 border-t border-border" />
                        <dt className="font-medium">本次费用</dt>
                        <dd className="text-2xl font-semibold tabular-nums">¥4.00</dd>
                    </dl>
                    <ul className="grid content-start gap-3 rounded-2xl border border-border bg-card p-6 text-sm leading-6">
                        {["余额不足时先去充值，已上传的素材和参数保持不变。", "任务失败或超时会关闭并退回费用，不产生额外消耗。", "成片在保留期内可随时预览和下载，到期前会提醒。"].map((text) => (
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
                <p>生成失败或超时自动退费 · 成片到期前提醒</p>
                <p>
                    基于开源项目 <a href="https://github.com/basketikun/infinite-canvas" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">Infinite Canvas</a>
                    {" "}构建，遵循 <a href="https://github.com/basketikun/infinite-canvas/blob/main/LICENSE" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">MIT License</a>
                </p>
            </footer>
        </div>
    );
}
