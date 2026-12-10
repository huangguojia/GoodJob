import { isIP } from "node:net";

export function normalizeNetworkHostname(hostname: string) {
  return hostname.toLocaleLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
}

function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || a >= 224;
}

function isPrivateIpv6(address: string) {
  const normalized = address.toLowerCase().split("%")[0];
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice("::ffff:".length);
    if (mapped.includes(".")) return isPrivateIpv4(mapped);
    const parts = mapped.split(":");
    if (parts.length === 2 && parts.every((part) => /^[0-9a-f]{1,4}$/.test(part))) {
      const high = Number.parseInt(parts[0], 16);
      const low = Number.parseInt(parts[1], 16);
      return isPrivateIpv4([
        high >> 8,
        high & 0xff,
        low >> 8,
        low & 0xff
      ].join("."));
    }
    return true;
  }
  return normalized === "::"
    || normalized === "::1"
    || normalized.startsWith("fc")
    || normalized.startsWith("fd")
    || normalized.startsWith("fe8")
    || normalized.startsWith("fe9")
    || normalized.startsWith("fea")
    || normalized.startsWith("feb");
}

export function isPrivateNetworkAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

/**
 * 仅识别本机回环地址：127.0.0.0/8、::1、localhost。
 * 用于放行本机推理网关（如 Magpie / Ollama），**不**放开 10.x、192.168.x、172.16-31 等其它私网，
 * 避免把「允许本机服务」变成内网横向访问通道。
 */
export function isLoopbackHostname(hostname: string) {
  const normalized = normalizeNetworkHostname(hostname);
  if (!normalized) return false;
  if (normalized === "localhost") return true;
  const family = isIP(normalized);
  if (family === 4) return normalized.split(".")[0] === "127";
  if (family === 6) {
    if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
    if (normalized.startsWith("::ffff:")) {
      const mapped = normalized.slice("::ffff:".length);
      return isIP(mapped) === 4 && mapped.split(".")[0] === "127";
    }
  }
  return false;
}

export function isForbiddenNetworkHostname(hostname: string) {
  const normalized = normalizeNetworkHostname(hostname);
  if (!normalized) return true;
  if (isIP(normalized)) return isPrivateNetworkAddress(normalized);
  return normalized === "localhost"
    || normalized.endsWith(".localhost")
    || normalized.endsWith(".local")
    || normalized.endsWith(".internal")
    || normalized.endsWith(".home.arpa");
}
