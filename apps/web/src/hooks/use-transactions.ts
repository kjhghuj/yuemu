import { useCallback, useEffect, useState } from "react";
import { api, type Transaction } from "@infinite-canvas/yumu-client";

/** 资金流水：transactions 未定义表示读取中，null 表示暂时无法读取；reload 重新读取。 */
export function useTransactions() {
    const [state, setState] = useState<{ transactions?: Transaction[]; failed?: boolean }>({});
    const reload = useCallback(() => {
        void api.listTransactions().then((transactions) => setState({ transactions }), () => setState({ failed: true }));
    }, []);
    useEffect(() => {
        reload();
    }, [reload]);
    return { transactions: state.failed ? null : state.transactions, reload };
}
