// 支付宝 AI 付 · 网页应用收款（alipay.trade.page.pay，产品码 FAST_INSTANT_TRADE_PAY）。
// 只做三件事：生成付款跳转链接、验异步通知的签名、主动查单。RSA2（SHA256withRSA）签名用 node 自带 crypto，不引 SDK。
// 支付结果只认「验过签的异步通知」或「主动查单」，同步跳回（return_url）只用来把人带回页面。
import { createSign, createVerify } from "node:crypto";

export type AlipayConfig = {
  appId: string;
  privateKey: string;
  alipayPublicKey: string;
  gateway: string;
  baseUrl: string;
};

const SANDBOX_GATEWAY = "https://openapi-sandbox.dl.alipaydev.com/gateway.do";

function pem(body: string, kind: "PRIVATE KEY" | "PUBLIC KEY"): string {
  const trimmed = body.trim().replace(/\\n/g, "\n");
  if (trimmed.includes("-----BEGIN")) return trimmed;
  const raw = trimmed.replace(/\s+/g, "");
  return `-----BEGIN ${kind}-----\n${raw.match(/.{1,64}/g)?.join("\n")}\n-----END ${kind}-----`;
}

/** 没配齐就返回 null：收费功能整体关闭，建模回到原来的免费额度逻辑 */
export function alipayConfig(): AlipayConfig | null {
  const appId = process.env.ALIPAY_APP_ID?.trim();
  const privateKey = process.env.ALIPAY_PRIVATE_KEY?.trim();
  const alipayPublicKey = process.env.ALIPAY_PUBLIC_KEY?.trim();
  const baseUrl = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
  if (!appId || !privateKey || !alipayPublicKey || !baseUrl) return null;
  return {
    appId,
    privateKey: pem(privateKey, "PRIVATE KEY"),
    alipayPublicKey: pem(alipayPublicKey, "PUBLIC KEY"),
    gateway: process.env.ALIPAY_GATEWAY?.trim() || SANDBOX_GATEWAY,
    baseUrl,
  };
}

/** 待签名串：去掉 sign（通知里还要去掉 sign_type）和空值，按 key 升序拼 key=value& */
export function signContent(params: Record<string, string | undefined>, exclude: string[] = ["sign"]): string {
  return Object.keys(params)
    .filter((key) => !exclude.includes(key) && params[key] !== undefined && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
}

export function rsa2Sign(content: string, privateKey: string): string {
  return createSign("RSA-SHA256").update(content, "utf8").sign(privateKey, "base64");
}

export function rsa2Verify(content: string, sign: string, publicKey: string): boolean {
  try {
    return createVerify("RSA-SHA256").update(content, "utf8").verify(publicKey, sign, "base64");
  } catch {
    return false;
  }
}

function timestamp(date = new Date()): string {
  // 支付宝要北京时间 yyyy-MM-dd HH:mm:ss
  const cn = new Date(date.getTime() + 8 * 3600_000);
  return cn.toISOString().replace("T", " ").slice(0, 19);
}

function commonParams(config: AlipayConfig, method: string, bizContent: Record<string, unknown>, extra: Record<string, string> = {}) {
  const params: Record<string, string> = {
    app_id: config.appId,
    method,
    format: "JSON",
    charset: "utf-8",
    sign_type: "RSA2",
    timestamp: timestamp(),
    version: "1.0",
    biz_content: JSON.stringify(bizContent),
    ...extra,
  };
  params.sign = rsa2Sign(signContent(params), config.privateKey);
  return params;
}

/** 付款跳转链接：浏览器直接打开就是支付宝收银台 */
export function pagePayUrl(
  config: AlipayConfig,
  order: { outTradeNo: string; amount: string; subject: string; returnPath: string },
): string {
  const params = commonParams(
    config,
    "alipay.trade.page.pay",
    {
      out_trade_no: order.outTradeNo,
      total_amount: order.amount,
      subject: order.subject,
      product_code: "FAST_INSTANT_TRADE_PAY",
      timeout_express: "30m",
    },
    {
      return_url: `${config.baseUrl}${order.returnPath}`,
      notify_url: `${config.baseUrl}/api/pay/notify`,
    },
  );
  return `${config.gateway}?${new URLSearchParams(params).toString()}`;
}

/** 异步通知验签：去掉 sign 和 sign_type 后验 */
export function verifyNotify(config: AlipayConfig, params: Record<string, string>): boolean {
  if (!params.sign) return false;
  return rsa2Verify(signContent(params, ["sign", "sign_type"]), params.sign, config.alipayPublicKey);
}

export type TradeQuery = { ok: boolean; tradeStatus?: string; totalAmount?: string; tradeNo?: string; code?: string; subCode?: string };

/** 主动查单。返回体的签名覆盖 xxx_response 的原始 JSON 串，按原文截取再验 */
export async function queryTrade(config: AlipayConfig, outTradeNo: string, fetchImpl: typeof fetch = fetch): Promise<TradeQuery> {
  const params = commonParams(config, "alipay.trade.query", { out_trade_no: outTradeNo });
  const response = await fetchImpl(config.gateway, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  const key = "alipay_trade_query_response";
  const start = text.indexOf(`"${key}"`);
  const signAt = text.lastIndexOf(`,"sign"`);
  if (start < 0) return { ok: false, code: "BAD_RESPONSE" };
  const bodyStart = text.indexOf("{", start + key.length + 2);
  const bodyEnd = signAt > bodyStart ? signAt : text.lastIndexOf("}");
  const raw = text.slice(bodyStart, bodyEnd).trim();
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const body = parsed[key] as Record<string, string> | undefined;
  const sign = typeof parsed.sign === "string" ? parsed.sign : "";
  if (!body) return { ok: false, code: "BAD_RESPONSE" };
  if (body.code !== "10000") return { ok: false, code: body.code, subCode: body.sub_code };
  if (!sign || !rsa2Verify(raw, sign, config.alipayPublicKey)) return { ok: false, code: "BAD_SIGN" };
  return { ok: true, tradeStatus: body.trade_status, totalAmount: body.total_amount, tradeNo: body.trade_no };
}

export const PAID_STATUSES = new Set(["TRADE_SUCCESS", "TRADE_FINISHED"]);
