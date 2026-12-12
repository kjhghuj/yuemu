// 账户余额：报价、发起任务、兑换后都会刷新，顶部余额与节点报价共用。
import { create } from "zustand";
import { api, type Wallet } from "../api";
import { useAuthStore } from "./auth";

type WalletState = { availableFen: number; frozenFen: number; refresh(): Promise<void>; apply(wallet: Wallet): void };

export const useWalletStore = create<WalletState>((set) => ({
    availableFen: 0,
    frozenFen: 0,
    async refresh() {
        if (!useAuthStore.getState().user) return set({ availableFen: 0, frozenFen: 0 });
        try {
            const wallet = await api.getWallet();
            set({ availableFen: wallet.available_fen, frozenFen: wallet.frozen_fen });
        } catch (error) {
            console.error("[yumu] 读取余额失败", error);
        }
    },
    /** 兑换接口直接返回最新余额，不必再读一次。 */
    apply(wallet) {
        set({ availableFen: wallet.available_fen, frozenFen: wallet.frozen_fen });
    },
}));
