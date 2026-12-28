import { useRef, useState, type FormEvent } from "react";
import { ArrowLeft, LoaderCircle, Mail, ShieldCheck } from "lucide-react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { ApiError, api, development, mockMode, useAuthStore } from "@infinite-canvas/yumu-client";
import { Brand } from "../../components/brand";
import { ThemeToggle } from "../../components/theme-toggle";
import headphones from "../home/headphones.webp";
import perfume from "../home/perfume.webp";
import headline from "../home/title.webp";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const field = "h-12 rounded-full bg-muted/50 pl-12 pr-5 shadow-none focus-visible:border-foreground/50 focus-visible:ring-foreground/10 dark:bg-card";
const icon = "pointer-events-none absolute top-1/2 left-5 size-4 -translate-y-1/2 text-muted-foreground";

export default function LoginPage({ register = false }: { register?: boolean }) {
    const user = useAuthStore((state) => state.user);
    const { state } = useLocation();
    const codeInput = useRef<HTMLInputElement>(null);
    const [email, setEmail] = useState("");
    const [code, setCode] = useState("");
    const [sent, setSent] = useState(false);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<"send" | "login" | null>(null);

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
        setCode("");
        setSent(true);
        codeInput.current?.focus();
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (busy) return;
        const auth = useAuthStore.getState();
        void run("login", development ? auth.loginLocal : () => auth.login(email.trim(), code.trim()));
    };

    // 邮箱验证同时支持登录和注册，切换入口时保留原来的访问目标。
    if (user) return <Navigate to={state?.from ?? "/canvas"} replace />;
    if (development && register) return <Navigate to="/login" replace state={state} />;
    return (
        <div className="relative isolate grid min-h-full grid-rows-[clamp(7rem,100svh_-_33rem,46svh)_1fr] sm:landscape:grid-cols-[1fr_max(41%,26rem)] sm:landscape:grid-rows-1">
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between p-4 lg:p-6">
                <Link to="/" className="pointer-events-auto inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-white text-shadow-sm transition-colors hover:bg-white/15 focus-visible:outline-2">
                    <ArrowLeft className="size-4" />返回首页
                </Link>
                <div className="pointer-events-auto text-white sm:landscape:text-muted-foreground [&_button]:text-inherit [&_button:hover]:bg-current/10 [&_button:hover]:text-inherit [&_button:focus-visible]:ring-current">
                    <ThemeToggle />
                </div>
            </div>
            <div className="relative">
                <div className="absolute inset-0 overflow-hidden sm:landscape:-right-8">
                    <img src={perfume} alt="" className="absolute size-full object-cover object-[62%_46%]" />
                    <img src={headphones} alt="" className={`absolute size-full object-cover object-[72%_45%] motion-safe:transition-opacity motion-safe:duration-500 ${register ? "opacity-100" : "opacity-0"}`} />
                    <div className="absolute inset-0 bg-linear-to-b from-black/65 via-transparent via-40% to-black/65" />
                    <div className="absolute inset-0 bg-linear-to-t from-background to-transparent to-35% sm:landscape:bg-linear-to-l sm:landscape:to-45%" />
                </div>
                <img src={headline} alt="让商品成为主角" className="absolute bottom-[5%] left-[8%] hidden w-[55%] max-w-md drop-shadow-md sm:landscape:block" />
            </div>
            <section className="relative flex items-center justify-center px-5 pt-3 pb-8 sm:px-8 sm:landscape:py-16 [@media(max-height:40rem)]:py-2">
                <div className="w-full max-w-sm text-center">
                    <Brand variant="auth" />
                    <h1 className="mt-7 text-3xl font-semibold tracking-tight md:mt-12 [@media(max-height:40rem)]:sr-only">{register ? "创建账号" : "欢迎回来"}</h1>
                    <p className="mt-3 text-sm leading-6 text-muted-foreground">
                        {development ? "本机使用固定管理员账号，无需邮箱验证。" :
                            register ? "验证邮箱即可注册，已有账号将直接登录" : "使用邮箱验证码登录，新邮箱将自动注册"}
                    </p>
                    <form onSubmit={submit} className="mt-8 text-left [@media(max-height:40rem)]:mt-4">
                        {!development && <div className="relative">
                            <Mail className={icon} />
                            <Input id="login-email" name="email" type="email" autoComplete="email" aria-label="邮箱" placeholder="请输入邮箱地址"
                                className={field} pattern={emailPattern.source} required readOnly={!!busy} value={email}
                                onChange={(event) => {
                                    setEmail(event.target.value);
                                    setSent(false);
                                    setCode("");
                                    setError("");
                                }} />
                        </div>}
                        {!development && <div className="relative mt-4">
                            <ShieldCheck className={icon} />
                            <Input ref={codeInput} id="login-code" name="code" inputMode="numeric" autoComplete="one-time-code"
                                aria-label="邮箱验证码" aria-describedby="login-hint" placeholder="6 位验证码" className={`${field} pr-30`}
                                pattern="[0-9]{6}" title="请输入 6 位数字验证码" required readOnly={busy === "login"} value={code}
                                onChange={(event) => { setCode(event.target.value.trim()); setError(""); }} />
                            <Button type="button" variant="ghost" className="absolute top-1 right-1 h-10 cursor-pointer rounded-full px-4 before:absolute before:left-0 before:h-4 before:border-l before:border-foreground/15"
                                disabled={!emailPattern.test(email.trim()) || !!busy} onClick={sendCode}>
                                {busy === "send" ? <><LoaderCircle className="animate-spin" />发送中</> : sent ? "重新发送" : "获取验证码"}
                            </Button>
                        </div>}
                        {(!development || error) && <div id="login-hint" className="flex min-h-9 items-center px-3 text-[13px] leading-5 wrap-anywhere text-muted-foreground">
                            {error ? <p role="alert" className="text-destructive">{error}</p>
                                : sent && <p role="status">{mockMode ? "演示模式不发送邮件，验证码为 123456。" : "验证码已发送，请查收邮件。"}</p>}
                        </div>}
                        <Button type="submit" className="h-12 w-full cursor-pointer rounded-full text-base font-semibold" disabled={!!busy}>
                            {busy === "login" && <LoaderCircle className="animate-spin" />}
                            {development ? "使用本机账号登录" : register ? "注册并登录" : "登录"}
                        </Button>
                    </form>
                    {!development && <div className="mt-7 text-sm text-muted-foreground [@media(max-height:40rem)]:mt-4">
                        {register ? "已有账号？" : "还没有账号？"}
                        <Link to={register ? "/login" : "/register"} replace state={state}
                            className="ml-1 rounded-sm py-2 font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2">
                            {register ? "立即登录" : "立即注册"}
                        </Link>
                    </div>}
                </div>
            </section>
        </div>
    );
}
