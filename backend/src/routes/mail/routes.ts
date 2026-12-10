// 邮件路由汇总：按原始注册顺序调用各簇（顺序即 Express 匹配顺序，不可调整）
import type { Express } from "express";
import { registerTrackingRoutes } from "./tracking.js";
import { registerProfileRoutes } from "./profile.js";
import { registerInboxRoutes } from "./inbox.js";
import { registerComposeRoutes } from "./compose.js";
import { registerJourneyRoutes } from "./journey.js";
import { registerInboundRoutes } from "./inbound.js";
import { registerDevelopmentRoutes } from "./development.js";

export function registerMailRoutes(app: Express) {
  registerTrackingRoutes(app);
  registerProfileRoutes(app);
  registerInboxRoutes(app);
  registerComposeRoutes(app);
  registerJourneyRoutes(app);
  registerInboundRoutes(app);
  registerDevelopmentRoutes(app);
}
