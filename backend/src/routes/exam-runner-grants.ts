/**
 * 借用他人 CLI 改卷的授权单。
 *
 * 考生默认只能用自己绑的 Runner 批简答题；要用管理员的机器，必须先申请，
 * 管理员在站内信里同意后，有效期内（默认 24 小时）系统才会把卷子派到那台 Runner。
 *
 * 权限口径：
 * - 申请：同团队任意考生，只能申请本团队里「别人名下」的在线 Runner
 * - 审批：Runner 的主人，或有 training.manage 的同团队主管/管理员
 * - 撤销：申请人自己、Runner 主人、主管/管理员
 */
import type { Express } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { requireAuth } from "../auth.js";
import { asyncRoute, canManageTraining } from "../server-core.js";
import { createInternalNotification } from "../server-core/notifications.js";
import { getLocalRunnerService } from "../integrations/integration-runtime.js";
import { getStore } from "../store.js";
import type { ExamRunnerGrant, SessionUser } from "../types.js";

/** 授权有效期：一次性授权，默认 24 小时。 */
const GRANT_TTL_MS = 24 * 60 * 60 * 1000;

function canDecide(user: SessionUser, grant: ExamRunnerGrant) {
  if (grant.runnerOwnerId === user.id) return true;
  return canManageTraining(user) && grant.teamId === user.teamId;
}

function grantWithNames(grant: ExamRunnerGrant) {
  const store = getStore();
  const requester = store.users.find((item) => item.id === grant.requesterId);
  const owner = store.users.find((item) => item.id === grant.runnerOwnerId);
  return {
    ...grant,
    requesterName: requester?.name || grant.requesterId,
    runnerOwnerName: owner?.name || grant.runnerOwnerId,
    expired: Boolean(grant.expiresAt) && Date.parse(grant.expiresAt) <= Date.now()
  };
}

export function registerExamRunnerGrantRoutes(app: Express) {
  app.get("/api/exam-runner-grants", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const scope = String(req.query.scope || "mine");
    const teamId = req.user!.teamId;
    const visible = store.examRunnerGrants.filter((grant) => grant.teamId === teamId);
    const mine = visible.filter((grant) => grant.requesterId === req.user!.id);
    const toDecide = visible.filter((grant) => grant.status === "pending" && canDecide(req.user!, grant));
    const list = scope === "review" ? toDecide : scope === "all" ? visible : mine;
    // 同团队里别人名下、还在线的 Runner：候选人挑一台申请借用
    const service = getLocalRunnerService();
    const runners = service ? await service.teamRunners(req.user!).catch(() => []) : [];
    const borrowable = runners
      .filter((runner) => runner.ownerId !== req.user!.id && runner.status === "active" && runner.online)
      .map((runner) => ({
        id: runner.id,
        displayName: runner.displayName,
        ownerId: runner.ownerId,
        ownerName: store.users.find((item) => item.id === runner.ownerId)?.name || runner.ownerId,
        capabilities: runner.capabilities
      }));
    const activeGrants = mine.filter((grant) => grant.status === "approved" && Date.parse(grant.expiresAt || "") > Date.now());
    // 管理员视角：我（或我有权管的机器）发出去、还在生效的授权 —— 能看剩余时间与已用次数，也可提前收回
    const issued = visible.filter((grant) => grant.status === "approved"
      && Date.parse(grant.expiresAt || "") > Date.now()
      && canDecide(req.user!, grant));
    res.json({
      grants: list.map(grantWithNames),
      active: issued.map(grantWithNames),
      activeRunnerIds: activeGrants.map((grant) => grant.runnerId),
      borrowable,
      pendingForMe: toDecide.length,
      mineCount: mine.length,
      canManage: canManageTraining(req.user)
    });
  }));

  app.post("/api/exam-runner-grants", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      runnerId: z.string().min(1),
      examId: z.string().max(96).optional().default(""),
      reason: z.string().max(500).optional().default("")
    }).parse(req.body ?? {});
    const store = getStore();
    const service = getLocalRunnerService();
    const teamRunners = service ? await service.teamRunners(req.user!).catch(() => []) : [];
    const runner = teamRunners.find((item) => item.id === body.runnerId);
    if (!runner || runner.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "Runner 不存在或不在本团队" });
      return;
    }
    if (runner.ownerId === req.user!.id) {
      res.status(400).json({ message: "这台 Runner 本来就是你的，不需要申请" });
      return;
    }
    const duplicate = store.examRunnerGrants.find((grant) =>
      grant.requesterId === req.user!.id
      && grant.runnerId === runner.id
      && (grant.status === "pending" || (grant.status === "approved" && Date.parse(grant.expiresAt) > Date.now())));
    if (duplicate) {
      res.status(409).json({ message: duplicate.status === "pending" ? "已经申请过，等管理员处理" : "授权仍然有效，不需要重复申请", grant: grantWithNames(duplicate) });
      return;
    }
    const now = new Date().toISOString();
    const grant: ExamRunnerGrant = {
      id: `erg_${randomUUID()}`,
      teamId: req.user!.teamId,
      requesterId: req.user!.id,
      runnerId: runner.id,
      runnerOwnerId: runner.ownerId,
      runnerName: runner.displayName,
      examId: body.examId,
      reason: body.reason,
      status: "pending",
      expiresAt: "",
      decidedById: "",
      decidedAt: "",
      createdAt: now,
      updatedAt: now
    };
    store.examRunnerGrants.unshift(grant);
    const approver = store.users.find((item) => item.id === runner.ownerId);
    createInternalNotification({
      senderId: "system",
      recipientId: runner.ownerId,
      teamId: grant.teamId,
      subject: "有同事申请借用你的 CLI 改卷",
      content: `${req.user!.name || req.user!.id} 申请借用「${runner.displayName}」批阅考试简答题${body.reason ? `，理由：${body.reason}` : ""}。同意后 24 小时内有效，可在考试页随时撤销。`,
      relatedType: "exam",
      relatedId: body.examId,
      idempotencyKey: `exam-grant-request:${grant.id}`
    });
    await store.persist();
    res.status(201).json({ grant: grantWithNames(grant), approverName: approver?.name || "" });
  }));

  app.patch("/api/exam-runner-grants/:id", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({ action: z.enum(["approve", "reject", "revoke"]) }).parse(req.body ?? {});
    const store = getStore();
    const grant = store.examRunnerGrants.find((item) => item.id === req.params.id);
    if (!grant || grant.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "授权单不存在" });
      return;
    }
    const now = new Date();
    if (body.action === "revoke") {
      const allowed = grant.requesterId === req.user!.id || canDecide(req.user!, grant);
      if (!allowed) return void res.status(403).json({ message: "只有申请人、Runner 主人或主管可以撤销" });
      grant.status = "revoked";
    } else {
      if (!canDecide(req.user!, grant)) return void res.status(403).json({ message: "只有 Runner 主人或主管可以审批" });
      if (grant.status !== "pending") return void res.status(409).json({ message: "这条申请已经处理过了", grant: grantWithNames(grant) });
      grant.status = body.action === "approve" ? "approved" : "rejected";
      grant.expiresAt = body.action === "approve" ? new Date(now.getTime() + GRANT_TTL_MS).toISOString() : "";
    }
    grant.decidedById = req.user!.id;
    grant.decidedAt = now.toISOString();
    grant.updatedAt = grant.decidedAt;
    createInternalNotification({
      senderId: "system",
      recipientId: grant.requesterId,
      teamId: grant.teamId,
      subject: grant.status === "approved" ? "CLI 借用已同意" : grant.status === "rejected" ? "CLI 借用被拒绝" : "CLI 借用已撤销",
      content: grant.status === "approved"
        ? `「${grant.runnerName}」已授权给你批阅简答题，24 小时内有效（到 ${grant.expiresAt.slice(0, 16).replace("T", " ")}）。`
        : grant.status === "rejected"
          ? `管理员没有同意借用「${grant.runnerName}」，你的简答题仍用自己绑定的 Runner 批阅。`
          : `「${grant.runnerName}」的借用授权已撤销。`,
      relatedType: "exam",
      relatedId: grant.examId,
      idempotencyKey: `exam-grant-decision:${grant.id}:${grant.status}`
    });
    await store.persist();
    res.json({ grant: grantWithNames(grant) });
  }));
}
