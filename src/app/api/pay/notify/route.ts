// 支付宝异步通知：验签 → 核对 app_id、订单号、金额、交易状态 → 到账。处理成功回纯文本 success，否则支付宝会重发。
import { alipayConfig, PAID_STATUSES, verifyNotify } from "@/lib/pay/alipay";
import { markPaid } from "@/lib/pay/credits";

export const runtime = "nodejs";

const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });

export async function POST(request: Request) {
  const config = alipayConfig();
  if (!config) return text("fail", 503);
  const params = Object.fromEntries(new URLSearchParams(await request.text())) as Record<string, string>;
  if (!verifyNotify(config, params)) {
    console.error(JSON.stringify({ event: "alipay_notify_bad_sign", out_trade_no: params.out_trade_no }));
    return text("fail", 400);
  }
  if (params.app_id !== config.appId) return text("fail", 400);
  if (!PAID_STATUSES.has(params.trade_status)) return text("success"); // 未付款/关闭：收到即可，不到账
  const result = await markPaid(params.out_trade_no, { totalAmount: params.total_amount, tradeNo: params.trade_no });
  if (!result.ok) {
    console.error(JSON.stringify({ event: "alipay_notify_rejected", out_trade_no: params.out_trade_no, reason: result.reason }));
    return text("fail", 400);
  }
  return text("success");
}
