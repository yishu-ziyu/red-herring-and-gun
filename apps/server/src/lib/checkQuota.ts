/**
 * 免费核查额度的 HTTP 入口。每个访客每天 2 条，账本在 quotaLedger.ts。
 * 开始时占位，出判断才扣；我们自己失败则放回；用户中途取消不计。
 */

import crypto from "node:crypto";
import type { Request, Response } from "express";
import type { CheckQuotaView } from "../../../shared/quota.js";
import { ensureGuest, headerValue, identifyGuest, writeGuestCookie } from "./guestIdentity.js";
import { guestDailyLimit, quotaUsage, reserveCheckQuota, unmeteredReservation, type Reservation } from "./quotaLedger.js";

/**
 * 只在生产环境限额；本机开发不拦。
 * 运维旁路：开发者/服务器自己验证真实链路时不受免费额度限制。token 只存在服务端 env（OPS_CHECK_BYPASS_TOKEN），
 * 未配置时旁路完全关闭；头名 x-ops-check-token。恒时比较防探测。
 */
function isMetered(req: Request): boolean {
  if (process.env.NODE_ENV !== "production") return false;
  const expected = process.env.OPS_CHECK_BYPASS_TOKEN?.trim();
  if (!expected) return true;
  const supplied = headerValue(req.headers["x-ops-check-token"]);
  if (!supplied) return true;
  const a = crypto.createHash("sha256").update(expected, "utf8").digest();
  const b = crypto.createHash("sha256").update(supplied, "utf8").digest();
  return !crypto.timingSafeEqual(a, b);
}

/**
 * 只在真正发起核查时调用，只读端点不计额度。额度不够时回 429 并返回 null。
 * 拿到的占位交给 run（RunService.start），由 run 的结局结算。
 */
export function reserveFreeCheck(req: Request, res: Response): Reservation | null {
  if (!isMetered(req)) return unmeteredReservation();
  const guest = identifyGuest(req);
  const result = reserveCheckQuota(guest);
  const usage = quotaUsage(guest, "check");
  writeGuestCookie(res, guest.id, usage.day, usage.used);
  if (!result.ok) {
    if (result.reason === "ip-busy") {
      res.setHeader("Retry-After", "5");
      res.status(503).json({ message: "当前同一网络下同时核查的请求较多，原话还在输入框里。请等几秒再试，这次不扣次数。" });
      return null;
    }
    const message =
      result.reason === "global"
        ? "今天的免费核查总额度已用完，明天再来"
        : "今天的免费核查用完了，明天再来";
    res.status(429).json({ message });
    return null;
  }
  return result.reservation;
}

export function checksQuotaHandler(req: Request, res: Response) {
  let quota: CheckQuotaView;
  if (isMetered(req)) {
    const guest = identifyGuest(req);
    const usage = quotaUsage(guest, "check");
    writeGuestCookie(res, guest.id, usage.day, usage.used);
    quota = { remaining: usage.remaining, total: usage.total, enforced: true };
  } else {
    ensureGuest(req, res);
    const total = guestDailyLimit("check");
    quota = { remaining: total, total, enforced: false };
  }
  res.json(quota);
}
