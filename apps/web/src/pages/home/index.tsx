import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, ChevronLeft, ChevronRight, Copy, SlidersHorizontal, Sparkles, Upload } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { api, formatFen, useAuthStore, type VideoOptions } from "@infinite-canvas/yumu-client";
import { useCopyText } from "@workbench/hooks/use-copy-text";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import { useVideoProjects } from "../../hooks/use-video-projects";
import { Sky } from "./sky";
import headline from "./title.webp";
import tools from "./tools.webp";
import sneaker from "./sneaker.webp";
import perfume from "./perfume.webp";
import headphones from "./headphones.webp";
import lamp from "./lamp.webp";

const shortcuts = [
    { to: "/canvas", title: "我的项目", position: "100% 0" },
    { to: "/assets", title: "我的素材", position: "0 100%" },
    { to: "/history", title: "历史作品", position: "50% 100%" },
    { to: "#price", title: "查看价格", position: "100% 100%" },
];

const scenes = [
    {
        image: sneaker, category: "服饰鞋包", title: "跑鞋破风腾空",
        prompt: "让跑鞋斜向腾空，鞋底带起一束橙红色粉尘。用侧逆光勾出鞋面的编织纹理，定格在粉尘散开的瞬间，保留鞋身原有的配色和标识。",
    },
    {
        image: perfume, category: "美妆个护", title: "花瓣与香氛",
        prompt: "把香水放在粉色浅水面上，几片芍药花瓣掠过瓶身。暖光穿过玻璃，在水面投下波纹，焦点落在透亮的瓶盖和正面标签上。",
    },
    {
        image: headphones, category: "数码配件", title: "冰蓝声场",
        prompt: "让耳机悬浮在深色岩石上方，用一道冰蓝色的光从背后划过。以斜侧视角展示耳罩的织物和金属外壳，背景的山脊保持虚焦。",
    },
    {
        image: lamp, category: "家居日用", title: "日落时分的客厅",
        prompt: "将台灯摆在胡桃木边柜上，旁边放一本翻过的书。夕阳透过百叶窗落在墙上，让灯光和窗外的余晖交叠，突出灯罩的弧度和光泽。",
    },
];

const steps = [
    { icon: Upload, title: "上传素材", description: "添加一条参考视频和 1～6 张商品图片，第一张作为主图。" },
    { icon: SlidersHorizontal, title: "选择参数", description: "选择市场、语言、清晰度和画幅，补充你想要的画面与节奏。" },
    { icon: Sparkles, title: "审核并生成", description: "核对分镜和报价，确认后查看生成进度。完成后即可预览和下载。" },
];

function Inspiration() {
    const gallery = useRef<HTMLDivElement>(null);
    const copy = useCopyText();
    const move = (direction: number) => {
        const row = gallery.current!;
        const cards = row.querySelectorAll("button");
        const distance = cards[1].offsetLeft - cards[0].offsetLeft;
        const last = row.scrollWidth - row.clientWidth;
        const atStart = Math.round(row.scrollLeft) <= 0;
        const atEnd = Math.round(row.scrollLeft) >= last;
        const target = (Math.round(row.scrollLeft / distance) + direction) * distance;
        row.scrollTo({ left: direction < 0 && atStart ? last : direction > 0 && atEnd ? 0 : target });
    };
    return (
        <section aria-labelledby="inspiration">
            <div className="mb-4 flex items-center justify-between">
                <h2 id="inspiration" className="text-xl font-semibold">创作灵感</h2>
                <div className="flex gap-2">
                    <Button size="icon-sm" variant="outline" className="rounded-full" aria-label="上一组灵感" onClick={() => move(-1)}><ChevronLeft /></Button>
                    <Button size="icon-sm" variant="outline" className="rounded-full" aria-label="下一组灵感" onClick={() => move(1)}><ChevronRight /></Button>
                </div>
            </div>
            <div ref={gallery} className="flex snap-x snap-mandatory gap-4 overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none]">
                {scenes.map(({ title, category, prompt, image }) => (
                    <Dialog key={title}>
                        <DialogTrigger asChild>
                            <button className="group relative isolate flex aspect-[3/2] w-[86%] shrink-0 cursor-pointer snap-start items-end justify-between overflow-hidden rounded-2xl bg-muted p-5 text-left text-white focus-visible:outline-2 focus-visible:-outline-offset-4 sm:w-[calc(50%-8px)] lg:w-[calc((100%-32px)/3)]">
                                <img src={image} alt="" className="absolute inset-0 -z-20 size-full object-cover motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-105" />
                                <span className="absolute inset-0 -z-10 bg-linear-to-t from-black/80 via-black/10 via-45% to-transparent" />
                                <span className="text-lg font-semibold"><span className="mb-1 block text-xs font-normal text-white/85">{category}</span>{title}</span>
                                <ArrowUpRight className="mb-1 size-5" />
                            </button>
                        </DialogTrigger>
                        <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl sm:max-w-xl sm:[@media(max-height:500px)]:max-w-2xl sm:[@media(max-height:500px)]:grid-cols-2">
                            <DialogTitle className="pr-8">{title}</DialogTitle>
                            <img src={image} alt={title} className="w-full self-center rounded-xl sm:[@media(max-height:500px)]:row-[1/4]" />
                            <DialogDescription className="text-sm leading-6 text-foreground">{prompt}</DialogDescription>
                            <Button className="justify-self-end" onClick={() => void copy(prompt, "创作要求已复制")}><Copy />复制创作要求</Button>
                        </DialogContent>
                    </Dialog>
                ))}
            </div>
        </section>
    );
}

function Price() {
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
    return (
        <section id="price" className="grid scroll-mt-8 items-center gap-6 border-t py-12 md:grid-cols-2 md:gap-12">
            <div>
                <h2 className="text-xl font-semibold">生成前先看报价</h2>
                <p className="mt-3 text-sm leading-6">以默认模型生成 20 秒的 720P 视频为例，实际费用以生成前确认的报价为准。</p>
                <ul className="mt-4 list-disc space-y-1 pl-4 text-sm leading-6 text-muted-foreground">
                    <li>余额不足时可先去充值，已上传的素材和参数会保留。</li>
                    <li>确认未提交的任务终止后全额解冻。渠道结果不明时先核账，请勿重复提交。</li>
                    <li>请在保留期内预览并下载成片。</li>
                </ul>
            </div>
            <dl className="grid grid-cols-[1fr_auto] items-center gap-4 rounded-2xl border bg-card p-6 text-sm tabular-nums [&_dd]:text-right">
                <dt className="text-muted-foreground">视频时长</dt><dd>20 秒</dd>
                <dt className="text-muted-foreground">生成单价</dt><dd>{price == null ? "以生成前报价为准" : formatFen(price) + (perCall ? " / 次" : " / 秒")}</dd>
                <div className="col-span-2 border-t" />
                <dt className="font-medium">本次费用</dt><dd className="text-2xl font-semibold">{price == null ? "待报价" : formatFen(price * (perCall ? 1 : 20))}</dd>
            </dl>
        </section>
    );
}

const tile = "group flex cursor-pointer items-center rounded-2xl border border-[#15162e]/15 bg-white/85 text-[#15162e] transition-colors hover:border-[#15162e]/30 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 dark:border-white/20 dark:bg-[#0c0d20]/75 dark:text-white dark:hover:border-white/45 dark:hover:bg-[#282742]/80";
const action = `${tile} h-32 flex-col justify-center gap-2 text-base font-semibold lg:row-span-2 lg:h-42`;
const illustration = "shrink-0 bg-[length:300%_200%] bg-no-repeat motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:-rotate-6 motion-safe:group-hover:scale-110";

export default function HomePage() {
    const compact = useCompactLayout();
    const user = useAuthStore((state) => state.user);
    const ready = useCanvasStore((state) => state.hydrated);
    const error = useCanvasStore((state) => state.loadError);
    const { create, creating } = useVideoProjects();
    const createLabel = <>
        <span aria-hidden className={`${illustration} size-[72px] lg:size-24`} style={{ backgroundImage: `url(${tools})` }} />
        {creating ? "正在创建…" : "视频快速创作"}
    </>;
    return (
        <>
            <section className="relative isolate text-white">
                <div className="mx-auto flex max-w-[1248px] flex-col px-4 pb-9 sm:px-6 lg:pb-11">
                    <div className="flex h-[280px] flex-col items-center justify-center pt-14 text-center sm:h-[320px] lg:h-[clamp(320px,39svh,410px)]">
                        <h1 className="w-[min(80vw,510px)] sm:max-lg:w-[min(62vw,460px)]">
                            <img alt="让商品成为主角" src={headline} width="1248" height="416" className="-my-[4%] w-full drop-shadow-lg" />
                        </h1>
                        <p className="text-[13px] tracking-wide text-white/90 text-shadow-md sm:text-base">用商品实拍图，创作电商短片、封面和详情图</p>
                    </div>
                    <Sky />
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <Button disabled={(!!user && !ready && !error) || creating} className={action}
                            asChild={!user || !!error} onClick={user && !error ? () => void create("quick") : undefined}>
                            {!user || error ? <Link to="/quick">{createLabel}</Link> : createLabel}
                        </Button>
                        <Link to="/product-images" className={action}>
                            <span aria-hidden className={`${illustration} size-[72px] lg:size-24`} style={{ backgroundImage: `url(${tools})`, backgroundPosition: "50% 0" }} />
                            电商作图
                        </Link>
                        {shortcuts.map(({ to, title, position }) => {
                            const content = <>{title}<span aria-hidden className={`${illustration} size-10 sm:size-12`} style={{ backgroundImage: `url(${tools})`, backgroundPosition: position }} /></>;
                            const className = `${tile} h-16 justify-between gap-1 px-3 text-sm font-medium sm:px-7 lg:h-[78px] lg:text-[15px]`;
                            return to === "#price" ? <a key={to} href={to} className={className}>{content}</a>
                                : <Link key={to} to={compact && to === "/canvas" ? "/quick" : to} className={className}>{content}</Link>;
                        })}
                    </div>
                </div>
            </section>
            <div className="mx-auto w-full max-w-[1248px] px-4 sm:px-6">
                <Inspiration />
                <section className="py-12">
                    <h2 className="text-xl font-semibold">视频创作指南</h2>
                    <ol className="mt-6 grid gap-6 md:grid-cols-3">
                        {steps.map(({ icon: Icon, title, description }, index) => (
                            <li key={title} className="flex gap-4">
                                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-muted"><Icon className="size-5" /></span>
                                <div>
                                    <h3 className="font-medium"><span className="mr-2 text-sm text-muted-foreground">0{index + 1}</span>{title}</h3>
                                    <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{description}</p>
                                </div>
                            </li>
                        ))}
                    </ol>
                </section>
                <Price />
                <footer className="flex flex-wrap items-center justify-between gap-3 border-t py-8 text-xs text-muted-foreground">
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
