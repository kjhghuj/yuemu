// 上游的本地媒体能力：拖入、粘贴或从资产库插入图片、视频、音频后，直接在画布里展示，不经模型生成。
// 悦目助手的素材保存在云端素材库，启动时关闭后这些入口不再注册，也不再提供资产库与提示词库页签。
let open = true;

export const localMediaOpen = () => open;

export function closeLocalMedia() {
    open = false;
}
