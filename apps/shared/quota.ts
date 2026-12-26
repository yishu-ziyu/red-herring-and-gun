/**
 * 免费核查：每个访客每天 2 条。按完成的核查计，不按 Token。
 *
 * `IP_DAILY_CHECKS` 是整条来源 IP 的当日天花板，**不是**单人额度：同一出口 IP 是共享的
 * （办公室、活动 wifi、运营商 CGNAT），所以它只用来挡住「清 cookie 无限刷」，数值远高于单人额度。
 * 服务端可用 `CHECK_QUOTA_GUEST_LIMIT` / `CHECK_QUOTA_IP_LIMIT` 覆盖，供测试期放宽。
 */

export const GUEST_DAILY_CHECKS = 2;
export const IP_DAILY_CHECKS = 20;

/** 分享链接：每个访客每天最多建几条、整条来源 IP 每天最多建几条。建分享不花模型钱，只防有人批量刷链接。 */
export const GUEST_DAILY_SHARES = 20;
export const IP_DAILY_SHARES = 100;

export type CheckQuotaView = {
  remaining: number;
  total: number;
  /** false：开发环境不计次数，界面也不挡核查 */
  enforced: boolean;
};

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function shanghaiDayKey(now = Date.now()): string {
  return dayFormatter.format(now);
}
