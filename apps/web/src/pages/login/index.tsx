import { useState, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { ApiError, api, mockMode, useAuthStore } from "@infinite-canvas/yumu-client";

export default function LoginPage() {
    const user = useAuthStore((state) => state.user);
    const navigate = useNavigate();
    // 登录后回到被拦下的页面。
    const from = (useLocation().state as { from?: string } | null)?.from ?? "/canvas";
    const [email, setEmail] = useState("");
    const [code, setCode] = useState("");
    const [sent, setSent] = useState(false);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<"send" | "login" | null>(null);
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

    const run = async (kind: "send" | "login", action: () => Promise<void>) => {
        setBusy(kind);
        setError("");
        try {
            await action();
        } catch (cause) {
            setError(cause instanceof ApiError ? cause.message : "网络异常，请稍后重试。");
        } finally {
            setBusy(null);
        }
    };
    const sendCode = () => run("send", async () => {
        await api.sendCode(email.trim());
        setSent(true);
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        void run("login", async () => {
            await useAuthStore.getState().login(email.trim(), code.trim());
            navigate(from, { replace: true });
        });
    };

    if (user) return <Navigate to="/canvas" replace />;
    return (
        <div className="mx-auto flex w-full max-w-sm flex-col justify-center px-4 py-6 sm:py-16">
            <h1 className="text-2xl font-semibold tracking-tight">登录悦目助手</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">使用邮箱接收验证码，未注册的邮箱验证后自动创建账号。</p>
            <form onSubmit={submit} className="mt-8 grid gap-5">
                <div className="grid gap-2">
                    <Label htmlFor="login-email">邮箱</Label>
                    <div className="flex flex-col gap-2 min-[400px]:flex-row">
                        <Input id="login-email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
                        <Button type="button" variant="outline" className="shrink-0" disabled={!emailValid || busy !== null} onClick={sendCode}>
                            {busy === "send" ? <LoaderCircle className="size-4 animate-spin" /> : null}{sent ? "重新发送" : "获取验证码"}
                        </Button>
                    </div>
                </div>
                <div className="grid gap-2">
                    <Label htmlFor="login-code">验证码</Label>
                    <Input id="login-code" inputMode="numeric" autoComplete="one-time-code" placeholder="请输入邮件中的验证码" value={code} onChange={(event) => setCode(event.target.value)} required />
                    {sent ? <p className="text-xs text-muted-foreground">{mockMode ? "演示模式不发送邮件，验证码为 123456。" : "验证码已发送，请查收邮件。"}</p> : null}
                </div>
                {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
                <Button type="submit" disabled={busy !== null || !emailValid || !code.trim()}>
                    {busy === "login" ? <LoaderCircle className="size-4 animate-spin" /> : null}登录
                </Button>
            </form>
        </div>
    );
}
