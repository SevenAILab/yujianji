"use client";

// 支付宝付完跳回这里：拿订单号去服务端确认（服务端会在需要时主动查单），到账后马上开始生成等着的 3D。
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import { resumeAutoSubmit, submitMissing } from "@/lib/model3d/client";
import styles from "./return.module.css";

type Phase = { kind: "checking" } | { kind: "paid"; credits: number; balance: number; started: number } | { kind: "pending" } | { kind: "error"; message: string };

export default function PayReturnPage() {
  return (
    <Suspense fallback={<main className={styles.shell} />}>
      <PayReturn />
    </Suspense>
  );
}

function PayReturn() {
  const orderId = useSearchParams().get("order") ?? "";
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });

  useEffect(() => {
    if (!orderId) {
      setPhase({ kind: "error", message: "没有找到订单号" });
      return;
    }
    let stopped = false;
    (async () => {
      for (let attempt = 0; attempt < 15 && !stopped; attempt += 1) {
        try {
          const response = await apiFetch("/api/pay/status", { orderId });
          const payload = (await response.json().catch(() => null)) as { state?: string; credits?: number; balance?: number; error?: string } | null;
          if (!response.ok) throw new Error(payload?.error ?? "查不到这笔订单");
          if (payload?.state === "paid") {
            resumeAutoSubmit();
            const started = await submitMissing({ auto: false, limit: Math.min(payload.balance ?? 0, 10) }).catch(() => 0);
            if (!stopped) setPhase({ kind: "paid", credits: payload.credits ?? 0, balance: payload.balance ?? 0, started });
            return;
          }
        } catch (cause) {
          if (!stopped) setPhase({ kind: "error", message: cause instanceof Error ? cause.message : "查询失败" });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!stopped) setPhase({ kind: "pending" });
    })();
    return () => {
      stopped = true;
    };
  }, [orderId]);

  return (
    <main className={styles.shell}>
      <section className={styles.card}>
        {phase.kind === "checking" ? (
          <>
            <h1>正在确认付款…</h1>
            <p>支付宝那边一般几秒就好。</p>
          </>
        ) : phase.kind === "paid" ? (
          <>
            <h1>已到账 {phase.credits} 件 3D 生成</h1>
            <p>
              {phase.started ? `已经开始生成 ${phase.started} 件，` : ""}
              每件大约一两分钟，好了会出现在精神图景里，也可以导出 STL 拿去 3D 打印。
              {phase.balance - phase.started > 0 ? `还剩 ${phase.balance - phase.started} 件，之后拍的第一次会自动用上。` : ""}
            </p>
            <Link href="/universe" className={styles.primary}>
              去精神图景看
            </Link>
          </>
        ) : phase.kind === "pending" ? (
          <>
            <h1>还没收到付款结果</h1>
            <p>如果你已经付过了，稍等一会儿刷新这一页；没付的话，回到精神图景重新点购买就行。</p>
            <Link href="/universe" className={styles.primary}>
              回到精神图景
            </Link>
          </>
        ) : (
          <>
            <h1>没能确认这笔付款</h1>
            <p>
              {phase.message}。已经扣款但没到账的话，在<Link href="/feedback">意见反馈</Link>里告诉我们订单号 {orderId}，会尽快处理。
            </p>
            <Link href="/universe" className={styles.primary}>
              回到精神图景
            </Link>
          </>
        )}
      </section>
    </main>
  );
}
