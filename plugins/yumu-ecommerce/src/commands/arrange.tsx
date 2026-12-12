import { z } from "zod";
import { defineCommand, type CanvasDocumentOp, type PluginCommand } from "@infinite-canvas/plugin-sdk";
import { layoutWorkflow } from "../workflow";

export const arrange = defineCommand({ id: "yumu-ecommerce:arrange", scope: "project", input: z.void(), output: z.void() });

/** 自动布局：把各创作组排回标准位置，接着由菜单把全部节点适配进视野。 */
export const arrangeCommand: PluginCommand<void, void> = {
    command: arrange,
    title: "整理布局",
    run: async (_input, { canvas, signal }) => {
        if (!canvas) throw new Error("请打开项目后再整理布局");
        const { nodes, connections } = canvas.getSnapshot();
        // 已经在标准位置上的节点不动，避免整理一次却留下一步看不见的撤销记录。
        const items = layoutWorkflow(nodes, connections).filter((item) => {
            const node = nodes.find((candidate) => candidate.id === item.id)!;
            return node.position.x !== item.x || node.position.y !== item.y;
        });
        if (items.length) await canvas.transact([{ type: "move_nodes", items }], { signal });
    },
};
