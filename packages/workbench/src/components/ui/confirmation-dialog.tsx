import { useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { CircleHelp, Info, ReceiptText, TriangleAlert } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { useConfirmationQueue } from "@workbench/services/confirmation";

export function ConfirmationDialog() {
    const { key } = useLocation();
    const item = useConfirmationQueue(queue => queue[0]);
    const trigger = useRef<HTMLElement | null>(null);
    const input = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => () => {
        for (const pending of useConfirmationQueue.getState()) pending.finish(null);
    }, [key]);

    if (!item) return null;
    const { quote, destructive, notice, finish } = item;
    const Icon = quote ? ReceiptText : destructive ? TriangleAlert : notice ? Info : CircleHelp;
    return <Dialog key={item.id} open onOpenChange={open => { if (!open) finish(null); }}>
        <DialogContent data-canvas-shortcuts-ignore className="max-h-[calc(100dvh-2rem)] w-[26rem] gap-5 overflow-y-auto rounded-2xl bg-popover p-5 text-popover-foreground sm:p-6"
            onOpenAutoFocus={() => {
                if (!trigger.current && document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
            }}
            onCloseAutoFocus={event => {
                event.preventDefault();
                if (useConfirmationQueue.getState().length) return;
                trigger.current?.focus({ preventScroll: true });
                trigger.current = null;
            }}>
            <DialogTitle className="flex items-center gap-3 pr-8">
                <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${destructive ? "bg-destructive/10 text-destructive" : "bg-brand/10 text-brand-ink"}`}>
                    <Icon aria-hidden className="size-5" />
                </span>
                {item.title}
            </DialogTitle>
            <DialogDescription asChild>
                <div className="min-w-0 space-y-3 overflow-y-auto leading-relaxed wrap-anywhere">
                    {quote && <dl className="space-y-2 rounded-xl bg-muted/60 p-4 tabular-nums [&>div]:flex [&>div]:items-baseline [&>div]:justify-between [&>div]:gap-4 [&_dt]:shrink-0 [&_dd]:text-right">
                        {quote.model && <div><dt>使用模型</dt><dd className="font-medium text-foreground">{quote.model}</dd></div>}
                        {quote.saving && <>
                            <div><dt>原价</dt><dd>{quote.original}</dd></div>
                            <div className="text-success"><dt>会员优惠</dt><dd>−{quote.saving}</dd></div>
                        </>}
                        <div className="border-t pt-3 font-medium text-foreground only:border-0 only:pt-0">
                            <dt>{quote.label}</dt><dd className="text-2xl leading-none font-semibold tracking-tight">{quote.amount}</dd>
                        </div>
                    </dl>}
                    <p className="whitespace-pre-line">{item.description}</p>
                </div>
            </DialogDescription>
            <form className="grid gap-5" onSubmit={event => {
                event.preventDefault();
                finish(input.current?.value ?? "");
            }}>
                {item.defaultValue !== undefined && <Input ref={input} aria-label={item.title} defaultValue={item.defaultValue} autoComplete="off" />}
                <DialogFooter className="flex-row justify-end">
                    {!notice && <Button type="button" variant="outline" className="min-w-20" onClick={() => finish(null)}>取消</Button>}
                    <Button type="submit" variant={destructive ? "destructive" : "default"} className={quote ? "bg-brand text-on-brand hover:bg-brand/90" : undefined}>
                        {item.confirmText}
                    </Button>
                </DialogFooter>
            </form>
        </DialogContent>
    </Dialog>;
}
