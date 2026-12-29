import { formatFen, type VideoOptions } from "@infinite-canvas/yumu-client";

type Choice = NonNullable<VideoOptions["videos"]>[number];

export function videoSpecs(options: VideoOptions | undefined, videoValue: string, directorValue: string, resolution: string, ratio: string, duration?: number) {
    const selected = options?.videos?.find(item => item.value === videoValue);
    const resolutions = options?.resolutions.filter(item => !selected?.resolutions.length || selected.resolutions.includes(item.value)) ?? [];
    const ratios = options?.ratios.filter(item => !selected?.ratios.length || selected.ratios.includes(item)) ?? [];
    const seconds = Math.ceil((duration ?? 0) / 1000);
    const range = selected?.seconds_by_resolution?.[resolution] ?? selected?.seconds;
    const durationError = duration && range && (seconds < range[0] || seconds > range[1])
        ? "所选模型支持 " + range[0] + "～" + range[1] + " 秒，请调整时长或更换模型。"
        : selected?.video_mode === "wan3" && duration && duration > 44997 ? "Wan3 要求原片不足 45 秒。" : "";
    const missingDirector = options?.directors && !options.directors.some(d => d.value === directorValue);
    const canResetDirector = missingDirector && options?.directors?.some(d => d.value === options.default_director);
    const directorError = canResetDirector ? "原分析配置已失效，请在创作设置中更新配置并重新确认方案。"
        : missingDirector ? "平台暂未配置可用的导演模型，请联系管理员。" : "";
    const valid = !durationError && !directorError && resolutions.some(r => r.value === resolution) && ratios.includes(ratio)
        && (!options?.videos || !!selected);
    return { selected, resolutions, ratios, seconds, valid, canResetDirector, issue: valid ? "" : directorError || durationError || "请重新选择可用模型和支持的分辨率、比例。" };
}

export function videoAmount(price: number | undefined, durationMs?: number, unit = "second") {
    if (price == null || !durationMs) return null;
    return price * (unit === "second" ? Math.ceil(durationMs / 1000) : 1);
}

export function videoChoices(options: VideoOptions, value: string, resolution: string, ratio: string) {
    const groups = new Map<string, Choice[]>();
    const selected = options.videos?.find(item => item.value === value);
    const seriesOf = (item: Choice) => item.series || "其他模型";
    for (const item of options.videos ?? []) {
        const key = seriesOf(item);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(item);
    }
    const series = selected ? seriesOf(selected) : "";
    const families = Array.from(groups, ([key, models]) => ({ value: key, label: key + "（" + models.length + "）" }));
    const sizes = (m: Choice) => options.resolutions.map(r => r.value).filter(s => !m.resolutions.length || m.resolutions.includes(s));
    function nextSettings(m: Choice) {
        const available = sizes(m);
        const size = available.includes(resolution) ? resolution : available.includes("720p") ? "720p" : available[0];
        const ratios = options.ratios.filter(r => !m.ratios.length || m.ratios.includes(r));
        return { videoChoice: m.value, resolution: size ?? resolution, ratio: ratios.includes(ratio) ? ratio : ratios[0] ?? ratio };
    }
    const variants = (groups.get(series) ?? []).map(item => {
        const settings = nextSettings(item);
        const size = settings.resolution;
        const fen = item.prices[item.unit === "call" ? "call" : size];
        const rate = fen == null ? "未定价" : formatFen(fen) + (item.unit === "second" ? "/秒" : "/次");
        const name = item.variant || item.label;
        const suffix = size === resolution ? "" : " · " + size.toUpperCase();
        return { value: item.value, label: name + " · " + rate + suffix, settings };
    });
    function chooseSeries(key: string) {
        const list = groups.get(key) ?? [];
        const first = list.find(item => sizes(item).includes(resolution)) ?? list[0];
        return first && nextSettings(first);
    }
    return { families, series, variants, chooseSeries };
}
