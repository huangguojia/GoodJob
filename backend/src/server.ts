/**
 * GoodJob CRM API 入口。
 *
 * - server-core.ts：应用实例、全局中间件/权限闸、共享辅助函数与运行时状态
 * - routes/*.ts：按业务域拆分的路由，下方按原 server.ts 的顺序注册
 *
 * Express 按注册顺序匹配路由：调整注册顺序前先确认不同模块之间没有路径重叠。
 */
import { app, startServer } from "./server-core.js";
import { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { EngineUnavailableError } from "./ai-engine-service.js";
import { MysqlDataImportError } from "./mysql-data-import.js";
import { registerSwagger } from "./swagger.js";
import { registerCommunicationRoutes } from "./routes/communication.js";
import { registerProspectListRoutes } from "./routes/prospect-list.js";
import { registerSystemRoutes } from "./routes/system.js";
import { registerMailRoutes } from "./routes/mail.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerOutreachRoutes } from "./routes/outreach.js";
import { registerDealsRoutes } from "./routes/deals.js";
import { registerWorkspaceRoutes } from "./routes/workspace.js";
import { registerIamRoutes } from "./routes/iam.js";
import { registerCustomersRoutes } from "./routes/customers.js";
import { registerCustomerPoolRoutes } from "./routes/customer-pool.js";
import { registerAiEngineRoutes } from "./routes/ai-engine.js";
import { registerLeadsRoutes } from "./routes/leads.js";
import { registerLeadSyncRoutes } from "./routes/lead-sync.js";
import { registerLeadTouchRoutes } from "./routes/lead-touch.js";
import { registerLeadReplyRoutes } from "./routes/lead-reply.js";
import { registerLeadAdsRoutes } from "./routes/lead-ads.js";
import { registerCommissionRoutes } from "./routes/commission.js";
import { registerKbRoutes } from "./routes/kb.js";
import { registerExchangeRoutes } from "./routes/exchange.js";
import { registerKnowledgeExamsRoutes } from "./routes/knowledge-exams.js";
import { registerExamRunnerGrantRoutes } from "./routes/exam-runner-grants.js";
import { registerTradeDocumentsRoutes } from "./routes/trade-documents.js";
import { registerPackagingPlanRoutes } from "./routes/packaging-plans.js";
import { registerToolsRoutes } from "./routes/tools.js";
import { registerOrganizationsRoutes } from "./routes/organizations.js";
import { registerAgentRoutes } from "./routes/agent.js";
import { registerOrdersRoutes } from "./routes/orders.js";
import { registerFilesRoutes } from "./routes/files.js";
import { registerLeadFinderRoutes } from "./routes/lead-finder.js";
import { registerProspectingRoutes } from "./routes/prospecting.js";
import { registerReportsRoutes } from "./routes/reports.js";
import { registerNotifyRoutes } from "./routes/notify.js";
import { registerSocialRoutes } from "./routes/social.js";
import { registerDouyinRoutes } from "./routes/douyin.js";
import { registerCrmCapabilityHub } from "./capabilities/crm-capability-hub.js";
import { registerAutoReplyRoutes } from "./routes/auto-reply.js";
import { startAutoReplyWorker } from "./auto-reply-service.js";
import { registerAiComputeRoutes } from "./routes/ai-compute.js";
import { loadComputePreferences, loadComputeState } from "./ai-compute.js";

registerCommunicationRoutes(app);
registerProspectListRoutes(app);
registerSystemRoutes(app);
registerMailRoutes(app);
registerAuthRoutes(app);
registerOutreachRoutes(app);
registerDealsRoutes(app);
registerWorkspaceRoutes(app);
registerIamRoutes(app);
registerCustomersRoutes(app);
registerCustomerPoolRoutes(app);
registerAiEngineRoutes(app);
registerLeadsRoutes(app);
registerLeadSyncRoutes(app);
registerLeadTouchRoutes(app);
registerLeadReplyRoutes(app);
registerLeadAdsRoutes(app);
registerNotifyRoutes(app);
registerSocialRoutes(app);
registerDouyinRoutes(app);
registerCommissionRoutes(app);
registerKbRoutes(app);
registerExchangeRoutes(app);
registerKnowledgeExamsRoutes(app);
registerExamRunnerGrantRoutes(app);
registerTradeDocumentsRoutes(app);
registerPackagingPlanRoutes(app);
registerToolsRoutes(app);
registerOrganizationsRoutes(app);
registerAgentRoutes(app);
registerOrdersRoutes(app);
registerFilesRoutes(app);
registerLeadFinderRoutes(app);
registerProspectingRoutes(app);
registerReportsRoutes(app);
// 独立 CRM 能力开放中心：自动自省所有 CRM 路由并开放，与 Bot 完全解耦
registerCrmCapabilityHub(app);
// 自动回复 Bot：客户来消息且业务员没接时替先回一条（模型不通就停，绝不发模板）
registerAutoReplyRoutes(app);
registerAiComputeRoutes(app);

registerSwagger(app);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof MysqlDataImportError) {
    res.status(error.status).json({ message: error.message });
    return;
  }
  // 本机 CLI 不可用是「可恢复的执行环境问题」，不是服务器故障：
  // 必须把原因和 code 原样回给前端，否则用户只看到「服务器处理请求失败」，不知道该去起 Runner 还是换来源。
  if (error instanceof EngineUnavailableError) {
    res.status(error.status).json({ message: error.message, code: error.code, engineUnavailable: true });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ message: "参数格式错误", issues: error.issues });
    return;
  }
  if (typeof error === "object" && error && "type" in error && error.type === "entity.too.large") {
    // 带上 code：前端要把「体积超限」翻译成「压缩图片/改用网盘链接」，而不是原样甩「请求内容过大」
    res.status(413).json({ message: "请求内容过大", code: "PAYLOAD_TOO_LARGE" });
    return;
  }
  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ message: "JSON 格式不正确" });
    return;
  }
  if (typeof error === "object" && error && "status" in error) {
    const status = Number(error.status);
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      res.status(status).json({ message: error instanceof Error ? error.message : "请求被拒绝" });
      return;
    }
  }
  if (process.env.NODE_ENV !== "test") console.error(error);
  res.status(500).json({ message: "服务器处理请求失败" });
});

if (process.env.NODE_ENV !== "test") {
  // WhatsApp Web 桥接跑在本进程里（puppeteer + whatsapp-web.js）。浏览器 target 被回收时，
  // 库内部（Client.js 的 HTTPResponse.text 等）会抛 TargetCloseError 而没人 catch，
  // Node 24 默认把「未捕获的 Promise 拒绝」当致命错误直接退进程 ——
  // 于是一次会话断开升级成「整个 CRM 后端崩溃 → launchd 拉起 → 重试 → 再崩」的死循环
  // （实测 runs=107 次、233 条崩溃记录，界面上就是永远「正在启动本地消息通道」）。
  // 这类错误只否掉那一条浏览器会话，不该带走整个业务流程，因此降级为警告并继续运行。
  const BROWSER_GONE = /TargetCloseError|Target closed|Session closed|Protocol error|Execution context was destroyed|detached Frame|Cannot find context with specified id/i;
  process.on("unhandledRejection", (reason) => {
    const msg = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
    if (BROWSER_GONE.test(msg)) {
      console.warn(`[guard] 浏览器会话已关闭，忽略该 Promise 拒绝，进程继续运行：${msg}`);
      return;
    }
    // 其它未捕获拒绝同样不退出进程：桌面端宁可留一条错误日志，也不能让用户正在做的业务中断。
    console.error("[guard] 未捕获的 Promise 拒绝（进程继续运行）：", reason);
  });

  void startServer();
  // 兜底巡检：进程重启 / 扫码重连丢了定时器时，65 秒内把漏掉的会话补上
  startAutoReplyWorker();
  void loadComputePreferences();
  // 算力健康统计落盘在 app_settings；启动时读回，否则重启后「24 小时成功率」归零
  void loadComputeState();
}

export {
  app,
  setBusinessCardRecognizerForTest,
  setOutboundEmailDispatchObserverForTest,
  normalizeCrmCompanyName,
  isSameProviderOpportunity
} from "./server-core.js";
