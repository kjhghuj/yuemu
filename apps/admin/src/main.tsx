import { startAdmin } from "./startup";

void startAdmin().then(() => import("./bootstrap")).catch((error) => {
    console.error("[yumu-admin] startup failed", error);
    const root = document.getElementById("root")!;
    root.textContent = "暂时无法连接悦目助手，请检查服务端版本和网络后重试。";
    const button = document.createElement("button");
    button.textContent = "重试";
    button.onclick = () => location.reload();
    root.append(button);
});
