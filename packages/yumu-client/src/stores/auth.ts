// 登录状态：令牌保存在本机，刷新后向后端确认；接口调用统一从 getToken 读取令牌。
import { create } from "zustand";
import { development, api, ApiError, tokenKey, type User } from "../api";

// 页面只用已经确认身份的会话，避免其他标签页换号后把旧画布写入新账号。
let session: string | null = null;
export const getToken = () => session;
// 本机固定账号没有会话令牌，前台与后台分别记住用户主动退出的选择。
const localLogoutKey = () => `${tokenKey}-signed-out`;

type AuthState = {
    user: User | null;
    /** 是否已完成登录状态恢复；恢复完成前不渲染需要登录的页面。 */
    ready: boolean;
    restore(): Promise<void>;
    loginLocal(): Promise<void>;
    login(email: string, code: string): Promise<void>;
    logout(): Promise<void>;
    /** 登录失效时由接口层调用，路由随即回到登录页。 */
    expire(): void;
};

export const useAuthStore = create<AuthState>((set) => ({
    user: null,
    ready: false,
    async restore() {
        if (development) {
            const key = localLogoutKey();
            const user = localStorage.getItem(key) ? null : await api.me();
            // 等待账号信息时，其他标签页也可能已经退出。
            set({ user: localStorage.getItem(key) ? null : user, ready: true });
            return;
        }
        const token = localStorage.getItem(tokenKey);
        session = token;
        if (token) {
            try {
                const user = await api.me();
                if (session === token) set({ user });
            } catch (error) {
                // 只有后端明确拒绝令牌时才清除；网络异常保留令牌，下次打开时重试。
                if (error instanceof ApiError && error.status === 401) {
                    if (session === token) useAuthStore.getState().expire();
                } else console.error("[yumu] 恢复登录失败", error);
            }
        }
        set({ ready: true });
    },
    async loginLocal() {
        if (!development) return;
        const user = await api.me();
        localStorage.removeItem(localLogoutKey());
        set({ user });
    },
    async login(email, code) {
        const { token, user } = await api.login(email, code);
        localStorage.setItem(tokenKey, token);
        session = token;
        set({ user });
    },
    async logout() {
        if (development) {
            localStorage.setItem(localLogoutKey(), "1");
            set({ user: null });
            return;
        }
        const token = session;
        try {
            await api.logout();
        } finally {
            if (session === token) useAuthStore.getState().expire();
        }
    },
    expire() {
        if (localStorage.getItem(tokenKey) === session) localStorage.removeItem(tokenKey);
        session = null;
        set({ user: null });
    },
}));

if (typeof window !== "undefined") window.addEventListener("storage", (event) => {
    if (development && event.key === localLogoutKey() && event.newValue) {
        useAuthStore.setState({ user: null });
    }
    if (session && (event.key === tokenKey || event.key === null) && localStorage.getItem(tokenKey) !== session) {
        useAuthStore.getState().expire();
    }
});
