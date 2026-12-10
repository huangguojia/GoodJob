/**
 * 短信通道（P6，第二期）。
 *
 * 现在只实现两个可用的 Provider：
 *  - console：开发/自测用，把验证码打到服务端日志，不花钱；
 *  - off：显式关闭。
 * 腾讯云 / 阿里云要等企业实名 + 签名模板批下来再填 env，
 * 这里先留出接口与「未配置就明确报错」的分支，避免静默失败。
 */
import { BetaError } from "./beta-errors.js";

export interface SmsSendResult {
  ok: boolean;
  id?: string;
  error?: string;
}

export interface SmsProvider {
  readonly name: string;
  send(input: { phone: string; code: string; templateId: string; signName: string }): Promise<SmsSendResult>;
}

function maskPhone(phone: string) {
  if (phone.length <= 4) return phone;
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

const consoleProvider: SmsProvider = {
  name: "console",
  async send(input) {
    console.log(`[beta-sms] to=${maskPhone(input.phone)} code=${input.code} template=${input.templateId || "-"}`);
    return { ok: true, id: `console-${Date.now()}` };
  }
};

function pendingProvider(name: string): SmsProvider {
  return {
    name,
    async send() {
      throw new BetaError(503, "SMS_UNAVAILABLE", "短信通道尚未接入，请先用邮箱申请");
    }
  };
}

export function resolveSmsProvider(configured: string): SmsProvider {
  const name = String(configured || "off").trim().toLowerCase();
  if (name === "console") return consoleProvider;
  if (name === "tencent" || name === "aliyun") {
    if (!process.env.BETA_SMS_SECRET_ID || !process.env.BETA_SMS_SECRET_KEY) return pendingProvider(name);
    // 密钥齐了但适配器还没写：明确报错，不假装发送成功
    return pendingProvider(name);
  }
  return {
    name: "off",
    async send() {
      throw new BetaError(503, "CHANNEL_OFF", "短信通道未开启，请用邮箱申请");
    }
  };
}

export const BETA_SMS_CONSOLE_PROVIDER = consoleProvider;
