// 知识库/考试权限、名片识别注入点
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import {
  recognizeBusinessCard,
  type BusinessCardRecognition
} from "../business-card-ocr.js";
import { getResourceHubRepository, knowledgeAssetTeamId, RESOURCE_RETENTION_DAYS, type ResourceEventInput } from "../resource-hub.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

export function canManageTraining(user?: SessionUser) {
  return hasIamPermission(user, "training.manage");
}

export function canSeeKnowledgeAsset(user: SessionUser, asset: ReturnType<typeof getStore>["knowledgeAssets"][number]) {
  const teamId = knowledgeAssetTeamId(getStore(), asset);
  if (teamId !== user.teamId || isPlatformIdentity(user)) return false;
  if (asset.status === "published") return true;
  return canSeeOwner(user, asset.ownerId, teamId);
}

export function normalizeKnowledgeSource(rawUrl: string) {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("请输入有效的资料 URL");
  }
  if (parsed.protocol !== "https:") throw new Error("资料链接必须使用 HTTPS");
  if (parsed.username || parsed.password) throw new Error("资料链接不能包含账号或密码");
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/u, "");
  const blockedHost = hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname === "0.0.0.0"
    || hostname === "::1"
    || /^127\./u.test(hostname)
    || /^10\./u.test(hostname)
    || /^192\.168\./u.test(hostname)
    || /^169\.254\./u.test(hostname)
    || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(hostname);
  if (!hostname || blockedHost) throw new Error("资料链接不能指向本机或内网地址");
  const isBaidu = hostname === "pan.baidu.com" || hostname === "yun.baidu.com";
  return {
    sourceUrl: parsed.toString(),
    sourceType: isBaidu ? "baidu_share" as const : "external_url" as const
  };
}

export function knowledgeAssetHasLink(asset: { sourceUrl?: string; sourceType?: string }) {
  return Boolean(asset.sourceUrl) && asset.sourceType !== "legacy";
}

export function knowledgeQualityFlags(asset: {
  title?: string;
  description?: string;
  tags?: string[];
  sourceUrl?: string;
  sourceType?: string;
}) {
  const flags: string[] = [];
  if (String(asset.title || "").trim().length < 6) flags.push("标题过短");
  if (!String(asset.description || "").trim()) flags.push("缺少说明");
  if (!Array.isArray(asset.tags) || !asset.tags.length) flags.push("缺少标签");
  if (!knowledgeAssetHasLink(asset)) flags.push("缺少链接");
  return flags;
}

export function canAccessExam(user: SessionUser, exam: Exam) {
  if (exam.teamId && exam.teamId !== "all" && exam.teamId !== user.teamId) return false;
  if (canManageTraining(user)) return true;
  if (exam.status !== "published") return false;
  // 试卷库：不点名指派，同团队里符合目标角色的人自己选着考
  if (exam.publishTarget === "library") {
    return exam.targetRole === "all" || exam.targetRole === user.role;
  }
  const assignments = getStore().examAssignments.filter((item) => item.examId === exam.id);
  if (assignments.length) return assignments.some((item) => item.userId === user.id && item.teamId === user.teamId);
  if (user.iamPermissions) return hasIamPermission(user, "training.read");
  return exam.targetRole === "all" || exam.targetRole === user.role;
}

export function canUseExamQuestion(user: SessionUser, question: ExamQuestion) {
  return !question.teamId || question.teamId === "all" || question.teamId === user.teamId;
}

type BusinessCardRecognizer = (
  dataUrl: string,
  mime: "image/png" | "image/jpeg" | "image/webp",
  config: AiModelConfig
) => Promise<BusinessCardRecognition>;

export let businessCardRecognizer: BusinessCardRecognizer = recognizeBusinessCard;

export function setBusinessCardRecognizerForTest(recognizer: BusinessCardRecognizer | null) {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("名片识别测试替身只能在测试环境使用");
  }
  businessCardRecognizer = recognizer || recognizeBusinessCard;
}

type OutboundEmailDispatchObservation = {
  userId: string;
  to: string;
  subject: string;
};

export let outboundEmailDispatchObserver:
  ((event: OutboundEmailDispatchObservation) => void) | null = null;

export function setOutboundEmailDispatchObserverForTest(
  observer: ((event: OutboundEmailDispatchObservation) => void) | null
) {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("邮件派发观察器只能在测试环境使用");
  }
  outboundEmailDispatchObserver = observer;
}
