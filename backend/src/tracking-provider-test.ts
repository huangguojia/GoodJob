import assert from "node:assert/strict";
import { buildTrackingUpdate, getTrackingProvider, isSyncable } from "./tracking-provider.js";

process.env.NODE_ENV = "test";
delete process.env.TRACKING_17TRACK_TOKEN;

const provider = getTrackingProvider("dhl");
assert.equal(provider.name, "mock-carrier");
const snapshot = await provider.query({
  courier: "dhl",
  trackingCode: "TEST-TRACKING-001",
  shippedAt: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString()
});
assert.equal(snapshot.source, "carrier");
assert.match(snapshot.provider, /^mock:/u);
assert.ok(snapshot.events.length >= 2);
assert.ok(snapshot.events.at(-1)?.location);

assert.equal(isSyncable("draft", "  TEST-TRACKING-001  "), true);
assert.equal(isSyncable("shipped", "   "), false);
assert.equal(isSyncable("delivered", "TEST-TRACKING-001"), false);

const update = buildTrackingUpdate({ estimatedArrival: "2026-09-10" }, snapshot);
assert.equal(update.statusSource, "carrier");
assert.equal(update.syncError, "");
assert.equal(update.trackingEvents.length, snapshot.events.length);

// 生产档位但未配置 Token：自动回退本地轨迹，保证「有运单号即可查」。
process.env.NODE_ENV = "production";
delete process.env.TRACKING_17TRACK_TOKEN;
delete process.env.TRACKING_PROVIDER;
const fallbackProvider = getTrackingProvider("dhl");
assert.equal(fallbackProvider.name, "mock-carrier");
const fallbackSnapshot = await fallbackProvider.query({
  courier: "dhl",
  trackingCode: "TEST-TRACKING-001"
});
assert.match(fallbackSnapshot.provider, /^mock:/u);

// 显式强制真实 API 时才报 Token 缺失，便于排障。
process.env.TRACKING_PROVIDER = "real";
const forcedProvider = getTrackingProvider("dhl");
assert.equal(forcedProvider.name, "17track");
await assert.rejects(
  () => forcedProvider.query({ courier: "dhl", trackingCode: "TEST-TRACKING-001" }),
  /未配置真实物流查询 Token/u
);
delete process.env.TRACKING_PROVIDER;

// 配置 Token 后走真实 API。
process.env.TRACKING_17TRACK_TOKEN = "test-token";
assert.equal(getTrackingProvider("dhl").name, "17track");
delete process.env.TRACKING_17TRACK_TOKEN;

console.log("tracking provider tests: OK");
