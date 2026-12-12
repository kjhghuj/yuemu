// 登录状态：令牌保存在本机，刷新后向后端确认；接口调用统一从 getToken 读取令牌。
import { create } from "zustand";
import { api, ApiError, mockMode, type User } from "../api";

const tokenKey = () => mockMode ? "yumu-mock-token" : "yumu-token";
export const getToken = () => localStorage.getItem(tokenKey());

type AuthState = {
    user: User | null;
    /** 是否已完成登录状态恢复；恢复完成前不渲染需要登录的页面。 */
    ready: boolean;
    restore(): Promise<void>;
    login(email: string, code: string): Promise<void>;
    logout(): Promise<void>;
    /** 登录失效时由接口层调用，路由随即回到登录页。 */
    expire(): void;
};

export const useAuthStore = create<AuthState>((set) => ({
    user: null,
    ready: false,
    async restore() {
        if (getToken()) {
            try {
                const user = await api.me();
                set({ user });
            } catch (error) {
                // 只有后端明确拒绝令牌时才清除；网络异常保留令牌，下次打开时重试。
                if (error instanceof ApiError && error.status === 401) localStorage.removeItem(tokenKey());
                else console.error("[yumu] 恢复登录失败", error);
            }
        }
        set({ ready: true });
    },
    async login(email, code) {
        const { token, user } = await api.login(email, code);
        localStorage.setItem(tokenKey(), token);
        set({ user });
    },
    async logout() {
        try {
            await api.logout();
        } catch (error) {
            console.error("[yumu] 退出登录失败", error);
        }
        localStorage.removeItem(tokenKey());
        set({ user: null });
    },
    expire() {
        localStorage.removeItem(tokenKey());
        set({ user: null });
    },
}));
