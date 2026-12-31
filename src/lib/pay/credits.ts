// 3D 建模次数包：订单和次数余额都按设备记在服务器磁盘上（和建模任务同一个目录），进程重启不丢。
// 遇见集没有账号，次数跟着设备标识走；同一设备、同一笔订单只到账一次。
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const DIR = path.join(process.env.MODEL3D_DIR || path.join(process.cwd(), ".data", "model3d"), "pay");

export const PACK = {
  credits: () => Math.max(1, Number(process.env.MODEL3D_PACK_CREDITS) || 10),
  amount: () => {
    const value = Number(process.env.MODEL3D_PACK_PRICE);
    return (Number.isFinite(value) && value > 0 ? value : 4.9).toFixed(2);
  },
};

export type Order = {
  outTradeNo: string;
  deviceId: string;
  amount: string;
  credits: number;
  state: "pending" | "paid";
  tradeNo?: string;
  createdAt: string;
  paidAt?: string;
};

type Wallet = { balance: number; orders: string[] };

const ORDER_NO = /^yj[0-9a-z]{20,40}$/;
const orderPath = (no: string) => path.join(DIR, "orders", `${no}.json`);
const walletPath = (deviceId: string) => path.join(DIR, "wallets", `${deviceId}.json`);

async function writeAtomic(file: string, data: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, data);
  await rename(temp, file);
}

// 同一个进程里对同一设备的余额改动排队，避免并发扣减/到账互相覆盖
const locks = new Map<string, Promise<unknown>>();
function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  locks.set(key, next.catch(() => undefined));
  return next;
}

export async function readOrder(no: string): Promise<Order | null> {
  if (!ORDER_NO.test(no)) return null;
  try {
    return JSON.parse(await readFile(orderPath(no), "utf8")) as Order;
  } catch {
    return null;
  }
}

async function readWallet(deviceId: string): Promise<Wallet> {
  try {
    return JSON.parse(await readFile(walletPath(deviceId), "utf8")) as Wallet;
  } catch {
    return { balance: 0, orders: [] };
  }
}

export async function balanceOf(deviceId: string): Promise<number> {
  return (await readWallet(deviceId)).balance;
}

export async function createOrder(deviceId: string): Promise<Order> {
  const now = new Date();
  const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14);
  const order: Order = {
    outTradeNo: `yj${stamp}${randomBytes(6).toString("hex")}`,
    deviceId,
    amount: PACK.amount(),
    credits: PACK.credits(),
    state: "pending",
    createdAt: now.toISOString(),
  };
  await writeAtomic(orderPath(order.outTradeNo), JSON.stringify(order));
  return order;
}

/** 订单确认已付：核对金额后给设备加次数。重复调用（通知重发、查单和通知同时到）只加一次 */
export async function markPaid(no: string, paid: { totalAmount?: string; tradeNo?: string }): Promise<{ ok: boolean; reason?: string; order?: Order }> {
  const first = await readOrder(no);
  if (!first) return { ok: false, reason: "ORDER_NOT_FOUND" };
  if (paid.totalAmount !== undefined && Number(paid.totalAmount).toFixed(2) !== first.amount) return { ok: false, reason: "AMOUNT_MISMATCH" };
  return serial(first.deviceId, async () => {
    const order = (await readOrder(no))!;
    const wallet = await readWallet(order.deviceId);
    if (!wallet.orders.includes(no)) {
      wallet.orders.push(no);
      wallet.balance += order.credits;
      await writeAtomic(walletPath(order.deviceId), JSON.stringify(wallet));
    }
    if (order.state !== "paid") {
      order.state = "paid";
      order.tradeNo = paid.tradeNo ?? order.tradeNo;
      order.paidAt = new Date().toISOString();
      await writeAtomic(orderPath(no), JSON.stringify(order));
    }
    return { ok: true, order };
  });
}

/** 扣一次。没有余额返回 false */
export function spendCredit(deviceId: string): Promise<boolean> {
  return serial(deviceId, async () => {
    const wallet = await readWallet(deviceId);
    if (wallet.balance <= 0) return false;
    wallet.balance -= 1;
    await writeAtomic(walletPath(deviceId), JSON.stringify(wallet));
    return true;
  });
}

/** 扣了次数但建模没提交成功：退回去 */
export function refundCredit(deviceId: string): Promise<void> {
  return serial(deviceId, async () => {
    const wallet = await readWallet(deviceId);
    wallet.balance += 1;
    await writeAtomic(walletPath(deviceId), JSON.stringify(wallet));
  });
}
