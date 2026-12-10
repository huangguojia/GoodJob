// 外呼写信与草稿补全（含定时器）
import { getAiConfig } from "./ai-config.js";
import { runEngineCliJob } from "./engine-cli.js";
import { buildBackgroundResearch, persistBackgroundResearchRecord } from "./research/background.js";
import { OUTREACH_LETTER_MAX_ATTEMPTS, companyProfileForTeam, developmentEmailResearchInput, latestBackgroundResearch, outreachLetterEngineWaitMs, outreachLetterEnrichmentEnabled, outreachResearchEntityType, outreachWritingSenderFor } from "./shared-settings.js";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import {
  callAiModel,
  callAiModelResilient,
  callAiModelWithWebSearch,
  extractJsonObject
} from "../ai-model-runtime.js";
import { type OutreachWritingRuntime, type OutreachWritingTarget, ProspectOutreachBatchRunner, type ProspectOutreachBatchRuntime, toBatchSteps, writingTargetForItem } from "../prospect-outreach-batch.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../outreach-journey.js";
import { assembleDevelopmentEmailBrief, buildDevelopmentEmailFallback, buildDevelopmentEmailPrompt, checkDevelopmentEmailDraft, type DevelopmentEmailBrief, developmentEmailSignature, ensureDevelopmentEmailSignature, finalizePersonalization } from "../development-email-skill.js";
import {
  buildStageAwareSequence,
  OUTREACH_SEQUENCE_DEFAULT_STEPS,
  type OutreachWritingRecipient,
  type OutreachWritingResearch,
  type OutreachWritingSender
} from "../outreach-email-sequencer.js";
import { aiEngineAdapterLabel, clampAiEngineTimeout, engineCliProfile, readTeamAiEngineSettings, RESEARCH_ENGINE_SOURCES, resolveEngineSource } from "../ai-engine-settings.js";
import { acquisitionExtractedContacts, acquisitionPrimaryContact, applyResearchEnginePatch, buildEmailCliPrompt, buildResearchCliPrompt, type EngineAcquisitionCompany, extractAcquisitionFindings, extractEngineJson, normalizeAcquisitionCompanies, normalizeEmailPatch, normalizeKeyPeople, normalizeTenderReport, type ResearchKeyPerson, type TenderDailyReport } from "../ai-engine-prompts.js";
import type { BackgroundResearchRecord } from "../outreach-journey.js";
import { type OutboundEmailLog, type OutreachSequence, type OutreachSequenceStepSnapshot, type OutreachStageKey, type ProspectOutreachBatch, type ProspectOutreachBatchItem, type ProspectOutreachBatchPolicy, type ProspectOutreachPlan } from "../types.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

async function writeOutreachLetter(options: {
  owner: SessionUser;
  source: "ai" | "cli";
  stageKey: OutreachStageKey;
  sender: OutreachWritingSender;
  recipient: OutreachWritingRecipient;
  research: OutreachWritingResearch;
  entityType: "lead" | "customer" | "prospect";
  entityId: string;
}): Promise<{ subject: string; body: string; engine: string } | null> {
  const brief = assembleDevelopmentEmailBrief({
    stageKey: options.stageKey,
    sender: options.sender,
    recipient: {
      company: options.recipient.company,
      contactName: options.recipient.contactName,
      email: options.recipient.email,
      country: options.recipient.country,
      market: options.recipient.market || "",
      context: options.recipient.context
    },
    research: options.research || null
  });
  const signatureText = developmentEmailSignature(brief);
  const fallback = buildDevelopmentEmailFallback(brief);

  if (options.source === "cli") {
    const result = await runEngineCliJob(options.owner, {
      kind: "email",
      entityType: options.entityType,
      entityId: options.entityId,
      request: {
        response: {
          draft: {
            entityType: options.entityType,
            entityId: options.entityId,
            recipientCompany: options.recipient.company,
            recipientName: options.recipient.contactName,
            to: options.recipient.email,
            subject: fallback.subject,
            body: fallback.body,
            from: options.owner.outboundEmail || "",
            senderName: options.sender.name,
            engine: fallback.basis
          }
        },
        brief,
        signatureText
      },
      prompt: buildEmailCliPrompt(buildDevelopmentEmailPrompt(brief)),
      waitMs: outreachLetterEngineWaitMs()
    });
    if (result.pending) return null;
    const draft = (result.payload as { draft?: { subject?: string; body?: string; engine?: string } }).draft;
    if (!draft?.body) return null;
    return {
      subject: (draft.subject || fallback.subject).slice(0, 160),
      body: draft.body.slice(0, 6000),
      engine: draft.engine || "本机 CLI"
    };
  }

  const config = getAiConfig(options.owner, "emailDraft");
  if (!config?.enabled || !config.apiKey) return null;
  try {
    const parsed = extractJsonObject(await callAiModel(config, buildDevelopmentEmailPrompt(brief), 12000)) as Record<string, unknown>;
    const body = typeof parsed.body === "string" ? parsed.body.trim() : "";
    if (!body) return null;
    return {
      subject: (typeof parsed.subject === "string" && parsed.subject.trim() ? parsed.subject.trim() : fallback.subject).slice(0, 160),
      // 与单封工坊同一套落款兜底：模型整段省略签名是实测发生过的
      body: ensureDevelopmentEmailSignature(body.slice(0, 5600), signatureText).slice(0, 6000),
      engine: config.name || config.model || "AI API"
    };
  } catch {
    return null;
  }
}

async function ensureOutreachResearch(owner: SessionUser, target: OutreachWritingTarget): Promise<BackgroundResearchRecord | null> {
  const entityType = outreachResearchEntityType(target.entityType);
  const existing = await latestBackgroundResearch(owner, entityType, target.entityId);
  if (existing) return existing;
  const outcome = await buildBackgroundResearch(owner, { entityType, entityId: target.entityId });
  if (!outcome) return null;
  if (outcome.kind === "research") {
    await persistBackgroundResearchRecord(owner, outcome.research);
    return latestBackgroundResearch(owner, entityType, target.entityId);
  }
  const result = await runEngineCliJob(owner, {
    kind: "research",
    entityType,
    entityId: target.entityId,
    request: { skeleton: outcome.skeleton },
    prompt: outcome.prompt,
    waitMs: outreachLetterEngineWaitMs()
  });
  if (result.pending) return null;
  // finalizeEngineCliJob 的 research 分支内部已经落档
  return latestBackgroundResearch(owner, entityType, target.entityId);
}

export function createOutreachWritingRuntime(actor: { id: string; teamId: string }): OutreachWritingRuntime {
  const store = getStore();
  const owner = store.users.find((item) => item.id === actor.id);
  const session = owner ? publicUser(owner) : null;
  const profile = companyProfileForTeam(actor.teamId);
  const sender: OutreachWritingSender = session
    ? outreachWritingSenderFor(session)
    : { name: "", company: profile.companyName, products: profile.productSummary, website: profile.website, signature: "" };
  /** 团队默认开发信来源只读一次，避免一条目标一次设置查询 */
  let emailSource: string | null = null;

  return {
    sender: () => sender,
    async resolve(_actor, target) {
      const journeyType: OutreachJourneyEntityType = target.entityType === "candidate" ? "prospect_candidate" : target.entityType;
      const journey = session
        ? await buildOutreachJourney(store, journeyType, target.entityId).catch(() => undefined)
        : undefined;
      const record = session
        ? await latestBackgroundResearch(session, outreachResearchEntityType(target.entityType), target.entityId)
        : null;
      if (emailSource === null) {
        emailSource = await readTeamAiEngineSettings(actor.teamId).then((settings) => settings.emailSource).catch(() => "template");
      }
      return {
        stageKey: journey?.stage.key || "not_contacted",
        stageSource: "derived" as const,
        research: developmentEmailResearchInput(record),
        researchId: record?.id || "",
        researchScore: record?.score || 0,
        needsResearch: !record,
        engineWrites: emailSource === "ai" || emailSource === "cli",
        enrichmentEnabled: outreachLetterEnrichmentEnabled(),
        maxSteps: OUTREACH_SEQUENCE_DEFAULT_STEPS
      };
    }
  };
}

interface OutreachLetterHost {
  ownerId: string;
  teamId: string;
  policy: ProspectOutreachBatchPolicy;
  items: ProspectOutreachBatchItem[];
  label: string;
}

let outreachLetterEnrichBusy = false;

async function enrichOutreachDraftLetters(reason: string) {
  if (!outreachLetterEnrichmentEnabled() || outreachLetterEnrichBusy) return;
  outreachLetterEnrichBusy = true;
  try {
    const store = getStore();
    const maxPerPass = Math.max(1, Math.min(20, Number(process.env.OUTREACH_LETTER_ENRICH_MAX || 2) || 2));
    const hosts: OutreachLetterHost[] = [
      // 只有草稿批次能改正文：放行后就冻结了（frozenPayload 已是最终内容）
      ...store.prospectOutreachBatches
        .filter((batch) => batch.status === "draft")
        .map((batch) => ({ ownerId: batch.ownerId, teamId: batch.teamId, policy: batch.policy, items: batch.items, label: "发信批次" })),
      // 自动方案：运行中/暂停中还有未投递的步骤，仍可以补写
      ...store.prospectOutreachPlans
        .filter((plan) => plan.status === "running" || plan.status === "paused")
        .map((plan) => ({ ownerId: plan.ownerId, teamId: plan.teamId, policy: plan.policy, items: plan.items, label: "自动方案" }))
    ];

    let processed = 0;
    for (const host of hosts) {
      if (processed >= maxPerPass) break;
      const pending = host.items.filter((item) => item.status === "ready" && item.letterStatus === "pending");
      if (!pending.length) continue;

      const owner = store.users.find((item) => item.id === host.ownerId);
      if (!owner) {
        pending.forEach((item) => {
          item.letterStatus = "failed";
          item.letterNote = "归属账号已不存在，无法补写正文，保留现有阶段模板版";
        });
        await store.persist();
        continue;
      }
      const session = publicUser(owner);
      const emailSource = await readTeamAiEngineSettings(host.teamId)
        .then((settings) => (settings.emailSource === "ai" || settings.emailSource === "cli" ? settings.emailSource : ""))
        .catch(() => "");

      for (const item of pending) {
        if (processed >= maxPerPass) break;
        const target = writingTargetForItem(store, item);
        if (!target) {
          item.letterStatus = "failed";
          item.letterNote = "目标已不存在或已被删除，保留现有阶段模板版";
          continue;
        }
        const attempts = (item.letterAttempts || 0) + 1;
        item.letterAttempts = attempts;

        // ① 背调：缺就补跑一次（同一个背调管线），这次没拿到就下次再试
        let record: BackgroundResearchRecord | null = item.researchId
          ? await latestBackgroundResearch(session, outreachResearchEntityType(target.entityType), target.entityId)
          : null;
        if (!record && host.policy.autoResearch !== false) {
          record = await ensureOutreachResearch(session, target);
          if (!record) {
            if (attempts >= OUTREACH_LETTER_MAX_ATTEMPTS) {
              item.letterStatus = "failed";
              item.letterNote = `补跑背调失败（已试 ${attempts} 次），先用阶段蓝图成稿继续发送。`;
            } else {
              item.letterNote = `正在补跑背调（第 ${attempts} 次）…`;
            }
            processed += 1;
            continue;
          }
        }

        const research = developmentEmailResearchInput(record);
        const sender = outreachWritingSenderFor(session);
        const recipient: OutreachWritingRecipient = {
          company: target.company,
          contactName: target.contactName,
          email: item.recipient || target.email,
          country: target.country,
          context: target.context
        };

        // ② 用拿到的背调重写整条序列
        const sequence = buildStageAwareSequence({
          stageKey: item.stageKey,
          maxSteps: item.steps.length || OUTREACH_SEQUENCE_DEFAULT_STEPS,
          stepIntervalHours: host.policy.stepIntervalHours || 72,
          sender,
          recipient,
          research,
          coldOnly: true
        });
        if (sequence.blockedReason) {
          item.steps = [];
          item.letterStatus = "failed";
          item.letterNote = sequence.blockedReason;
          processed += 1;
          continue;
        }
        const rebuilt = toBatchSteps({ steps: sequence.steps, meta: {}, blockedReason: "" }, Date.now(), true);
        // 已投递/在投递的步骤不能被覆盖（自动方案会在入场后立刻发第 1 封）
        item.steps = rebuilt.map((step, index) => {
          const previous = item.steps[index];
          return previous && previous.status !== "pending" ? previous : step;
        });

        // ③ 引擎重写：团队默认开发信来源是 AI / CLI 时逐封交给引擎
        let engineWrote = 0;
        let engineFailed = 0;
        if (emailSource === "ai" || emailSource === "cli") {
          for (let index = 0; index < item.steps.length; index += 1) {
            const step = item.steps[index]!;
            if (step.status !== "pending") continue;
            const written = await writeOutreachLetter({
              owner: session,
              source: emailSource,
              stageKey: sequence.steps[index]?.stageKey || item.stageKey || "not_contacted",
              sender,
              recipient,
              research,
              entityType: outreachResearchEntityType(target.entityType),
              entityId: target.entityId
            });
            if (written) {
              step.subject = written.subject;
              step.body = written.body;
              engineWrote += 1;
            } else {
              engineFailed += 1;
            }
          }
        }

        item.researchId = record?.id || item.researchId || "";
        item.researchScore = record?.score ?? item.researchScore ?? 0;
        item.letterBasis = sequence.steps[0]?.basis || item.letterBasis || "";
        item.letterStatus = engineFailed && !engineWrote ? "failed" : "ready";
        item.letterPendingAt = "";
        item.letterEngine = engineWrote
          ? (emailSource === "cli" ? "本机 CLI" : "AI API")
          : "固定模板（阶段蓝图 + 背调）";
        item.letterNote = !record
          ? "本公司暂无背调留档，按阶段蓝图成稿。"
          : engineFailed
            ? `其中 ${engineFailed} 封引擎没写成，已保留阶段模板版。`
            : "";
        processed += 1;
      }
      await store.persist();
      console.log(`GoodJob CRM enriched outreach letters for ${host.label} (${reason})`);
    }
    if (processed) console.log(`GoodJob CRM enriched ${processed} outreach letter target(s) (${reason})`);
  } catch (error) {
    console.error("outreach letter enrichment failed", error);
  } finally {
    outreachLetterEnrichBusy = false;
  }
}

let outreachLetterEnrichTimer: NodeJS.Timeout | null = null;

export function startOutreachLetterEnrichmentScheduler() {
  if (!outreachLetterEnrichmentEnabled()) {
    console.log("GoodJob CRM outreach letter enrichment disabled (OUTREACH_LETTER_ENRICH=false)");
    return;
  }
  const pollMs = Math.max(10_000, Number(process.env.OUTREACH_LETTER_ENRICH_POLL_MS || 30_000) || 30_000);
  outreachLetterEnrichTimer = setInterval(() => void enrichOutreachDraftLetters("scheduled"), pollMs);
  void enrichOutreachDraftLetters("startup");
}

export function stopOutreachLetterEnrichmentScheduler() {
  if (outreachLetterEnrichTimer) clearInterval(outreachLetterEnrichTimer);
  outreachLetterEnrichTimer = null;
}
