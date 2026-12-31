// 本设备还剩几次付费建模，以及次数包的价格（收款没开通时 enabled=false，前端不显示购买入口）。
import { NextResponse } from "next/server";
import { alipayConfig } from "@/lib/pay/alipay";
import { balanceOf, PACK } from "@/lib/pay/credits";

export const runtime = "nodejs";

const DEVICE_ID = /^dev_[A-Za-z0-9_-]{16,40}$/;

export async function POST(request: Request) {
  const deviceId = request.headers.get("x-device-id") ?? "";
  if (!DEVICE_ID.test(deviceId)) return NextResponse.json({ code: "DEVICE_REQUIRED", error: "缺少有效的设备标识" }, { status: 401 });
  const enabled = Boolean(alipayConfig());
  return NextResponse.json({ enabled, balance: enabled ? await balanceOf(deviceId) : 0, price: PACK.amount(), credits: PACK.credits() });
}
