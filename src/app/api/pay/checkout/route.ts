// 买一包 3D 建模次数：建订单 → 返回支付宝收银台链接，前端直接跳过去。
import { NextResponse } from "next/server";
import { alipayConfig, pagePayUrl } from "@/lib/pay/alipay";
import { createOrder } from "@/lib/pay/credits";

export const runtime = "nodejs";

const DEVICE_ID = /^dev_[A-Za-z0-9_-]{16,40}$/;

export async function POST(request: Request) {
  const config = alipayConfig();
  if (!config) return NextResponse.json({ code: "PAY_OFF", error: "收款还没开通" }, { status: 503 });
  const deviceId = request.headers.get("x-device-id") ?? "";
  if (!DEVICE_ID.test(deviceId)) return NextResponse.json({ code: "DEVICE_REQUIRED", error: "缺少有效的设备标识" }, { status: 401 });
  const order = await createOrder(deviceId);
  const payUrl = pagePayUrl(config, {
    outTradeNo: order.outTradeNo,
    amount: order.amount,
    subject: `遇见集 · 3D 纪念物 ${order.credits} 件`,
    returnPath: `/pay/return?order=${order.outTradeNo}`,
  });
  return NextResponse.json({ orderId: order.outTradeNo, payUrl, amount: order.amount, credits: order.credits });
}
