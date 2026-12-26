import { resolve } from "node:path";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();
dotenv.config({ path: resolve(process.cwd(), ".env.local") });
dotenv.config({ path: resolve(process.cwd(), "../.env.local") });

// 账本在模块初始化时读取 DATA_DIR 并恢复当日用量。
const { createHandlers } = await import("./handlers.js");
const { checksQuotaHandler } = await import("./lib/checkQuota.js");
const { saveQuota } = await import("./lib/quotaLedger.js");
const { sessionSecretFromEnv } = await import("./lib/signedCookie.js");

if (process.env.NODE_ENV === "production" && !sessionSecretFromEnv()) {
  console.error("SESSION_SECRET is required in production");
  process.exit(1);
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST?.trim() || "0.0.0.0";

const DEFAULT_CORS_ORIGINS =
  "https://gun.yishuziyu.cn,http://localhost:5173,http://127.0.0.1:5173,http://localhost:5180,http://127.0.0.1:5180";
const corsAllowlist = (process.env.CORS_ORIGINS || DEFAULT_CORS_ORIGINS)
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin && origin !== "*");
const allowedOrigins = corsAllowlist.length > 0 ? corsAllowlist : DEFAULT_CORS_ORIGINS.split(",");

app.use(
  cors({
    origin(origin, callback) {
      if (origin && allowedOrigins.includes(origin)) {
        callback(null, origin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "10mb" }));

const env = process.env as Record<string, string>;
const handlers = createHandlers(env);

app.get("/health", handlers.health);
app.get("/api/checks/quota", checksQuotaHandler);

app.post("/api/investigations", handlers.create);
app.get("/api/investigations", handlers.list);
app.get("/api/investigations/:runId", handlers.get);
app.delete("/api/investigations/:runId", handlers.remove);
app.get("/api/investigations/:runId/events", handlers.events);
app.post("/api/investigations/:runId/cancel", handlers.cancel);
app.post("/api/investigations/:runId/shares", handlers.createShare);
app.delete("/api/investigations/:runId/shares/:shareId", handlers.revokeShare);
app.get("/api/shares/:shareId", handlers.readShare);
app.get("/s/:shareId", handlers.sharePage);

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error("[http] request failed", error);
  if (res.headersSent) return next(error);
  const status = typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 0;
  if (status === 400 || status === 413) {
    res.status(status).json({ message: status === 413 ? "提交的材料过大" : "无法解析请求 JSON" });
    return;
  }
  res.status(503).json({ error: "service_unavailable", message: "服务暂时不可用，请稍后重试" });
});

app.listen(PORT, HOST, () => {
  console.log(`Red Herring API Server running on http://${HOST}:${PORT}`);
  setInterval(saveQuota, 5_000).unref();
  const saveAndExit = () => {
    saveQuota();
    process.exit(0);
  };
  process.on("SIGTERM", saveAndExit);
  process.on("SIGINT", saveAndExit);
});
