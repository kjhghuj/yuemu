import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { RadioGroup, RadioGroupItem } from "@infinite-canvas/plugin-sdk/ui/radio-group";
import { Link } from "react-router-dom";
import { admin, formatFen, type AdminSiteSettings } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

export default function SitePage() {
    const { data, failed, reload } = useAdminList(admin.getSite);
    const { busy, run } = useAdminAction();
    const [form, setForm] = useState<AdminSiteSettings | null>(null);
    useEffect(() => {
        if (data) setForm(structuredClone(data));
    }, [data]);
    const dirty = JSON.stringify(form) !== JSON.stringify(data);
    return (
        <AdminPage title="网站设置" description="管理首页背景、Logo、公告、客服联系方式和充值商品购买链接。"
            actions={<Button disabled={busy || !form || !dirty} onClick={() => form && void run(() => admin.saveSite(form), "网站设置已保存", reload)}>保存设置</Button>}>
            <Panel>
                <ListState data={form} failed={failed} onRetry={reload}>
                    {form ? (
                        <div className="grid grid-cols-1 gap-6 px-3 py-5 wrap-anywhere sm:px-5">
                            <Field label="首页背景" hint="保存后对所有访客生效。开启系统「减少动态效果」时只显示静态画面。">
                                <RadioGroup aria-label="首页背景" className="flex flex-wrap gap-x-6 py-1" value={form.home_background}
                                    onValueChange={(value) => setForm({ ...form, home_background: value as AdminSiteSettings["home_background"] })}>
                                    <Label className="cursor-pointer"><RadioGroupItem value="video" />星空视频</Label>
                                    <Label className="cursor-pointer"><RadioGroupItem value="animation" />星空动画</Label>
                                </RadioGroup>
                            </Field>
                            <Field label="Logo 地址" htmlFor="site-logo" hint="留空时前台显示品牌图标，建议使用正方形图片。">
                                <Input id="site-logo" type="url" placeholder="https://example.com/logo.png" value={form.logo_url ?? ""} onChange={(event) => setForm({ ...form, logo_url: event.target.value || null })} />
                            </Field>
                            <Link to="/notices" className="underline">管理公告与站点横幅</Link>
                            <Field label="客服联系方式" htmlFor="site-support">
                                <Input id="site-support" value={form.support_contact ?? ""} onChange={(event) => setForm({ ...form, support_contact: event.target.value || null })} />
                            </Field>
                            <Field label="充值商品购买链接" hint="用户在充值中心点击购买时打开的地址。">
                                <div className="grid gap-3">
                                    {form.products.map((product, index) => (
                                        <div key={product.id} className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center">
                                            <p className="text-sm">
                                                <span className="font-medium">{product.name}</span>
                                                <span className="ml-2 text-muted-foreground">{formatFen(product.price_fen)}</span>
                                            </p>
                                            <Input
                                                type="url"
                                                aria-label={`${product.name} 购买链接`}
                                                placeholder="https://"
                                                value={product.purchase_url}
                                                onChange={(event) => setForm({ ...form, products: form.products.map((item, at) => (at === index ? { ...item, purchase_url: event.target.value } : item)) })}
                                            />
                                        </div>
                                    ))}
                                </div>
                            </Field>
                        </div>
                    ) : null}
                </ListState>
            </Panel>
        </AdminPage>
    );
}
