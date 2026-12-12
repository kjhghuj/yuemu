import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import CanvasProjectPage from "@infinite-canvas/workbench/pages/canvas/project";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

/** 创作画布入口：云端项目读取失败时给出重试，而不是一直停在加载画面。 */
export default function CanvasEntry() {
    const loadError = useCanvasStore((state) => state.loadError);
    const load = useCanvasStore((state) => state.load);
    if (!loadError) return <CanvasProjectPage />;
    return (
        <main className="flex h-full flex-col items-center justify-center gap-4 bg-background text-foreground">
            <p role="alert" className="text-sm">项目暂时无法读取，请检查网络后重试。</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>重试</Button>
        </main>
    );
}
