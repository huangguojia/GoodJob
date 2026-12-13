// 请求上下文、搜客错误响应、ETag、候选变更持久化
import express, { type NextFunction, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { getStore, setStore, type CrmStore } from "../store.js";
import { ProspectSuperSearchError, ProspectSuperSearchRunner } from "../prospect-super-search.js";
import { activateProspectCampaign, createProspectCampaign, getProspectCampaign, prospectCampaignEtag, ProspectCampaignRequestError } from "../prospect-campaigns.js";
import { PROSPECT_LEAD_SOURCE_CHANNEL, ProspectLeadConversionError } from "../prospect-lead-conversion.js";
import {
  ProspectCoverageMemoryError
} from "../prospect-coverage-memory.js";
import { ProspectQualificationWorkflowError } from "../prospect-qualification-workflow.js";
import { ProspectQualificationError } from "../prospect-qualification.js";
import { assertCrmOutreachEligible, assertProspectEmailOutreachEligible, ProspectOutreachEligibilityError } from "../prospect-outreach-eligibility.js";
import { approveProspectStrategy, listProspectStrategies, prospectStrategyEtag, ProspectStrategyRequestError, updateProspectStrategy } from "../prospect-strategies.js";
import { createProspectRun, getProspectRun, prospectRunEtag, ProspectRunRequestError, validateProspectRunSecurity } from "../prospect-runs.js";
import { ProspectScheduleRequestError } from "../prospect-schedules.js";
import { refreshProspectScorecard } from "../prospect-scorecard.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

export async function persistCandidateChanges(
  store: CrmStore,
  candidates: WebsiteOpportunity[],
  persistOtherState = true
) {
  const scoredAt = new Date().toISOString();
  candidates.forEach((candidate) =>
    refreshProspectScorecard(store, candidate, scoredAt)
  );
  const candidateIds = [...new Set(candidates.map((item) => item.id))];
  if (store.persistProspectCandidates) {
    if (candidateIds.length) {
      await store.persistProspectCandidates(candidateIds);
    }
    if (persistOtherState) await store.persist();
    return;
  }
  await store.persist();
}

export function requestCorrelationId(req: Request) {
  const provided = String(req.header("X-Request-Id") || "").trim();
  return provided ? provided.slice(0, 100) : randomUUID();
}

export function sendProspectCampaignError(
  res: Response,
  error: unknown
) {
  if (!(error instanceof ProspectCampaignRequestError)
    && !(error instanceof ProspectStrategyRequestError)
    && !(error instanceof ProspectRunRequestError)
    && !(error instanceof ProspectScheduleRequestError)
    && !(error instanceof ProspectSuperSearchError)) return false;
  res.status(error.status).json({
    message: error.message,
    errorCode: error.code,
    ...error.details
  });
  return true;
}

export function sendProspectLeadConversionError(
  res: Response,
  error: unknown
) {
  if (error instanceof ProspectLeadConversionError) {
    res.status(error.status).json({
      message: error.message,
      errorCode: error.code
    });
    return true;
  }
  if (!(error instanceof ProspectCoverageMemoryError)) return false;
  const status = error.code === "PROSPECT_COVERAGE_INVALID"
    ? 400
    : [
        "PROSPECT_COVERAGE_CONCURRENCY_RETRY_EXHAUSTED",
        "PROSPECT_COVERAGE_CACHE_UNAVAILABLE",
        "PROSPECT_COVERAGE_COMMIT_OUTCOME_UNKNOWN"
      ].includes(error.code)
      ? 503
      : [
          "PROSPECT_COVERAGE_NOT_ELIGIBLE",
          "PROSPECT_COVERAGE_REPLAY_CONFLICT",
          "PROSPECT_COVERAGE_TEAM_BUSY"
        ].includes(error.code)
        ? 409
        : 500;
  res.status(status).json({
    message: error.message,
    errorCode: error.code
  });
  return true;
}

export function sendProspectQualificationError(
  res: Response,
  error: unknown
) {
  if (error instanceof ProspectQualificationWorkflowError
    || error instanceof ProspectOutreachEligibilityError) {
    res.status(error.status).json({
      message: error.message,
      errorCode: error.code
    });
    return true;
  }
  if (!(error instanceof ProspectQualificationError)) return false;
  const status = error.code.endsWith("_NOT_FOUND") ? 404
    : error.code.includes("STALE")
      || error.code.includes("CONFLICT")
      || error.code.includes("TRANSITION")
      ? 409
      : 400;
  res.status(status).json({
    message: error.message,
    errorCode: error.code
  });
  return true;
}

export function setProspectRunEtag(
  res: Response,
  payload: { run: { id: string; revision: number } }
) {
  res.setHeader("ETag", prospectRunEtag(payload.run));
  res.setHeader("Cache-Control", "no-store");
}
