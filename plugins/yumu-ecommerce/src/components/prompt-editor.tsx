import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";

export function PromptEditor({ value, full, disabled, onChange }: {
    value: string; full: boolean; disabled: boolean; onChange?: (value: string) => void;
}) {
    const lines = value.split("\n");
    let shot = 0;
    return <div className={full ? "space-y-0.5" : "space-y-2"}>
        {lines.map((line, i) => {
            const time = line.match(/^\d+\.\d{3}s–\d+\.\d{3}s /)?.[0] ?? "";
            if (!line && /^[一二三四五六]、/.test(lines[i + 1] ?? "")) return null;
            if (/^[一二三四五六]、/.test(line)) {
                shot = 0;
                return <p key={i} className="font-medium">{line}</p>;
            }
            if (time) shot++;
            return <div key={i} className={!full && time ? "rounded-md border p-2" : ""}>
                {time && <span className="text-xs tabular-nums text-muted-foreground">{!full && "镜头 " + shot + " · "}{time}</span>}
                {onChange ? <Textarea aria-label={time || "提示词正文 " + (i + 1)} readOnly={disabled}
                    className={full ? "min-h-7 rounded-none border-0 px-1 py-0 shadow-none" : "min-h-12"}
                    value={line.slice(time.length)} onChange={e => {
                        lines[i] = time + e.target.value.replace(/[\r\n]+/g, " ");
                        onChange(lines.join("\n"));
                    }} /> : <p className="wrap-anywhere whitespace-pre-wrap">{line.slice(time.length)}</p>}
            </div>;
        })}
    </div>;
}
