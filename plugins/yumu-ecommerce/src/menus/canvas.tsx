// 悦目助手画布菜单：收起上游的生成节点与本地资产入口，补上电商视频工作流需要的操作。
import { LayoutTemplate, Maximize, Plus } from "lucide-react";
import type { CanvasNodeDefinition, PluginCanvas, PluginMenu, PluginMenuItem, PluginMenuProps, PluginMenuTarget } from "@infinite-canvas/plugin-sdk";
import { nodeCreate } from "@infinite-canvas/plugin-sdk/builtin";
import { addGroup } from "../commands/add-group";
import { arrange } from "../commands/arrange";
import { generator, productImages, referenceVideo, result } from "../nodes";
import { WORKFLOW_SIZE, fitViewport } from "../workflow";

/** 悦目助手不提供的上游入口：内置生成节点、本地上传资产、画布导出与主页。 */
const closed = new Set(["create:text", "create:image", "create:video", "create:audio", "builtin:upload", "builtin:home", "builtin:export"]);
const nodes = [referenceVideo, productImages, generator, result];

/** 让全部节点完整出现在当前视野内；画布为空时只把原点放回中间。 */
function fitAll(canvas: PluginCanvas) {
    const rect = document.querySelector("[data-canvas-container]")?.getBoundingClientRect();
    if (!rect?.width || !rect?.height) return;
    const { nodes } = canvas.getSnapshot();
    canvas.setViewport(nodes.length ? fitViewport(nodes, rect) : { x: rect.width / 2, y: rect.height / 2, k: 1 });
}

function createItem({ ctx, canvas }: PluginMenuProps, node: CanvasNodeDefinition, target: Extract<PluginMenuTarget, { location: "canvas.connectionCreate" }>): PluginMenuItem {
    return {
        id: `yumu-ecommerce:create:${node.type}`,
        type: "action",
        title: node.title,
        icon: node.icon,
        description: node.description,
        run: () => ctx.commands.execute(nodeCreate, { type: node.type, position: { ...target.position }, connection: { nodeId: target.nodeId, handleType: target.handleType } }, { scope: canvas.scope }),
    };
}

function addGroupItem({ ctx, canvas, target }: PluginMenuProps): PluginMenuItem {
    const position = target.location === "canvas.create" ? target.position : null;
    return {
        id: "yumu-ecommerce:add-group",
        type: "action",
        title: "添加创作组",
        icon: <Plus />,
        description: "参考视频、商品图片、SV 电商视频与生成结果",
        showLabel: true,
        run: () => ctx.commands.execute(addGroup, { origin: position ? { x: position.x - WORKFLOW_SIZE.width / 2, y: position.y - WORKFLOW_SIZE.height / 2 } : undefined }, { scope: canvas.scope }),
    };
}

/** 自动布局只挪动节点，排完后把全部节点适配进当前视野。 */
function arrangeItem({ ctx, canvas }: PluginMenuProps): PluginMenuItem {
    return {
        id: "yumu-ecommerce:arrange",
        type: "action",
        title: "整理布局",
        icon: <LayoutTemplate />,
        description: "把各创作组的节点排回标准位置",
        showLabel: true,
        run: async () => {
            await ctx.commands.execute(arrange, undefined, { scope: canvas.scope });
            fitAll(canvas);
        },
    };
}

export const canvasMenu: PluginMenu = {
    id: "yumu-ecommerce:canvas",
    locations: ["canvas.toolbar", "canvas.create", "canvas.extensions", "canvas.connectionCreate", "canvas.projectMenu", "canvas.zoomControls"],
    transform: (props) => {
        const { target } = props;
        const items = props.items.filter((item) => !closed.has(item.id));
        switch (target.location) {
            case "canvas.toolbar": {
                const index = items.findIndex((item) => item.id === "builtin:create:separator") + 1;
                return [...items.slice(0, index), addGroupItem(props), ...items.slice(index)];
            }
            // 「扩展节点」子菜单只列单个节点，创作组已在外层。
            case "canvas.create":
                return target.extensions ? items : [addGroupItem(props), ...items];
            case "canvas.extensions":
                return [addGroupItem(props), arrangeItem(props), ...items];
            // 上游这里只列内置生成节点，收起后换成电商视频工作流的节点。
            case "canvas.connectionCreate":
                return nodes.map((node) => createItem(props, node, target));
            case "canvas.projectMenu":
                return items.map((item) => item.id === "builtin:projects" ? { ...item, title: "我的项目" } : item);
            case "canvas.zoomControls":
                return items.flatMap((item) => item.id === "builtin:zoom:reset"
                    ? [item, { id: "yumu-ecommerce:fit-all", type: "action" as const, title: "全部适配", icon: <Maximize />, run: () => fitAll(props.canvas) }]
                    : [item]);
            default:
                return items;
        }
    },
};
