import { lookup } from "node:dns/promises";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import type { AxiosRequestConfig, LookupAddressEntry } from "axios";
import ipaddr from "ipaddr.js";

type Access = "public" | "storage" | "channel";

function allowedAddress(address: string, access: Access) {
    const range = ipaddr.process(address).range();
    return range === "unicast"
        || access !== "public" && (range === "private" || range === "uniqueLocal")
        || access === "channel" && range === "loopback";
}

function allowedTarget(url: URL, access: Access) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    return !ipaddr.isValid(host) || allowedAddress(host, access);
}

/** 只允许已配置的目标使用内网，跨源跳转后不再沿用该权限。 */
export function networkTarget(target: URL, access: Access): AxiosRequestConfig | null {
    if (!allowedTarget(target, access)) return null;
    return {
        url: target.href, proxy: false, httpAgent: new HttpAgent(), httpsAgent: new HttpsAgent(),
        // 在实际建连时校验所有解析结果，避免检查与连接各做一次 DNS 解析。
        async lookup(host: string): Promise<[LookupAddressEntry[]]> {
            const addresses = await lookup(host, { all: true });
            if (!addresses.length || addresses.some(({ address }) => !allowedAddress(address, access))) throw new Error("NETWORK_TARGET_DENIED");
            return [addresses.map(({ address, family }) => ({ address, family: family === 4 ? 4 : 6 }))];
        },
        beforeRedirect(options) {
            const next = new URL(options.href);
            if (next.origin !== target.origin) access = "public";
            if (!allowedTarget(next, access)) throw new Error("NETWORK_TARGET_DENIED");
        },
    };
}
