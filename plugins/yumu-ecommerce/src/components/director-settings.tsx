import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { loadRouting, saveRouting, type RelayRouting } from "@infinite-canvas/yumu-client";

export function DirectorSettings({ saving, setSaving, onSaved, onBack }: {
    saving: boolean;
    setSaving: (value: boolean) => void;
    onSaved: (model: string, changed: boolean) => Promise<void>;
    onBack: () => void;
}) {
    const [route, setRoute] = useState<RelayRouting>();
    const [error, setError] = useState("");
    useEffect(() => {
        void loadRouting().then(setRoute).catch((e) => setError(e.message));
    }, []);
    async function save() {
        if (!route) return;
        setSaving(true);
        try {
            const previous = await loadRouting();
            const saved = await saveRouting(route);
            window.dispatchEvent(new Event("yumu-routing"));
            await onSaved(saved.choices.find((c) => c.id === saved.glm)?.label || "", previous.glm !== saved.glm || previous.wan !== saved.wan);
            onBack();
        } catch (e) {
            setError(e instanceof Error ? e.message : "无法保存设置。");
        } finally {
            setSaving(false);
        }
    }
    return <fieldset className="space-y-3 text-sm" disabled={saving}>
        <p>仅影响本机开发环境，切换后需要重新预览。请选用支持视频理解和参考视频的模型。</p>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {route && <>
            {(["glm", "wan"] as const).map((role) => <label className="grid gap-1" key={role}>
                {role === "glm" ? "导演模型" : "视频模型"}
                <select className="h-9 w-full rounded-md border border-input bg-popover text-popover-foreground" value={route[role]}
                    onChange={(e) => setRoute({ ...route, [role]: e.target.value })}>
                    <option value="">未指定默认模型</option>
                    {route.choices.filter((c) => c.role === role).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
            </label>)}
            <Button type="button" variant="ghost" onClick={() => void save()}>保存并返回</Button>
        </>}
        <Button type="button" variant="ghost" onClick={onBack}>返回</Button>
    </fieldset>;
}
