import { create } from "zustand";

type DialogOptions = {
    title: string;
    description: string;
    confirmText: string;
    destructive?: boolean;
    notice?: boolean;
    quote?: { model?: string; label: string; amount: string; original?: string; saving?: string };
};

type Pending = DialogOptions & {
    id: number;
    defaultValue?: string;
    finish: (value: string | null) => void;
};

// 模型适配器和页面共享一个弹窗。并发报价依次确认，取消只结束对应请求。
export const useConfirmationQueue = create<Pending[]>(() => []);
let nextId = 0;

function openDialog(options: DialogOptions, signal?: AbortSignal, defaultValue?: string) {
    return new Promise<string | null>(resolve => {
        if (signal?.aborted) return resolve(null);
        const id = ++nextId;
        const cancel = () => finish(null);
        function finish(value: string | null) {
            signal?.removeEventListener("abort", cancel);
            useConfirmationQueue.setState(queue => queue.filter(item => item.id !== id), true);
            resolve(value);
        }
        signal?.addEventListener("abort", cancel);
        useConfirmationQueue.setState(queue => [...queue, { ...options, id, defaultValue, finish }], true);
    });
}

export async function confirmAction(options: DialogOptions, signal?: AbortSignal) {
    return (await openDialog(options, signal)) !== null;
}

export function promptInput(options: Pick<DialogOptions, "title" | "description" | "confirmText">, defaultValue = "") {
    return openDialog(options, undefined, defaultValue);
}
