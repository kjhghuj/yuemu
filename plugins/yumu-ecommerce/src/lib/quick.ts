import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { TYPES } from "./types";
import { read, type GeneratorData, type ResultData } from "./node-data";
import type { RecordItem } from "./video-history";

type Connections = readonly { fromNodeId: string; toNodeId: string }[];
const inputTypes = new Set<string>([TYPES.referenceVideo, TYPES.productImages, TYPES.generator]);

/** 素材节点可缺省。共用输入、重复类型或孤立的创作节点仍交给画布处理。 */
export function quickFlows<T extends ReadonlyCanvasNode>(nodes: readonly T[], connections: Connections) {
    const flows: { video?: T; images?: T; settings: T; review: T }[] = [];
    if (nodes.some(node => node.type === TYPES.directorAgent)) return flows;
    const byId = new Map(nodes.map(node => [node.id, node]));
    const remaining = new Set(nodes.filter(node => inputTypes.has(node.type)).map(node => node.id));
    const inputs = (id: string) => connections.filter(c => c.toNodeId === id).map(c => byId.get(c.fromNodeId));
    for (const review of nodes) {
        if (review.type !== TYPES.review) continue;
        const parents = inputs(review.id);
        const settings = parents[0];
        if (parents.length !== 1 || settings?.type !== TYPES.generator) return [];
        const sources = inputs(settings.id);
        const video = sources.find(node => node?.type === TYPES.referenceVideo);
        const images = sources.find(node => node?.type === TYPES.productImages);
        if (sources.length !== Number(!!video) + Number(!!images)) return [];
        if (!remaining.delete(settings.id) || (video && !remaining.delete(video.id)) || (images && !remaining.delete(images.id))) return [];
        flows.push({ video, images, settings, review });
    }
    return remaining.size ? [] : flows;
}

/** 只有一组时，列表和历史入口才自动选择它。 */
export function quickFlow<T extends ReadonlyCanvasNode>(nodes: readonly T[], connections: Connections) {
    const flows = quickFlows(nodes, connections);
    return flows.length === 1 ? flows[0] : null;
}

/** 导演订单按审核、历史和结果的实际绑定归组，直接生成按创作设置节点归组。 */
export function inQuickGroup(flow: { settings: ReadonlyCanvasNode; review: ReadonlyCanvasNode }, results: readonly ReadonlyCanvasNode[]) {
    const review = read<GeneratorData>(flow.review);
    const jobs = new Set([review.jobId, ...(review.history ?? []).map(version => version.jobId)]);
    for (const result of results) {
        if (result.type !== TYPES.result) continue;
        const data = read<ResultData>(result);
        jobs.add(data.directJobId ?? data.jobId);
    }
    return (item: RecordItem) => "taskId" in item ? item.node_id === flow.settings.id :
        jobs.has(item.job_id) || (!!review.pendingQuoteId && "quote_id" in item && review.pendingQuoteId === item.quote_id);
}
