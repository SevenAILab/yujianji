// 付完跳回来后查订单：还没收到通知就主动去支付宝查一次，付了就到账。只认本设备的订单。
import { NextResponse } from "next/server";
import { alipayConfig, PAID_STATUSES, queryTrade } from "@/lib/pay/alipay";
import { balanceOf, markPaid, readOrder } from "@/lib/pay/credits";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const config = alipayConfig();
  if (!config) return NextResponse.json({ code: "PAY_OFF", error: "收款还没开通" }, { status: 503 });
  const deviceId = request.headers.get("x-device-id") ?? "";
  const body = (await request.json().catch(() => null)) as { orderId?: unknown } | null;
  const order = typeof body?.orderId === "string" ? await readOrder(body.orderId) : null;
  if (!order || order.deviceId !== deviceId) return NextResponse.json({ code: "ORDER_NOT_FOUND", error: "没找到这笔订单" }, { status: 404 });
  let state = order.state;
  if (state === "pending") {
    try {
      const trade = await queryTrade(config, order.outTradeNo);
      if (trade.ok && trade.tradeStatus && PAID_STATUSES.has(trade.tradeStatus)) {
        const result = await markPaid(order.outTradeNo, { totalAmount: trade.totalAmount, tradeNo: trade.tradeNo });
        if (result.ok) state = "paid";
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "alipay_query_failed", error: String(error).slice(0, 200) }));
    }
  }
  return NextResponse.json({ state, credits: order.credits, balance: await balanceOf(deviceId) });
}
