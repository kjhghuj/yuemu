import { z } from "zod";
import { defineCommand, type PluginCanvas, type CanvasDocumentOp, type PluginCommand } from "@infinite-canvas/plugin-sdk";
import { GROUP_GAP, MARGIN, WORKFLOW_SIZE, buildWorkflow } from "../workflow";

export const addGroup = defineCommand({
    id: "yumu-ecommerce:add-group",
    scope: "project",
    input: z.object({ origin: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional() }).strict(),
    output: z.array(z.string()),
});

type Input = z.infer<typeof addGroup.input>;

export const addGroupCommand: PluginCommand<Input, string[]> = {
    command: addGroup,
    title: "添加创作组",
    run: async (input, { canvas, signal }) => {
        if (!canvas) throw new Error("请打开项目后再添加创作组");
        return insertGroup(canvas, signal, input.origin);
    },
};

export async function insertGroup(canvas: PluginCanvas, signal: AbortSignal, origin?: Input["origin"],
    prepare?: (nodes: ReturnType<typeof buildWorkflow>["nodes"]) => void) {
    const snapshot = canvas.getSnapshot();
    if (!origin) {
        // 画布上已有内容时放在最右侧节点的右边，否则放在当前视野的左上角。
        const right = Math.max(...snapshot.nodes.map((node) => node.position.x + node.width));
        const top = Math.min(...snapshot.nodes.map((node) => node.position.y));
        const { x, y, k } = snapshot.viewport;
        origin = snapshot.nodes.length ? { x: right + GROUP_GAP, y: top } : { x: (MARGIN - x) / k, y: (MARGIN - y) / k };
    }
    const { nodes, connections } = buildWorkflow(origin);
    prepare?.(nodes);
    await canvas.transact([
        ...nodes.map((node): CanvasDocumentOp => ({ type: "add_node", node })),
        ...connections.map((connection): CanvasDocumentOp => ({ type: "connect_nodes", connection })),
    ], { signal });
    // 新创作组没有完整落在视野内时平移画布，缩放保持不变。
    signal.throwIfAborted();
    const rect = document.querySelector("[data-canvas-container]")?.getBoundingClientRect();
    const { x, y, k } = canvas.getSnapshot().viewport;
    if (rect) {
        const left = (origin.x - MARGIN) * k + x;
        const top = (origin.y - MARGIN) * k + y;
        const right = (origin.x + WORKFLOW_SIZE.width - MARGIN) * k + x;
        const bottom = (origin.y + WORKFLOW_SIZE.height - MARGIN) * k + y;
        if (left < 0 || top < 0 || right > rect.width || bottom > rect.height) {
            canvas.setViewport({ x: x + rect.width / 2 - (left + right) / 2, y: y + rect.height / 2 - (top + bottom) / 2, k });
        }
    }
    return nodes.map((node) => node.id);
}
