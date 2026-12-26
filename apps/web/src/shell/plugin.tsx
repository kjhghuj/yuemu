// 画布顶栏的站点导航、余额与账户菜单。创作画布沿用上游的画布与独立顶栏，
// 这些内容通过官方扩展点挂进画布顶栏，画布页不再单独叠一条应用顶栏。
import type { PluginApplicationActions } from "@infinite-canvas/plugin-sdk";
import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { applicationActions } from "@infinite-canvas/plugin-sdk/builtin";
import { AccountMenu } from "../components/account-menu";
import { Brand } from "../components/brand";
import { MainNav } from "../components/main-nav";
import { WalletBadge } from "../components/wallet-badge";

function CanvasNav() {
    return (
        <div className="flex shrink-0 items-center gap-1 @3xl:gap-3">
            <Brand variant="canvas" />
            <MainNav variant="canvas" />
            <span aria-hidden className="mx-1 hidden h-4 w-px shrink-0 bg-current/15 @xl:block" />
        </div>
    );
}

const actions: PluginApplicationActions = {
    transform: ({ target, items }) => {
        if (target.variant !== "canvas") return [...items];
        if (target.region === "canvas-leading") {
            return [{ id: "yumu-shell:nav", type: "content", title: "悦目助手导航", content: <CanvasNav /> }, ...items];
        }
        return [
            ...items,
            { id: "yumu-shell:wallet", type: "content", title: "账户余额", content: <WalletBadge variant="canvas" /> },
            { id: "yumu-shell:account", type: "content", title: "账户菜单", content: <AccountMenu variant="canvas" /> },
        ];
    },
};

export default definePlugin({
    contributions: [contribute(applicationActions, { id: "yumu-shell:application-actions", value: actions })],
});
