import type { CanvasConnection, CanvasNodeData, CanvasNodeDefinition, CanvasNodeMetadata, Position } from "@infinite-canvas/plugin-sdk";

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function buildNode(definition: CanvasNodeDefinition, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    return {
        id: `${definition.type.split(":")[1]}-${uid()}`,
        type: definition.type,
        title: definition.title,
        position,
        width: definition.defaultSize.width,
        height: definition.defaultSize.height,
        metadata: { ...definition.defaultMetadata, ...metadata },
    };
}

export const connect = (fromNodeId: string, toNodeId: string): CanvasConnection => ({ id: `connection-${uid()}`, fromNodeId, toNodeId });
