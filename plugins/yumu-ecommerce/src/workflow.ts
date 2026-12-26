import type { CanvasConnection, ReadonlyCanvasNode, Position, ViewportTransform } from "@infinite-canvas/plugin-sdk";
import { generator, review, productImages, referenceVideo, result } from "./nodes";
import { buildNode, connect } from "./lib/node-build";

/** 创作组占位：参考视频与商品图片在左，创作设置与审核居中，生成结果在右，四周留出间距。 */
const GAP = 60;
export const MARGIN = 60;
/** 生成结果比 创作设置下移一点，连线更顺。 */
const OUTPUT_OFFSET = 40;
/** 创作组之间的间距：「添加创作组」把新组放在已有内容右边，自动布局时各组也按这个间距排开。 */
export const GROUP_GAP = MARGIN * 2 + 40;

export function buildWorkflow(origin: Position) {
    const reference = buildNode(referenceVideo, origin);
    const images = buildNode(productImages, { x: origin.x, y: origin.y + reference.height + GAP });
    const video = buildNode(generator, { x: origin.x + reference.width + GAP, y: origin.y });
    const plan = buildNode(review, { x: video.position.x + video.width + GAP, y: origin.y });
    const output = buildNode(result, { x: plan.position.x + plan.width + GAP, y: origin.y + OUTPUT_OFFSET });
    return {
        nodes: [reference, images, video, plan, output],
        connections: [connect(reference.id, video.id), connect(images.id, video.id), connect(video.id, plan.id), connect(plan.id, output.id)],
    };
}

/** 一组创作节点的整体尺寸，含四周留白。 */
export const WORKFLOW_SIZE = {
    width: referenceVideo.defaultSize.width + generator.defaultSize.width + review.defaultSize.width + result.defaultSize.width + GAP * 3 + MARGIN * 2,
    height: Math.max(generator.defaultSize.height, review.defaultSize.height, referenceVideo.defaultSize.height + GAP + productImages.defaultSize.height) + MARGIN * 2,
};

/** 自动布局时左列的上下顺序。 */
const inputOrder = [referenceVideo.type, productImages.type];
const inputRank = (node: ReadonlyCanvasNode) => {
    const index = inputOrder.indexOf(node.type);
    return index === -1 ? inputOrder.length : index;
};

/** 自动布局：创作设置的输入排在左列、自己在中间、生成结果在右列，创作组从左到右依次排开；没连进创作组的节点保持不动。 */
export function layoutWorkflow(nodes: readonly ReadonlyCanvasNode[], connections: readonly CanvasConnection[]) {
    const placed = new Set<string>();
    const items: Array<{ id: string; x: number; y: number }> = [];
    let left = Math.round(Math.min(...nodes.map((node) => node.position.x)));
    const top = Math.round(Math.min(...nodes.map((node) => node.position.y)));
    /** 从 (x, y) 起自上而下排成一列，返回这一列的宽度。 */
    const column = (members: ReadonlyCanvasNode[], x: number, y: number) => {
        for (const node of members) {
            placed.add(node.id);
            items.push({ id: node.id, x, y });
            y += node.height + GAP;
        }
        return Math.max(0, ...members.map((node) => node.width));
    };
    /** 与 video 相连、且还没排进前面创作组的节点；输入固定参考视频在上、商品图片在下，其余相连节点按类型排在后面。 */
    const linked = (video: ReadonlyCanvasNode, side: "inputs" | "outputs") => connections
        .filter((connection) => (side === "inputs" ? connection.toNodeId : connection.fromNodeId) === video.id)
        .map((connection) => nodes.find((node) => node.id === (side === "inputs" ? connection.fromNodeId : connection.toNodeId)))
        .filter((node): node is ReadonlyCanvasNode => node !== undefined && !placed.has(node.id))
        .sort((a, b) => (side === "inputs" ? inputRank(a) - inputRank(b) : 0) || a.position.y - b.position.y);
    for (const video of nodes.filter((node) => node.type === generator.type).sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y)) {
        const inputWidth = column(linked(video, "inputs"), left, top);
        const x = left + (inputWidth ? inputWidth + GAP : 0);
        placed.add(video.id);
        items.push({ id: video.id, x, y: top });
        const plans = linked(video, "outputs");
        const width = column(plans, x + video.width + GAP, top);
        const results = plans.flatMap((plan) => linked(plan, "outputs"));
        const outputWidth = width + (results.length ? GAP + column([...new Set(results)], x + video.width + width + GAP * 2, top + OUTPUT_OFFSET) : 0);
        left = x + video.width + (outputWidth ? GAP + outputWidth : 0) + GROUP_GAP;
    }
    return items;
}

/** 节点与画布边缘的留白，按屏幕像素计，为悬浮的顶栏与底栏让出位置。 */
const FIT_PADDING = 80;
/** 手机窄屏首次进入时不再整体缩小，保持可读的缩放：整组节点缩得太小会看不清也不好点按。 */
const PHONE_WIDTH = 640;
const OPEN_ZOOM = 0.75;

/** 让全部节点完整出现在给定大小的视野内并居中，缩放不超过 100%。 */
export function fitViewport(nodes: readonly Pick<ReadonlyCanvasNode, "position" | "width" | "height">[], size: { width: number; height: number }): ViewportTransform {
    const left = Math.min(...nodes.map((node) => node.position.x));
    const top = Math.min(...nodes.map((node) => node.position.y));
    const right = Math.max(...nodes.map((node) => node.position.x + node.width));
    const bottom = Math.max(...nodes.map((node) => node.position.y + node.height));
    const k = Math.min(1, (size.width - FIT_PADDING * 2) / (right - left), (size.height - FIT_PADDING * 2) / (bottom - top));
    return { x: size.width / 2 - ((left + right) / 2) * k, y: size.height / 2 - ((top + bottom) / 2) * k, k };
}

/** 首次进入画布的视野：整组放得下就居中显示；手机窄屏放不下时保持可读的缩放，从左上角开始看。 */
export function openViewport(nodes: readonly Pick<ReadonlyCanvasNode, "position" | "width" | "height">[], size: { width: number; height: number }): ViewportTransform {
    const fitted = fitViewport(nodes, size);
    if (size.width >= PHONE_WIDTH || fitted.k >= OPEN_ZOOM) return fitted;
    const left = Math.min(...nodes.map((node) => node.position.x));
    const top = Math.min(...nodes.map((node) => node.position.y));
    return { x: (MARGIN - left) * OPEN_ZOOM, y: FIT_PADDING - top * OPEN_ZOOM, k: OPEN_ZOOM };
}
