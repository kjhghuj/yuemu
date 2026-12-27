// 列表结果带有效期，短时间内复用同一次读取；组件通过 useSyncExternalStore 订阅，读取完成即更新。
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthStore } from "@infinite-canvas/yumu-client";

type Entry<T> = { owner?: string; time: number; promise: Promise<T>; value?: T; failed?: boolean; loading?: boolean };

export function createCachedList<T>(load: () => Promise<T>, ttl: number) {
    let entry: Entry<T> | null = null;
    const listeners = new Set<() => void>();
    const notify = () => {
        for (const listener of listeners) listener();
    };
    /** fresh 放弃缓存重新读取，用于等待服务端处理结果后刷新。 */
    const read = (fresh = false, keepPrevious = false) => {
        const owner = useAuthStore.getState().user?.id;
        if (fresh || !entry || entry.owner !== owner || Date.now() - entry.time > ttl || entry.failed) {
            const current: Entry<T> = { owner, time: Date.now(), promise: Promise.resolve(null as T) };
            if (keepPrevious && entry?.owner === owner) current.value = entry?.value;
            current.promise = load().then(
                (value) => {
                    // 读取完成时换成新的条目：订阅方按引用比较快照，就地修改不会触发重绘。
                    if (entry === current) {
                        entry = { ...current, value, loading: false };
                        notify();
                    }
                    return value;
                },
                (error: unknown) => {
                    if (entry === current) {
                        entry = { ...current, failed: true, loading: false };
                        notify();
                    }
                    throw error;
                },
            );
            current.loading = true;
            entry = current;
            notify();
        }
        return entry.promise;
    };
    /** 写入后作废缓存，下次读取重新拉取。 */
    const invalidate = () => {
        entry = null;
    };
    useAuthStore.subscribe((state, previous) => {
        if (state.user?.id === previous.user?.id) return;
        invalidate();
        notify();
    });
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
        const owner = useAuthStore(state => state.user?.id);
        const [state, setState] = useState<{ owner?: string; list?: T | null }>({});
        const revision = useRef(0);
        const loadList = useCallback((fresh: boolean) => {
            if (owner !== useAuthStore.getState().user?.id) return;
            const request = ++revision.current;
            void read(fresh).catch(() => null).then(list => {
                if (request === revision.current) setState({ owner, list });
            });
        }, [owner]);
        const refresh = useCallback(() => loadList(true), [loadList]);
        useEffect(() => {
            loadList(false);
            return () => { revision.current++; };
        }, [loadList]);
        return { list: state.owner === owner ? state.list : undefined, refresh };
    };
    return { read, invalidate, subscribe, snapshot, useList };
}
