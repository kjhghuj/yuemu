// 网站设置：Logo、公告与客服方式由管理后台维护。
import { create } from "zustand";
import localforage from "localforage";
import { api, environment, type SiteSettings } from "../api";

const notices = localforage.createInstance({ name: "yumu-notices" });
type Inbox = { lastRead?: string; videos: number };
type SiteState = {
    messages: { key: string; title: string; body: string; banner: boolean; hidden?: boolean; target: string }[];
    settings: SiteSettings | null;
    inbox: Inbox;
    load(): Promise<void>;
    openInbox(owner?: string): void;
    videoReady(): void;
    markRead(): Promise<void>;
};

let inboxKey = "";
export const useSiteStore = create<SiteState>((set, get) => ({
    messages: [],
    settings: null,
    inbox: { videos: 0 },
    openInbox(owner) {
        const key = owner ? `${environment}:${owner}` : "";
        inboxKey = key;
        set({ inbox: { videos: 0 } });
        if (!key) return;
        void notices.getItem<string>(key).then((lastRead) => {
            if (key === inboxKey && lastRead && !get().inbox.lastRead) {
                set({ inbox: { ...get().inbox, lastRead } });
            }
        }).catch(() => console.warn("[yumu] 无法读取公告已读状态"));
    },
    videoReady() {
        if (inboxKey) set(({ inbox }) => ({ inbox: { ...inbox, videos: inbox.videos + 1 } }));
    },
    async markRead() {
        const lastRead = get().settings?.announcement || undefined;
        set({ inbox: { lastRead, videos: 0 } });
        if (inboxKey && lastRead) await notices.setItem(inboxKey, lastRead);
    },
    async load() {
        try {
            set({ settings: await api.getSiteSettings() });
            set({ messages: await api.service("/announcements") });
        } catch (error) {
            console.error("[yumu] 读取网站设置失败", error);
        }
    },
}));
