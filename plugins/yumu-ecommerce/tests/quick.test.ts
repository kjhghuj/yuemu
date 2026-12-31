import assert from "node:assert/strict";
import { test } from "node:test";
import type { Asset, OutputDraft } from "@infinite-canvas/yumu-client";
import { quickFlow, quickFlows } from "../src/lib/quick";
import { TYPES } from "../src/lib/types";
import { fillWorkflow } from "../src/lib/restore-analysis";
import { read, type GeneratorData, type ProductImagesData } from "../src/lib/node-data";
import { buildWorkflow } from "../src/workflow";

test("快速创作只自动打开唯一流程，多次生成的结果不影响识别", () => {
    const { nodes, connections } = buildWorkflow({ x: 0, y: 0 });
    const extra = { ...nodes[4], id: "another" };
    assert.equal(quickFlow([...nodes, extra], connections)?.review.id, nodes[3].id);
    assert.equal(quickFlow(nodes, connections.slice(1)), null);
    assert.equal(quickFlow([...nodes, { ...extra, type: TYPES.generator }], connections), null);
    assert.equal(quickFlow(nodes, [...connections, { fromNodeId: "other", toNodeId: nodes[3].id }]), null);
});

test("纯文字创作无需素材节点，孤立节点、重复连线仍需在画布处理", () => {
    const { nodes, connections } = buildWorkflow({ x: 0, y: 0 });
    const bare = quickFlow(nodes.slice(2), connections.slice(2));
    assert.equal(bare?.settings.id, nodes[2].id);
    assert.equal(bare?.video, undefined);
    assert.equal(bare?.images, undefined);
    assert.equal(quickFlow(nodes.slice(1), connections.slice(1))?.images?.id, nodes[1].id);
    assert.equal(quickFlow(nodes, connections.slice(2)), null);
    assert.equal(quickFlow(nodes, [...connections, connections[0]]), null);
});

test("多组画布按连线配对素材和审核节点，必须显式选组且不能共用输入", () => {
    const first = buildWorkflow({ x: 0, y: 0 });
    const second = buildWorkflow({ x: 1800, y: 0 });
    const nodes = [...first.nodes, ...second.nodes];
    const connections = [...second.connections, ...first.connections];
    assert.equal(quickFlow(nodes, connections), null);
    assert.deepEqual(quickFlows(nodes, connections).map(group => [group.video?.id, group.images?.id, group.settings.id, group.review.id]),
        [first, second].map(group => group.nodes.slice(0, 4).map(node => node.id)));
    const shared = connections.map(edge => edge.fromNodeId === second.nodes[0].id
        ? { ...edge, fromNodeId: first.nodes[0].id } : edge);
    assert.deepEqual(quickFlows(nodes, shared), []);
    assert.deepEqual(quickFlows(nodes, connections.slice(1)), []);
});

test("同款保留主辅图位置、手工改稿和用途，不能带入历史报价或直接生成", () => {
    const { nodes } = buildWorkflow({ x: 0, y: 0 });
    const assets = ["video", "detail"].map(id => ({ id, status: "ready", expires_at: "2099-01-01" })) as Asset[];
    const draft = {
        request: { project_id: "new", video_asset_id: "video", image_asset_ids: ["main", "detail"],
            market: "PH", language: "en", resolution: "720p", ratio: "9:16", brief: "合并要求" },
        source: { brief: "导演要求", generator_brief: "用户要求", purposes: ["", "细节"] },
        preview: { preview_id: "new-preview", estimated_fen: 600, segments: [{ prompt: "手改口播" }] },
        prompts: ["手改口播"], issue: null,
    } as OutputDraft;
    fillWorkflow(nodes, assets, draft);
    const images = read<ProductImagesData>(nodes[1]).images!;
    assert.ok(images[0].error);
    assert.equal(images[0].assetId, undefined);
    assert.equal(images[1].assetId, "detail");
    assert.equal(images[1].purpose, "细节");
    assert.equal(read<GeneratorData>(nodes[2]).brief, "用户要求");
    const review = read<GeneratorData>(nodes[3]);
    assert.equal(review.director?.brief, "导演要求");
    assert.deepEqual(review.director?.edits, ["手改口播"]);
    assert.equal(review.director?.preview?.estimated_fen, null);
    assert.equal(review.pendingQuoteId, undefined);
    assert.equal(review.pendingKey, undefined);
});
