import assert from "node:assert/strict";
import { test } from "node:test";
import type { VideoOptions } from "@infinite-canvas/yumu-client";
import { videoAmount, videoChoices, videoSpecs } from "../src/lib/video-choices";

const options: VideoOptions = {
    video_mode: "happywan", model_id: "a", min_duration_ms: 2000, max_duration_ms: 45000,
    markets: [], languages: [], ratios: ["16:9", "9:16"], priced_resolutions: ["480p", "720p"],
    resolutions: ["480p", "720p", "1080p"].map(value => ({ value, label: value })),
    videos: [
        { value: "a", label: "A", series: "HappyWan", variant: "标准", unit: "second", prices: { "480p": 12 }, resolutions: ["480p"], ratios: [] },
        { value: "b", label: "B", series: "Seedance 2.6", variant: "经济", unit: "second", prices: { "720p": 26 }, resolutions: ["720p"], ratios: [] },
        { value: "c", label: "C", series: "Seedance 2.6", variant: "快速", unit: "video_call", prices: { "1080p": 500 }, resolutions: ["1080p"], ratios: ["16:9"] },
    ],
};

test("系列切换仅列出对应版本，保留支持的规格，为不支持的规格提示替代值", () => {
    const first = videoChoices(options, "a", "480p", "9:16");
    assert.equal(first.families.length, 2);
    assert.deepEqual(first.chooseSeries("Seedance 2.6"), { videoChoice: "b", resolution: "720p", ratio: "9:16" });
    const next = videoChoices(options, "b", "720p", "9:16");
    assert.equal(next.series, "Seedance 2.6");
    assert.deepEqual(next.variants.map(v => v.value), ["b", "c"]);
    assert.match(next.variants[0].label, /0\.26\/秒/);
    assert.match(next.variants[1].label, /5\.00\/次.*1080P/);
    assert.deepEqual(next.variants[1].settings, { videoChoice: "c", resolution: "1080p", ratio: "16:9" });
    assert.equal(videoChoices(options, "removed", "720p", "9:16").variants.length, 0);
});

test("创作入口拒绝停用模型、错误比例和超长原片，未定价仍可设计", () => {
    const limited: VideoOptions = { ...options, videos: [{ ...options.videos![2], prices: {}, seconds: [2, 10] }] };
    assert.equal(videoSpecs(limited, "removed", "", "1080p", "16:9", 5000).valid, false);
    assert.equal(videoSpecs(limited, "c", "", "1080p", "9:16", 5000).valid, false);
    assert.match(videoSpecs(limited, "c", "", "1080p", "16:9", 10001).issue, /2～10/);
    assert.equal(videoSpecs(limited, "c", "", "1080p", "16:9", 10000).valid, true);
});

test("按次与按秒预估分别计算，缺价不报价", () => {
    assert.equal(videoAmount(238, 13434, "video_call"), 238);
    assert.equal(videoAmount(238, 13434, "call"), 238);
    assert.equal(videoAmount(26, 13434, "second"), 364);
    assert.equal(videoAmount(undefined, 13434, "second"), null);
});
