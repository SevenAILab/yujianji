import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 测试里自己扮演支付宝：一对「应用」密钥、一对「支付宝」密钥
const app = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ali = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pemOf = (key: import("node:crypto").KeyObject, type: "pkcs8" | "spki") => key.export({ type, format: "pem" }).toString();
const DEVICE = "dev_abcdefghijklmnop";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("MODEL3D_DIR", mkdtempSync(path.join(tmpdir(), "yj-pay-")));
  vi.stubEnv("ALIPAY_APP_ID", "9021000000000000");
  vi.stubEnv("ALIPAY_PRIVATE_KEY", pemOf(app.privateKey, "pkcs8"));
  vi.stubEnv("ALIPAY_PUBLIC_KEY", pemOf(ali.publicKey, "spki"));
  vi.stubEnv("ALIPAY_GATEWAY", "https://openapi-sandbox.dl.alipaydev.com/gateway.do");
  vi.stubEnv("PUBLIC_BASE_URL", "https://yujianji.example");
  vi.stubEnv("MODEL3D_PACK_PRICE", "4.9");
  vi.stubEnv("MODEL3D_PACK_CREDITS", "10");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function signedNotify(fields: Record<string, string>) {
  const { signContent, rsa2Sign } = await import("../src/lib/pay/alipay");
  const params: Record<string, string> = { charset: "utf-8", sign_type: "RSA2", notify_type: "trade_status_sync", ...fields };
  params.sign = rsa2Sign(signContent(params, ["sign", "sign_type"]), pemOf(ali.privateKey, "pkcs8"));
  return new Request("http://localhost/api/pay/notify", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() });
}

describe("支付宝收款：3D 生成次数包", () => {
  it("付款链接带上订单、金额、回跳和通知地址，签名能用应用公钥验过", async () => {
    const { alipayConfig, pagePayUrl, signContent, rsa2Verify } = await import("../src/lib/pay/alipay");
    const config = alipayConfig()!;
    const url = new URL(pagePayUrl(config, { outTradeNo: "yj20261129000000abcdef123456", amount: "4.90", subject: "测试", returnPath: "/pay/return?order=x" }));
    const params = Object.fromEntries(url.searchParams);
    expect(url.origin + url.pathname).toBe("https://openapi-sandbox.dl.alipaydev.com/gateway.do");
    expect(params.method).toBe("alipay.trade.page.pay");
    expect(params.notify_url).toBe("https://yujianji.example/api/pay/notify");
    expect(JSON.parse(params.biz_content)).toMatchObject({ total_amount: "4.90", product_code: "FAST_INSTANT_TRADE_PAY" });
    expect(rsa2Verify(signContent(params), params.sign, pemOf(app.publicKey, "spki"))).toBe(true);
  });

  it("验过签的成功通知到账一次；支付宝重发通知不会重复加次数", async () => {
    const { createOrder, balanceOf } = await import("../src/lib/pay/credits");
    const { POST } = await import("../src/app/api/pay/notify/route");
    const order = await createOrder(DEVICE);
    const fields = { app_id: "9021000000000000", out_trade_no: order.outTradeNo, total_amount: "4.90", trade_status: "TRADE_SUCCESS", trade_no: "2026112922001" };
    const first = await POST(await signedNotify(fields));
    expect(await first.text()).toBe("success");
    const again = await POST(await signedNotify(fields));
    expect(await again.text()).toBe("success");
    expect(await balanceOf(DEVICE)).toBe(10);
  });

  it("签名不对、金额对不上、别的应用的通知都不到账", async () => {
    const { createOrder, balanceOf } = await import("../src/lib/pay/credits");
    const { POST } = await import("../src/app/api/pay/notify/route");
    const order = await createOrder(DEVICE);
    const ok = { app_id: "9021000000000000", out_trade_no: order.outTradeNo, total_amount: "4.90", trade_status: "TRADE_SUCCESS" };
    const forged = await signedNotify(ok);
    const tampered = new Request(forged.url, { method: "POST", headers: forged.headers, body: (await forged.text()).replace("4.90", "0.01") });
    expect((await POST(tampered)).status).toBe(400);
    expect((await POST(await signedNotify({ ...ok, total_amount: "0.01" }))).status).toBe(400);
    expect((await POST(await signedNotify({ ...ok, app_id: "9999" }))).status).toBe(400);
    expect(await balanceOf(DEVICE)).toBe(0);
  });

  it("超过每天免费件数、又没有次数时，建模回 402 让前端弹购买，不去碰建模服务", async () => {
    vi.stubEnv("TRIPO_API_KEY", "test");
    vi.stubEnv("MODEL3D_DEVICE_DAILY_LIMIT", "1");
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { file_token: "t", task_id: "00000000-0000-0000-0000-000000000001" } })));
    vi.stubGlobal("fetch", fetchSpy);
    const { POST } = await import("../src/app/api/model3d/jobs/route");
    const call = (itemId: string) =>
      POST(new Request("http://localhost/api/model3d/jobs", { method: "POST", headers: { "x-device-id": DEVICE }, body: JSON.stringify({ image: "data:image/jpeg;base64,AAAA", itemId }) }));
    await call("first-free");
    const callsAfterFree = fetchSpy.mock.calls.length;
    const blocked = await call("second");
    expect(blocked.status).toBe(402);
    expect((await blocked.json()).code).toBe("PAYMENT_REQUIRED");
    expect(fetchSpy.mock.calls.length).toBe(callsAfterFree);
  });

  it("有次数时扣一次；建模提交失败把次数退回去", async () => {
    vi.stubEnv("TRIPO_API_KEY", "test");
    vi.stubEnv("MODEL3D_DEVICE_DAILY_LIMIT", "1");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("upstream down", { status: 500 })));
    const { createOrder, markPaid, balanceOf } = await import("../src/lib/pay/credits");
    const order = await createOrder(DEVICE);
    await markPaid(order.outTradeNo, { totalAmount: "4.90" });
    const { POST } = await import("../src/app/api/model3d/jobs/route");
    const call = (itemId: string) =>
      POST(new Request("http://localhost/api/model3d/jobs", { method: "POST", headers: { "x-device-id": DEVICE }, body: JSON.stringify({ image: "data:image/jpeg;base64,AAAA", itemId }) }));
    await call("free-one");
    const paidTry = await call("paid-one");
    expect(paidTry.status).not.toBe(402);
    expect(await balanceOf(DEVICE)).toBe(10);
  }, 20_000);

  it("收款没配齐时整个收费关闭：不卖次数包，超额仍是原来的 429", async () => {
    vi.stubEnv("ALIPAY_APP_ID", "");
    const { POST: wallet } = await import("../src/app/api/pay/wallet/route");
    const response = await wallet(new Request("http://localhost/api/pay/wallet", { method: "POST", headers: { "x-device-id": DEVICE }, body: "{}" }));
    expect((await response.json()).enabled).toBe(false);
    const { POST: checkout } = await import("../src/app/api/pay/checkout/route");
    expect((await checkout(new Request("http://localhost/api/pay/checkout", { method: "POST", headers: { "x-device-id": DEVICE }, body: "{}" }))).status).toBe(503);
  });
});
