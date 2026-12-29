import { apiBase } from "./index";
import { toApiError } from "./http";
import { getToken } from "../stores/auth";

export type RelayModel = {
    model: string;
    public_id: string;
    name: string;
    capability: "text" | "image" | "video" | "audio" | "other" | "3d" | "search" | "upscale" | "asr" | "separation" | "extension";
    video_mode?: "happywan" | "wan3" | null;
    resolutions?: string[];
    ratios?: string[];
    director_verified?: boolean;
    director_upload?: boolean;
    unit: "call" | "image" | "second" | "video_call";
    audio_mode?: "synthesize" | "generate";
    cost: number | null;
    costs?: Record<string, number>;
    auto_costs?: string[];
    published: boolean;
};
export type Relay = {
    id: string;
    name: string;
    has_pricing: boolean;
    can_upload: boolean;
    audio_options: boolean;
    cost_version: string | null;
    enabled: boolean;
    configured: boolean;
    models: RelayModel[];
};

export async function relayRequest<T>(path: string, body?: unknown, method = body ? "POST" : "GET", signal?: AbortSignal): Promise<T> {
    const token = getToken();
    const response = await fetch(apiBase + path, {
        method, signal, cache: "no-store",
        headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw await toApiError(response);
    return response.json();
}

export type RelayRouting = {
    choices: { id: string; label: string; role: "glm" | "analysis" | "wan" | "image" }[];
    glm: string;
    analysis: string;
    wan: string;
    image: string;
};
export const loadRouting = () => relayRequest<RelayRouting>("/admin/relay-routing");
export const saveRouting = ({ glm, analysis, wan, image }: RelayRouting) =>
    relayRequest<RelayRouting>("/admin/relay-routing", { glm, analysis, wan, image }, "PUT");
