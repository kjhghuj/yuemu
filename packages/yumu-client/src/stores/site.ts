// 网站设置：Logo、公告与客服方式由管理后台维护。
import { create } from "zustand";
import { api, type SiteSettings } from "../api";

export const useSiteStore = create<{ settings: SiteSettings | null; load(): Promise<void> }>((set) => ({
    settings: null,
    async load() {
        try {
            set({ settings: await api.getSiteSettings() });
        } catch (error) {
            console.error("[yumu] 读取网站设置失败", error);
        }
    },
}));
