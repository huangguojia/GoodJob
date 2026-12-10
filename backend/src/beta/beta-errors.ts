/** 内测模块统一错误：带 HTTP 状态码、前端可直出的中文文案、机器码与附加字段 */
export interface BetaErrorBody {
  message: string;
  code: string;
  retryAfter?: number;
  nextReleaseAt?: string | null;
}

export class BetaError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "BetaError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }

  toBody(): BetaErrorBody {
    return { message: this.message, code: this.code, ...this.extra } as BetaErrorBody;
  }
}

export const BETA_ERROR_CODES = [
  "CAPTCHA_INVALID",
  "INVALID_TARGET",
  "DISPOSABLE_EMAIL",
  "CODE_INVALID",
  "CODE_EXPIRED",
  "CODE_TOO_MANY",
  "PASSWORD_WEAK",
  "AGREEMENT_REQUIRED",
  "NAME_REQUIRED",
  "BETA_FULL",
  "BETA_BUSY",
  "IDENTITY_USED",
  "IDENTITY_CONFLICT",
  "RATE_LIMITED",
  "BETA_DISABLED",
  "CHANNEL_OFF",
  "MAIL_UNAVAILABLE",
  "SMS_UNAVAILABLE",
  "TEAM_EXPIRED",
  "TEAM_SUSPENDED",
  "TEAM_NOT_FOUND",
  "REGISTER_FAILED"
] as const;

export type BetaErrorCode = typeof BETA_ERROR_CODES[number];
