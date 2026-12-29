// 浏览器本地去重：按服务器导出规则删帧、1.05 倍变速并居中放大裁切，帧与 AudioData 随用随释放。
import {
    ALL_FORMATS, AppendOnlyStreamTarget, AudioBufferSink, AudioBufferSource as MediabunnyAudioSource,
    BlobSource, CanvasSource, Input, type InputAudioTrack, Mp4OutputFormat, Output, Quality,
    VideoSampleSink, canEncodeAudio, canEncodeVideo,
} from "mediabunny";
import { processOffline } from "@soundtouchjs/audio-worklet";
import processorUrl from "@soundtouchjs/audio-worklet/processor?url";

const FPS = 30;
const SAMPLE_RATE = 48_000;
const SPEED = 1.05;

export class DedupUnsupportedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DedupUnsupportedError";
    }
}

export type DedupProgress = { stage: string; fraction: number };

function assertActive(signal: AbortSignal) {
    if (signal.aborted) throw new DOMException("已取消", "AbortError");
}

function unsupported(message: string): never {
    throw new DedupUnsupportedError(message);
}

export async function deduplicateInBrowser(
    blob: Blob,
    size: { width: number; height: number } | undefined,
    signal: AbortSignal,
    onProgress: (progress: DedupProgress) => void,
): Promise<Blob> {
    assertActive(signal);
    if (typeof VideoDecoder === "undefined" || typeof VideoEncoder === "undefined"
        || typeof AudioDecoder === "undefined" || typeof AudioEncoder === "undefined"
        || typeof OffscreenCanvas === "undefined" || typeof OfflineAudioContext === "undefined") {
        unsupported("当前浏览器不支持视频去重所需能力");
    }
    onProgress({ stage: "读取原片", fraction: 0.03 });
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
    try {
        const videoTrack = await input.getPrimaryVideoTrack();
        if (!videoTrack) unsupported("原片没有可读取的视频轨");
        if (!(await videoTrack.canDecode())) unsupported("当前设备无法解码原片视频");
        const width = size?.width ?? await videoTrack.getDisplayWidth();
        const height = size?.height ?? await videoTrack.getDisplayHeight();
        const stats = await videoTrack.computePacketStats();
        const frames = stats.packetCount;
        if (!Number.isFinite(stats.averagePacketRate) || Math.abs(stats.averagePacketRate - FPS) > 0.05) {
            unsupported("原片帧率不是标准 30 帧");
        }
        if (!Number.isInteger(frames) || frames < 12 || width < 2 || height < 2) unsupported("原片画面信息异常");
        assertActive(signal);

        const audioTrack = await input.getPrimaryAudioTrack();
        let audioInfo: { channels: number; sampleRate: number } | null = null;
        if (audioTrack) {
            if (!(await audioTrack.canDecode())) unsupported("当前设备无法解码原片音频");
            audioInfo = { channels: await audioTrack.getNumberOfChannels(), sampleRate: await audioTrack.getSampleRate() };
            if (audioInfo.sampleRate !== SAMPLE_RATE || audioInfo.channels < 1 || audioInfo.channels > 2) {
                unsupported("原片音轨规格不在浏览器处理范围内");
            }
        }
        const targetBitrate = Math.max(2_000_000, Math.round((stats.averageBitrate || 4_000_000) * SPEED));
        const videoEncoder = await canEncodeVideo("avc", { width, height, bitrate: targetBitrate, frameRate: FPS * SPEED });
        if (!videoEncoder) unsupported("当前浏览器无法编码 H.264 视频");
        if (audioInfo && !(await canEncodeAudio("aac", {
            numberOfChannels: audioInfo.channels, sampleRate: SAMPLE_RATE, bitrate: 128_000,
        }))) {
            unsupported("当前浏览器无法编码 AAC 音频");
        }

        // 与服务器 export_variant 一致：分成 5～7 个时间区，每区随机删一帧，保留首尾和区间边界。
        const count = Math.floor(Math.random() * 3) + 5;
        const removed = new Set<number>();
        for (let index = 0; index < count; index++) {
            const start = Math.floor(index * frames / count) + 1;
            const stop = Math.floor((index + 1) * frames / count) - 1;
            if (stop <= start) unsupported("原片太短，无法按现有规则分区删帧");
            removed.add(start + Math.floor(Math.random() * (stop - start)));
        }
        const duration = frames / FPS / SPEED;
        const remaining = frames - removed.size;
        const frameDuration = duration / remaining;
        const samples = Math.round(duration * SAMPLE_RATE);

        const parts: Blob[] = [];
        const target = new AppendOnlyStreamTarget(new WritableStream<Uint8Array>({
            write(chunk) {
                assertActive(signal);
                parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
            },
        }));
        const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target });
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) unsupported("当前设备无法创建画布");
        const videoSource = new CanvasSource(canvas, {
            codec: "avc", quality: new Quality({ bitrate: targetBitrate }), keyFrameInterval: 2,
        });
        output.addVideoTrack(videoSource, { frameRate: 1 / frameDuration });
        const audioSource = audioTrack
            ? new MediabunnyAudioSource({ codec: "aac", quality: new Quality({ bitrate: 128_000 }) })
            : null;
        if (audioSource) output.addAudioTrack(audioSource);

        const scaledWidth = Math.ceil(width * SPEED / 2) * 2;
        const scaledHeight = Math.ceil(height * SPEED / 2) * 2;
        const offsetX = (width - scaledWidth) / 2;
        const offsetY = (height - scaledHeight) / 2;
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";

        await output.start();
        try {
            if (audioSource && audioTrack && audioInfo) {
                onProgress({ stage: "调整音频速度", fraction: 0.12 });
                await audioSource.add(await processAudio(audioTrack, audioInfo.channels, samples, signal));
                audioSource.close();
            }
            assertActive(signal);
            onProgress({ stage: "处理画面并编码", fraction: 0.3 });
            const sink = new VideoSampleSink(videoTrack);
            let sourceIndex = 0;
            let outputIndex = 0;
            for await (const sample of sink.samples()) {
                try {
                    assertActive(signal);
                    if (!removed.has(sourceIndex)) {
                        context.fillStyle = "#000";
                        context.fillRect(0, 0, width, height);
                        sample.draw(context, offsetX, offsetY, scaledWidth, scaledHeight);
                        await videoSource.add(outputIndex * frameDuration, frameDuration);
                        outputIndex += 1;
                    }
                    sourceIndex += 1;
                } finally {
                    sample.close();
                }
                if (sourceIndex % 6 === 0 || sourceIndex === frames) {
                    onProgress({ stage: "处理画面并编码", fraction: 0.3 + 0.65 * sourceIndex / frames });
                }
            }
            if (sourceIndex !== frames || outputIndex !== remaining) unsupported("原片帧数与读取结果不一致");
            assertActive(signal);
            onProgress({ stage: "封装 MP4", fraction: 0.97 });
            await output.finalize();
            assertActive(signal);
            if (!parts.length) throw new Error("浏览器没有生成视频文件");
            return new Blob(parts, { type: "video/mp4" });
        } catch (error) {
            if (output.state !== "finalized" && output.state !== "canceled") await output.cancel().catch(() => undefined);
            throw error;
        }
    } catch (error) {
        if (error instanceof DedupUnsupportedError || (error instanceof DOMException && error.name === "AbortError")) throw error;
        if (error instanceof TypeError || error instanceof RangeError) throw new DedupUnsupportedError("当前设备无法完成视频去重");
        throw error;
    } finally {
        input.dispose();
    }
}

async function processAudio(track: InputAudioTrack, channels: number, samples: number, signal: AbortSignal) {
    // SoundTouch 输出长度为 ceil(输入采样数 / SPEED)，在解码时直接裁齐或补静音。
    const length = Math.floor(samples * SPEED);
    const input = new AudioBuffer({ length, numberOfChannels: channels, sampleRate: SAMPLE_RATE });
    let copied = false;
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
        assertActive(signal);
        const offset = Math.round(timestamp * SAMPLE_RATE);
        if (offset >= length) break;
        if (offset + buffer.length <= 0) continue;
        for (let channel = 0; channel < channels; channel++) {
            const data = buffer.getChannelData(channel).subarray(Math.max(0, -offset), length - offset);
            input.getChannelData(channel).set(data, Math.max(0, offset));
        }
        copied = true;
    }
    if (!copied) unsupported("浏览器无法读取原片音轨");
    const processed = await processOffline({ input, processorUrl, playbackRate: SPEED, pitch: 1 });
    assertActive(signal);
    return processed;
}
