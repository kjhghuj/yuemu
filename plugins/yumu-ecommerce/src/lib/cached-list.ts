// 列表结果带有效期，短时间内复用同一次读取；组件通过 useSyncExternalStore 订阅，读取完成即更新。
import { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "@infinite-canvas/yumu-client";

type Entry<T> = { owner?: string; time: number; promise: Promise<T>; value?: T; failed?: boolean };

export function createCachedList<T>(load: () => Promise<T>, ttl: number) {
    let entry: Entry<T> | null = null;
    const listeners = new Set<() => void>();
    const notify = () => {
        for (const listener of listeners) listener();
    };
    /** fresh 放弃缓存重新读取，用于等待服务端处理结果后刷新。 */
    const read = (fresh = false) => {
        const owner = useAuthStore.getState().user?.id;
        if (fresh || !entry || entry.owner !== owner || Date.now() - entry.time > ttl || entry.failed) {
            const current: Entry<T> = { owner, time: Date.now(), promise: Promise.resolve(null as T) };
            current.promise = load().then(
                (value) => {
                    // 读取完成时换成新的条目：订阅方按引用比较快照，就地修改不会触发重绘。
                    if (entry === current) {
                        entry = { ...current, value };
                        notify();
                    }
                    return value;
                },
                (error: unknown) => {
                    if (entry === current) {
                        entry = { ...current, failed: true };
                        notify();
                    }
                    throw error;
                },
            );
            entry = current;
            notify();
        }
        return entry.promise;
    };
    /** 写入后作废缓存，下次读取重新拉取。 */
    const invalidate = () => {
        entry = null;
    };
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };
    /** 以键是否存在决定是否已有读取；条目在读取开始和结束时各换一次，两次之间保持同一引用。 */
    const snapshot = (key?: string | null) => (key && entry?.owner === useAuthStore.getState().user?.id ? entry : null);
    /** 整个列表的读取状态：list 未定义表示读取中，null 表示暂时无法读取；refresh 放弃缓存重新读取，期间保留上一次的结果。 */
    const useList = () => {
        const [state, setState] = useState<{ list?: T; failed?: boolean }>({});
        const refresh = useCallback(() => {
            void read(true).then((list) => setState({ list }), () => setState({ failed: true }));
        }, []);
        useEffect(() => {
            void read().then((list) => setState({ list }), () => setState({ failed: true }));
        }, []);
        return { list: state.failed ? null : state.list, refresh };
    };
    return { read, invalidate, subscribe, snapshot, useList };
}
