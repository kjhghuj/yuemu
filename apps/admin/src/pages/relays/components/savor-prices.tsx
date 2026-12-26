import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { relayRequest, type RelayModel } from "@infinite-canvas/yumu-client";

type Price = {
    model: string;
    groups: Record<string, number | null>;
    price: number | null;
    ratio: number;
    completion: number;
    expression: string | null;
    variants: { name: string; expression: string | null }[];
};

function rule(p: Price, expression: string | null) {
    if (expression) {
        const tiers = [...expression.matchAll(/tier\("(\d+p)", (u\("seconds"\) \* )?([\d.]+)\)/g)];
        const simple = tiers.map(([term, size], i) => i === tiers.length - 1 ? term : `u("resolution") == "${size}" ? ${term} : `).join("");
        if (simple === expression) {
            return tiers.map(([, size, seconds, rate]) => `${size} $${rate}/` + (seconds ? "秒" : "次")).join(" · ");
        }
        return expression;
    }
    if (p.price !== null) return `$${p.price}/次`;
    if (p.variants.length) return `模型倍率 ${p.ratio}，输出倍率 ${p.completion}`;
    return `每百万 Token 输入 $${p.ratio * 2}，输出 $${Number((p.ratio * 2 * p.completion).toPrecision(12))}`;
}

export function SavorPrices({ models }: { models: RelayModel[] }) {
    const [prices, setPrices] = useState<Price[]>([]);
    const [search, setSearch] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    async function refresh() {
        setLoading(true);
        setError("");
        setPrices([]);
        try {
            setPrices(await relayRequest<Price[]>("/admin/relays/savorheart/pricing"));
        } catch (e) {
            setError(e instanceof Error ? e.message : "获取失败");
        } finally {
            setLoading(false);
        }
    }
    const ids = new Set(models.map((m) => m.model));
    const listed = new Set(prices.map((p) => p.model));
    const missing = [...ids].filter((id) => !listed.has(id));
    const matches = prices.filter((p) => p.model.toLowerCase().includes(search.trim().toLowerCase()))
        .sort((a, b) => Number(ids.has(b.model)) - Number(ids.has(a.model)));
    return <section className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={loading} onClick={() => void refresh()}>
                <RefreshCw />{loading ? "获取中…" : "查看赏心公开价目表"}
            </Button>
            {!!prices.length && <Input className="max-w-xs" placeholder="搜索赏心公开模型 ID" value={search} onChange={(e) => setSearch(e.target.value)} />}
            {error && <span role="alert">{error}</span>}
        </div>
        {!!prices.length && <details open>
            <summary className="cursor-pointer">赏心公开价（{matches.length}/{prices.length}）· 每美元平台额度按 1 元折算，另乘分组倍率，查看不会写入价格</summary>
            <div className="max-h-72 overflow-auto">
                {!!missing.length && !search && <p className="break-all py-2 text-muted-foreground">当前渠道未匹配公开价的模型：{missing.join("、")}</p>}
                {!matches.length && <p className="py-2">未找到对应的公开价格。</p>}
                {matches.map((p) => <div key={p.model} className="grid gap-2 border-b py-2 sm:grid-cols-[35%_1fr]">
                    <div className="break-all">{p.model} {ids.has(p.model) && <strong>当前渠道</strong>}
                        <p className="text-xs text-muted-foreground">{Object.entries(p.groups).map(([g, r]) => g + " × " + (r ?? "未知")).join(" · ")}</p>
                    </div>
                    <div className="break-words">
                        {p.variants.length ? p.variants.map((v) => <p key={v.name}>{v.name} · {rule(p, v.expression)}</p>) : rule(p, p.expression)}
                    </div>
                </div>)}
            </div>
        </details>}
    </section>;
}
