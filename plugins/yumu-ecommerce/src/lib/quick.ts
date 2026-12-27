import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { TYPES } from "./types";

export function quickFlow<T extends ReadonlyCanvasNode>(nodes: readonly T[], connections: readonly { fromNodeId: string; toNodeId: string }[]) {
    const only = (type: string) => {
        const found = nodes.filter(node => node.type === type);
        return found.length === 1 ? found[0] : null;
    };
    const video = only(TYPES.referenceVideo);
    const images = only(TYPES.productImages);
    const settings = only(TYPES.generator);
    const review = only(TYPES.review);
    if (!video || !images || !settings || !review || nodes.some(n => n.type === TYPES.directorAgent)) return null;
    const inputs = (id: string) => connections.filter(c => c.toNodeId === id).map(c => c.fromNodeId);
    const sources = inputs(settings.id);
    const parents = inputs(review.id);
    if (sources.length !== 2 || !sources.includes(video.id) || !sources.includes(images.id)
        || parents.length !== 1 || parents[0] !== settings.id) return null;
    return { video, images, settings, review };
}
