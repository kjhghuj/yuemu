import { useState } from "react";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";

export type Price = {
    model: string;
    groups: (number | null)[];
    price: number | null;
    ratio: number | null;
    completion: number | null;
    tiers: { rates: Record<string, string>; unit: "second" | "video_call" }[];
};

function rule(p: Price) {
    if (p.tiers.length) return p.tiers.map(({ rates, unit }, i) => (
        <p key={i}>{Object.entries(rates).map(([size, rate]) => `${size} ¥${rate}/${unit === "second" ? "秒" : "次"}`).join(" · ")}</p>
    ));
    if (p.price !== null) return `¥${p.price}/次`;
    if (p.ratio == null || p.completion == null) return "请核对计费规则";
    return `每百万 Token 输入 ¥${p.ratio * 2}，输出 ¥${Number((p.ratio * 2 * p.completion).toPrecision(12))}`;
}

export function ChannelPrices({ prices }: { prices: Price[] }) {
    const [search, setSearch] = useState("");
    const matches = prices.filter(p => p.model.toLowerCase().includes(search.trim().toLowerCase()));
    return <details className="text-sm">
        <summary className="cursor-pointer">本次价目表（{prices.length}）· 人民币基价，采购价另乘分组倍率</summary>
        <Input className="my-2 max-w-xs" placeholder="搜索价目表中的模型 ID" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="max-h-72 overflow-auto">
            {!matches.length && <p className="py-2">未找到对应的公开价格。</p>}
            {matches.map(p => <div key={p.model} className="grid gap-2 border-b py-2 sm:grid-cols-[35%_1fr]">
                <div className="break-all">{p.model}
                    <p className="text-xs text-muted-foreground">{p.groups.map((r, i) => "分组 " + (i + 1) + " × " + (r ?? "未知")).join(" · ")}</p>
                </div>
                <div className="break-words">
                    {rule(p)}
                </div>
            </div>)}
        </div>
    </details>;
}
