import type { Express } from "express";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import axios from "axios";
import { objectStorageTarget } from "@infinite-canvas/model-runtime/object-storage";
import type { WorkspaceConfig } from "@infinite-canvas/shared/workspace-config";
import type { FsStorage } from "../storage/fs-storage.js";
import { networkTarget } from "../utils/network.js";

const requestHeaders = new Set(["accept", "accept-language", "authorization", "content-type", "depth", "range", "if-none-match", "if-modified-since", "if-match", "if-unmodified-since", "x-amz-date", "x-amz-content-sha256", "x-amz-security-token"]);
const responseHeaders = ["content-type", "content-range", "accept-ranges", "etag", "last-modified"];
const failure = { error: { code: "NETWORK_REQUEST_FAILED", message: "请求未完成，请检查目标地址、登录信息或网络连接后重试。" } };

async function savedTarget(storage: FsStorage, target: URL, sync: boolean) {
    const workspace = await storage.read<WorkspaceConfig>("privateConfig", "workspace");
    if (!sync) {
        const config = workspace?.value?.objectStorage;
        if (!config?.bucket || !URL.canParse(config.endpoint)) return false;
        const base = objectStorageTarget(config, "references/");
        return base.origin === target.origin && target.pathname.startsWith(base.pathname);
    }
    return Object.values(workspace?.value?.syncConnections ?? {}).some((entries) => Object.values(entries).some(({ url }) => {
        if (!URL.canParse(url)) return false;
        const base = new URL(url);
        return base.origin === target.origin && target.pathname.startsWith(base.pathname.replace(/\/+$/, "") + "/");
    }));
}

export function mountNetwork(app: Express, storage: FsStorage) {
    app.all(["/api/network", "/api/network/sync"], async (req, res) => {
        const scoped = /^\/api\/network\/sync\/?$/i.test(req.path);
        if (scoped) res.setHeader("x-canvas-sync-proxy", "1");
        if (typeof req.query.url !== "string" || !URL.canParse(req.query.url)) return void res.status(400).json(failure);
        const target = new URL(req.query.url);
        const configured = scoped || req.method === "PUT";
        const destination = networkTarget(target, configured ? "storage" : "public");
        if (!destination) return void res.status(400).json(failure);
        if (configured ? !await savedTarget(storage, target, scoped) : !["GET", "HEAD"].includes(req.method)) return void res.status(403).json(failure);
        const controller = new AbortController();
        req.on("aborted", () => controller.abort());
        res.on("close", () => { if (!res.writableEnded) controller.abort(); });
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(req.headers)) {
            if ((requestHeaders.has(name) || scoped && name === "cache-control") && typeof value === "string") headers[name] = value;
        }
        try {
            const upstream = await axios.request<Readable>({
                ...destination, method: req.method, headers,
                ...(configured || req.query.redirect === "manual" ? { maxRedirects: 0 } : {}),
                data: req.headers["content-length"] || req.headers["transfer-encoding"] ? req : undefined,
                responseType: "stream", validateStatus: () => true, signal: controller.signal,
            });
            res.status(upstream.status);
            res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
            if (upstream.status >= 400) {
                upstream.data.destroy();
                return void res.json(failure);
            }
            for (const name of responseHeaders) {
                const value = upstream.headers[name];
                if (typeof value === "string") res.setHeader(name, value);
            }
            await pipeline(upstream.data, res, { signal: controller.signal });
        } catch {
            if (controller.signal.aborted) return;
            if (res.headersSent) res.destroy();
            else res.status(502).json(failure);
        }
    });
}
