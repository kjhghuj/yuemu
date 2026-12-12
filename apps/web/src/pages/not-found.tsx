import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Link } from "react-router-dom";

export default function NotFoundPage() {
    return (
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background px-4 text-center text-foreground">
            <p className="text-5xl font-semibold tracking-tight">404</p>
            <p className="text-sm text-muted-foreground">页面不存在或已被移除。</p>
            <Button asChild variant="outline"><Link to="/">返回首页</Link></Button>
        </main>
    );
}
