/**
 * 时区相关的两个纯函数。
 *
 * 为什么单独一个文件：定时节奏（`automation-rhythm`）与跟进同步（`followup-sync`）都要
 * 「按业务员所在时区算今天是几号」和「算出下一次几点」。各存一份的实现迟早会漂——
 * 一个用 `en-CA`、一个用 `en-US`（后者给出 `10/14/2026`，切片就全错），
 * 而症状是「同步记到了昨天」，极难查。
 */

/** 本地时区下的 `YYYY-MM-DD`。 */
export function localDate(timezone: string, value: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
}

/** `Intl` 的 formatter 构造不便宜，导入一份几千条的历史时会被调几千次，按时区缓存。 */
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

function offsetFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = offsetFormatters.get(timezone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  offsetFormatters.set(timezone, formatter);
  return formatter;
}

/** 某个时刻在指定时区里比 UTC 快多少毫秒（东八区 = +8h）。时区不合法返回 0。 */
export function zoneOffsetMs(timezone: string, instant: Date): number {
  try {
    const parts = Object.fromEntries(offsetFormatter(timezone).formatToParts(instant).map((part) => [part.type, part.value]));
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      // 有的引擎在 hour12:false 下把午夜给成 "24"，不归一就会整整差一天。
      Number(parts.hour) % 24,
      Number(parts.minute),
      Number(parts.second)
    );
    return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
  } catch {
    return 0;
  }
}

/**
 * 「墙上时间」→ 真实时刻。
 *
 * 为什么需要它：WhatsApp 导出的时间戳（`[16:17, 24/11/2026]`）是**用户手机的本地时间**，
 * 不带时区。以前直接 `Date.UTC(...)` 当 UTC 存，等于给东八区的每条消息凭空加了 8 小时 ——
 * 昨天 16:17 的聊天会变成「今天 00:17」，跟进同步就把它算成了今天（实测踩过，
 * 用户看到的是「今天聊了三个，只算进去一个」）。
 *
 * 两轮求偏移是处理夏令时的常规做法：第一轮用「把墙上时间当 UTC」去查偏移，第二轮用
 * 换算后的时刻再查一次，跨越切换点时才不会差一小时。
 */
export function zonedWallClockToUtc(
  wallClock: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  timezone: string
): Date {
  const { year, month, day, hour, minute } = wallClock;
  const second = wallClock.second ?? 0;
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!timezone) return new Date(guess);
  const firstOffset = zoneOffsetMs(timezone, new Date(guess));
  let stamp = guess - firstOffset;
  const secondOffset = zoneOffsetMs(timezone, new Date(stamp));
  if (secondOffset !== firstOffset) stamp = guess - secondOffset;
  return new Date(stamp);
}

/**
 * 下一个「本地时区的 hour:minute」对应的 UTC 时刻。
 * 从现在往后最多找 48 小时；找不到（时区数据异常）就退到 24 小时后，绝不返回一个过去的时刻
 * —— 返回过去时刻会让定时任务每 60 秒触发一次。
 */
export function nextDaily(hour: number, minute: number, timezone: string): string {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const start = Date.now() + 60_000;
  for (let offset = 0; offset <= 48 * 60; offset += 1) {
    const candidate = new Date(start + offset * 60_000);
    const parts = Object.fromEntries(formatter.formatToParts(candidate).map((part) => [part.type, part.value]));
    if (Number(parts.hour) === hour && Number(parts.minute) === minute) return candidate.toISOString();
  }
  return new Date(start + 24 * 3_600_000).toISOString();
}
