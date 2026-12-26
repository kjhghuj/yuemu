import { create } from "zustand";
import { api, mockMode, type MemberTerms, type SiteSettings } from "../api";

type Item = { key: string; title: string; category: string; body: string; target: string; created: string;
    seen?: boolean; hidden?: boolean; banner: boolean };
type SiteState = {
    member: MemberTerms | null;
    settings: SiteSettings | null;
    messages: Item[];
    failed: boolean;
    load(): Promise<void>;
    openInbox(owner?: string): void;
    refresh(): Promise<void>;
    mark(keys: string[], action: "seen" | "hidden"): Promise<void>;
};

let owner: string | undefined;
let version = 0;
export const useSiteStore = create<SiteState>((set, get) => ({
    member: null, settings: null, messages: [], failed: false,
    openInbox(id) {
        owner = id;
        set({ member: null, messages: [], failed: false });
        void get().refresh();
    },
    async refresh() {
        const current = ++version;
        if (mockMode) return;
        if (owner) void api.service<MemberTerms | null>("/membership/identity").then(member => {
            if (current === version) set({ member });
        }).catch(() => { if (current === version) set({ member: null }); });
        try {
            const messages = await api.service<Item[]>(owner ? "/inbox" : "/announcements");
            if (current === version) set({ messages, failed: false });
        } catch {
            if (current === version) set({ failed: true, messages: [] });
        }
    },
    async mark(keys, action) {
        const id = owner;
        try {
            if (id) await api.service("/inbox", { keys, action });
            else set({ messages: get().messages.filter(row => !keys.includes(row.key)) });
        } finally {
            if (id && id === owner) await get().refresh();
        }
    },
    async load() {
        try {
            set({ settings: await api.getSiteSettings() });
        } catch (error) {
            console.error("[yumu] 读取网站设置失败", error);
        }
        await get().refresh();
    },
}));
