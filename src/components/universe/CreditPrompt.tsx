"use client";

// 3D 生成付费入口：今天免费的建模用完、还有自己拍的初见在等时，在精神图景底部提示买次数包。
// 收款没开通（enabled=false）或还有余额时不出现；点按钮 → 建订单 → 跳支付宝收银台。
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import { LOCAL_ONLY } from "@/lib/app-mode";
import { countMissing, PAYMENT_REQUIRED_EVENT, submitMissing } from "@/lib/model3d/client";
import styles from "./CreditPrompt.module.css";

type Wallet = { enabled: boolean; balance: number; price: string; credits: number };

export function CreditPrompt() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const response = await apiFetch("/api/pay/wallet", {});
    if (response.ok) setWallet((await response.json()) as Wallet);
    setWaiting(await countMissing());
  }, []);

  useEffect(() => {
    if (LOCAL_ONLY) return;
    void refresh().catch(() => undefined);
    const onBlocked = () => {
      setBlocked(true);
      void refresh().catch(() => undefined);
    };
    window.addEventListener(PAYMENT_REQUIRED_EVENT, onBlocked);
    // 进来时主动试一件：免费额度没用完就直接建，用完了会收到 402 → 显示购买
    void submitMissing({ auto: false, limit: 1 }).catch(() => undefined);
    return () => window.removeEventListener(PAYMENT_REQUIRED_EVENT, onBlocked);
  }, [refresh]);

  if (!wallet?.enabled || !blocked || wallet.balance > 0 || waiting === 0) return null;

  async function buy() {
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("/api/pay/checkout", {});
      const payload = (await response.json().catch(() => null)) as { payUrl?: string; error?: string } | null;
      if (!response.ok || !payload?.payUrl) throw new Error(payload?.error ?? "暂时没法下单，稍后再试");
      window.location.href = payload.payUrl;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时没法下单，稍后再试");
      setBusy(false);
    }
  }

  return (
    <div className={styles.card} role="dialog" aria-label="生成更多 3D 纪念物">
      <p className={styles.title}>今天免费的 3D 生成用完了</p>
      <p className={styles.body}>
        还有 {waiting} 件第一次在等成形。{wallet.price} 元再生成 {wallet.credits} 件，生成后可以在精神图景里看，也能导出 STL 拿去 3D 打印。
      </p>
      <button type="button" className={styles.buy} onClick={buy} disabled={busy}>
        {busy ? "正在打开支付宝…" : `支付宝付 ${wallet.price} 元，生成 ${wallet.credits} 件`}
      </button>
      <p className={styles.note}>{error || "次数跟着这台设备走，不过期；明天还会再送 1 件免费的。"}</p>
    </div>
  );
}
