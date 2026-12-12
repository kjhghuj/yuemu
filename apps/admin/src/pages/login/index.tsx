import { useState, type FormEvent } from "react";
import { LoaderCircle, Play } from "lucide-react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { admin, ApiError, api, mockMode, useAuthStore } from "@infinite-canvas/yumu-client";
import { frontUrl } from "../../components/admin-ui";

export function VerifyAdmin() {
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const verify = async (event: FormEvent) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await admin.verify(code);
            const user = await api.me();
            useAuthStore.setState({ user });
        } catch (cause) {
            setError(cause instanceof ApiError ? cause.message : "验证失败，请检查网络后重试。");
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="grid min-h-dvh place-items-center bg-background px-4 text-foreground">
            <form onSubmit={verify} className="grid w-full max-w-sm gap-5">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">管理员二次验证</h1>
                    <p className="mt-2 text-sm text-muted-foreground">请输入身份验证器中当前显示的六位动态码。</p>
                </div>
                <div className="grid gap-2">
                    <Label htmlFor="admin-otp">动态码</Label>
                    <Input id="admin-otp" autoFocus autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" value={code} onChange={(e) => setCode(e.target.value.trim())} required />
                </div>
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <Button type="submit" disabled={busy || !/^\d{6}$/.test(code)}>验证并进入后台</Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void useAuthStore.getState().logout()}>退出登录</Button>
            </form>
        </div>
    );
}

export default function LoginPage() {
    const user = useAuthStore((state) => state.user);
    const navigate = useNavigate();
    // 登录后回到被拦下的页面。
    const from = (useLocation().state as { from?: string } | null)?.from ?? "/";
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

    if (user?.is_admin) return <Navigate to={from} replace />;
    return (
        <div className="grid min-h-dvh place-items-center bg-background px-4 py-16 text-foreground">
            <div className="w-full max-w-sm">
                <a href={frontUrl} className="inline-flex items-center gap-2 rounded-md text-base font-medium tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-md bg-gradient-to-br from-brand to-electric text-white">
                        <Play className="size-3 fill-current" />
                    </span>
                    悦目助手
                    <span className="text-muted-foreground">管理后台</span>
                </a>
                <h1 className="mt-10 text-2xl font-semibold tracking-tight">登录管理后台</h1>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">使用管理员邮箱接收验证码，登录后按权限管理平台数据。</p>
                {user ? (
                    <p role="alert" className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                        当前登录的 {user.email} 不是管理员，请退出后改用管理员邮箱登录。
                    </p>
                ) : null}
                <form onSubmit={submit} className="mt-8 grid gap-5">
                    <div className="grid gap-2">
                        <Label htmlFor="login-email">邮箱</Label>
                        <div className="flex gap-2">
                            <Input id="login-email" type="email" autoComplete="username" placeholder="admin@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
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
        </div>
    );
}
