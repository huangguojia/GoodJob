/**
 * 线索列表的「当地时刻」列 —— 客户此刻在他们那边几点、是不是上班时间。
 *
 * 为什么不用「国家 → 固定小时偏移」：
 *  - 有夏令时的国家（美/欧/智利/巴拉圭…）一年错两次，错的那几周就会在人家半夜发消息；
 *  - 线索的国家经常是空的，或写成 "USA"、"巴西 Brazil" 这种杂写法。
 * 所以先按电话号码国家码定 IANA 时区（最准），拿不到再退回国家名，最后交给 Intl
 * 算当地几点 —— 夏令时自动正确，不用每年维护偏移表。
 *
 * 作息口径与 KevinSaler / Lstarttalk 的跟进节奏保持一致：周一至周六 08:00-20:00。
 * 两边口径要是漂了，列表上写着「上班中」而脚本却搁置不发，会让人怀疑数据错了。
 */
import type { Lead } from "./models";

/** 上班时段 [起, 止)，当地小时。 */
const BUSINESS_HOURS: [number, number] = [8, 20];
/** 上班日，0 = 周日。与 KevinSaler 的 defaultPolicy 一致（周日不打扰）。 */
const BUSINESS_DAYS = [1, 2, 3, 4, 5, 6];

/** 国际电话区号 → IANA 时区（按字符串长度排序后匹配，避免 1 抢了 1809、7 抢了 86） */
const ZONE_BY_CC: Record<string, string> = {
  "1": "America/New_York", "7": "Europe/Moscow", "20": "Africa/Cairo", "27": "Africa/Johannesburg",
  "30": "Europe/Athens", "31": "Europe/Amsterdam", "32": "Europe/Brussels", "33": "Europe/Paris",
  "34": "Europe/Madrid", "36": "Europe/Budapest", "39": "Europe/Rome", "40": "Europe/Bucharest",
  "41": "Europe/Zurich", "43": "Europe/Vienna", "44": "Europe/London", "45": "Europe/Copenhagen",
  "46": "Europe/Stockholm", "47": "Europe/Oslo", "48": "Europe/Warsaw", "49": "Europe/Berlin",
  "51": "America/Lima", "52": "America/Mexico_City", "53": "America/Havana",
  "54": "America/Argentina/Buenos_Aires", "55": "America/Sao_Paulo", "56": "America/Santiago",
  "57": "America/Bogota", "58": "America/Caracas",
  "60": "Asia/Kuala_Lumpur", "61": "Australia/Sydney", "62": "Asia/Jakarta", "63": "Asia/Manila",
  "64": "Pacific/Auckland", "65": "Asia/Singapore", "66": "Asia/Bangkok",
  "81": "Asia/Tokyo", "82": "Asia/Seoul", "84": "Asia/Ho_Chi_Minh", "86": "Asia/Shanghai",
  "90": "Europe/Istanbul", "91": "Asia/Kolkata", "92": "Asia/Karachi", "94": "Asia/Colombo",
  "95": "Asia/Yangon", "98": "Asia/Tehran",
  "212": "Africa/Casablanca", "213": "Africa/Algiers", "216": "Africa/Tunis", "218": "Africa/Tripoli",
  "234": "Africa/Lagos", "249": "Africa/Khartoum", "254": "Africa/Nairobi", "255": "Africa/Dar_es_Salaam",
  "256": "Africa/Kampala", "260": "Africa/Lusaka", "263": "Africa/Harare",
  "351": "Europe/Lisbon", "352": "Europe/Luxembourg", "353": "Europe/Dublin", "354": "Atlantic/Reykjavik",
  "355": "Europe/Tirane", "356": "Europe/Malta", "357": "Asia/Nicosia", "358": "Europe/Helsinki",
  "359": "Europe/Sofia", "370": "Europe/Vilnius", "371": "Europe/Riga", "372": "Europe/Tallinn",
  "373": "Europe/Chisinau", "374": "Asia/Yerevan", "375": "Europe/Minsk", "380": "Europe/Kyiv",
  "381": "Europe/Belgrade", "382": "Europe/Podgorica", "385": "Europe/Zagreb", "386": "Europe/Ljubljana",
  "387": "Europe/Sarajevo", "389": "Europe/Skopje",
  "420": "Europe/Prague", "421": "Europe/Bratislava",
  "502": "America/Guatemala", "503": "America/El_Salvador", "504": "America/Tegucigalpa",
  "505": "America/Managua", "506": "America/Costa_Rica", "507": "America/Panama",
  "591": "America/La_Paz", "593": "America/Guayaquil",
  "595": "America/Asuncion", "598": "America/Montevideo",
  "855": "Asia/Phnom_Penh", "856": "Asia/Vientiane", "880": "Asia/Dhaka", "886": "Asia/Shanghai",
  "961": "Asia/Beirut", "962": "Asia/Amman", "963": "Asia/Damascus", "964": "Asia/Baghdad",
  "965": "Asia/Kuwait", "966": "Asia/Riyadh", "967": "Asia/Aden", "968": "Asia/Muscat",
  "971": "Asia/Dubai", "972": "Asia/Jerusalem", "973": "Asia/Bahrain", "974": "Asia/Qatar",
  "975": "Asia/Thimphu", "976": "Asia/Ulaanbaatar", "977": "Asia/Kathmandu",
  "992": "Asia/Dushanbe", "993": "Asia/Ashgabat", "994": "Asia/Baku", "995": "Asia/Tbilisi",
  "996": "Asia/Bishkek", "998": "Asia/Tashkent"
};

/** 国家名 → 时区（中英文混写都能认，匹配用 includes；长 key 先匹，避免「南」类短词误中） */
const ZONE_BY_COUNTRY: Record<string, string> = {
  brazil: "America/Sao_Paulo", 巴西: "America/Sao_Paulo",
  mexico: "America/Mexico_City", 墨西哥: "America/Mexico_City",
  argentina: "America/Argentina/Buenos_Aires", 阿根廷: "America/Argentina/Buenos_Aires",
  chile: "America/Santiago", 智利: "America/Santiago",
  peru: "America/Lima", 秘鲁: "America/Lima",
  colombia: "America/Bogota", 哥伦比亚: "America/Bogota",
  ecuador: "America/Guayaquil", 厄瓜多尔: "America/Guayaquil",
  bolivia: "America/La_Paz", 玻利维亚: "America/La_Paz",
  paraguay: "America/Asuncion", 巴拉圭: "America/Asuncion",
  uruguay: "America/Montevideo", 乌拉圭: "America/Montevideo",
  venezuela: "America/Caracas", 委内瑞拉: "America/Caracas",
  usa: "America/New_York", "united states": "America/New_York", america: "America/New_York",
  美国: "America/New_York",
  canada: "America/Toronto", 加拿大: "America/Toronto",
  "united kingdom": "Europe/London", uk: "Europe/London", england: "Europe/London", 英国: "Europe/London",
  portugal: "Europe/Lisbon", 葡萄牙: "Europe/Lisbon",
  spain: "Europe/Madrid", 西班牙: "Europe/Madrid",
  italy: "Europe/Rome", 意大利: "Europe/Rome",
  germany: "Europe/Berlin", 德国: "Europe/Berlin",
  france: "Europe/Paris", 法国: "Europe/Paris",
  poland: "Europe/Warsaw", 波兰: "Europe/Warsaw",
  netherlands: "Europe/Amsterdam", 荷兰: "Europe/Amsterdam",
  belgium: "Europe/Brussels", 比利时: "Europe/Brussels",
  turkey: "Europe/Istanbul", 土耳其: "Europe/Istanbul",
  russia: "Europe/Moscow", 俄罗斯: "Europe/Moscow",
  ukraine: "Europe/Kyiv", 乌克兰: "Europe/Kyiv",
  egypt: "Africa/Cairo", 埃及: "Africa/Cairo",
  "south africa": "Africa/Johannesburg", 南非: "Africa/Johannesburg",
  nigeria: "Africa/Lagos", 尼日利亚: "Africa/Lagos",
  kenya: "Africa/Nairobi", 肯尼亚: "Africa/Nairobi",
  morocco: "Africa/Casablanca", 摩洛哥: "Africa/Casablanca",
  india: "Asia/Kolkata", 印度: "Asia/Kolkata",
  pakistan: "Asia/Karachi", 巴基斯坦: "Asia/Karachi",
  bangladesh: "Asia/Dhaka", 孟加拉: "Asia/Dhaka",
  uae: "Asia/Dubai", "united arab emirates": "Asia/Dubai", 阿联酋: "Asia/Dubai",
  "saudi arabia": "Asia/Riyadh", 沙特阿拉伯: "Asia/Riyadh", 沙特: "Asia/Riyadh",
  iran: "Asia/Tehran", 伊朗: "Asia/Tehran",
  iraq: "Asia/Baghdad", 伊拉克: "Asia/Baghdad",
  israel: "Asia/Jerusalem", 以色列: "Asia/Jerusalem",
  vietnam: "Asia/Ho_Chi_Minh", 越南: "Asia/Ho_Chi_Minh",
  thailand: "Asia/Bangkok", 泰国: "Asia/Bangkok",
  indonesia: "Asia/Jakarta", 印度尼西亚: "Asia/Jakarta", 印尼: "Asia/Jakarta",
  malaysia: "Asia/Kuala_Lumpur", 马来西亚: "Asia/Kuala_Lumpur",
  philippines: "Asia/Manila", 菲律宾: "Asia/Manila",
  singapore: "Asia/Singapore", 新加坡: "Asia/Singapore",
  china: "Asia/Shanghai", 中国: "Asia/Shanghai",
  japan: "Asia/Tokyo", 日本: "Asia/Tokyo",
  korea: "Asia/Seoul", southkorea: "Asia/Seoul", 韩国: "Asia/Seoul",
  australia: "Australia/Sydney", 澳大利亚: "Australia/Sydney",
  "new zealand": "Pacific/Auckland", 新西兰: "Pacific/Auckland"
};

/** 时区末段 → 中文城市名。只覆盖常见贸易地，认不出就退回英文城市名。 */
const CITY_CN: Record<string, string> = {
  Sao_Paulo: "圣保罗", Mexico_City: "墨西哥城", Buenos_Aires: "布宜诺斯艾利斯", Santiago: "圣地亚哥",
  Lima: "利马", Bogota: "波哥大", Guayaquil: "瓜亚基尔", La_Paz: "拉巴斯", Asuncion: "亚松森",
  Montevideo: "蒙得维的亚", Caracas: "加拉加斯", Havana: "哈瓦那", Panama: "巴拿马城",
  New_York: "纽约", Toronto: "多伦多", Chicago: "芝加哥", Los_Angeles: "洛杉矶", Vancouver: "温哥华",
  London: "伦敦", Paris: "巴黎", Berlin: "柏林", Madrid: "马德里", Lisbon: "里斯本", Rome: "罗马",
  Amsterdam: "阿姆斯特丹", Brussels: "布鲁塞尔", Zurich: "苏黎世", Vienna: "维也纳",
  Warsaw: "华沙", Prague: "布拉格", Budapest: "布达佩斯", Bucharest: "布加勒斯特",
  Athens: "雅典", Istanbul: "伊斯坦布尔", Moscow: "莫斯科", Kyiv: "基辅", Copenhagen: "哥本哈根",
  Stockholm: "斯德哥尔摩", Oslo: "奥斯陆", Helsinki: "赫尔辛基", Dublin: "都柏林", Sofia: "索非亚",
  Cairo: "开罗", Johannesburg: "约翰内斯堡", Lagos: "拉各斯", Nairobi: "内罗毕",
  Casablanca: "卡萨布兰卡", Algiers: "阿尔及尔", Tunis: "突尼斯", Khartoum: "喀土穆",
  Dubai: "迪拜", Riyadh: "利雅得", Jeddah: "吉达", Kuwait: "科威特城", Doha: "多哈",
  Manama: "麦纳麦", Muscat: "马斯喀特", Tehran: "德黑兰", Baghdad: "巴格达", Beirut: "贝鲁特",
  Jerusalem: "耶路撒冷", Amman: "安曼", Damascus: "大马士革", Karachi: "卡拉奇",
  Kolkata: "加尔各答", Dhaka: "达卡", Colombo: "科伦坡", Kathmandu: "加德满都",
  Yangon: "仰光", Bangkok: "曼谷", Jakarta: "雅加达", Kuala_Lumpur: "吉隆坡",
  Singapore: "新加坡", Manila: "马尼拉", "Ho_Chi_Minh": "胡志明市", Phnom_Penh: "金边",
  Vientiane: "万象", Shanghai: "北京", Tokyo: "东京", Seoul: "首尔", Taipei: "台北",
  Sydney: "悉尼", Melbourne: "墨尔本", Auckland: "奥克兰", Tbilisi: "第比利斯",
  Baku: "巴库", Tashkent: "塔什干", Almaty: "阿拉木图", Ulaanbaatar: "乌兰巴托",
  Santiago_de_Cuba: "圣地亚哥", Guatemala: "危地马拉城", El_Salvador: "圣萨尔瓦多",
  Tegucigalpa: "特古西加尔巴", Managua: "马那瓜", Costa_Rica: "圣何塞",
  Reykjavik: "雷克雅未克", Luxembourg: "卢森堡", Valletta: "瓦莱塔", Nicosia: "尼科西亚",
  Tirane: "地拉那", Belgrade: "贝尔格莱德", Zagreb: "萨格勒布", Ljubljana: "卢布尔雅那",
  Sarajevo: "萨拉热窝", Skopje: "斯科普里", Podgorica: "波德戈里察", Vilnius: "维尔纽斯",
  Riga: "里加", Tallinn: "塔林", Chisinau: "基希讷乌", Yerevan: "埃里温", Minsk: "明斯克",
  Bratislava: "布拉迪斯拉发", Lusaka: "卢萨卡", Harare: "哈拉雷", Dar_es_Salaam: "达累斯萨拉姆",
  Kampala: "坎帕拉", Tripoli: "的黎波里", Montreal: "蒙特利尔", Phoenix: "凤凰城",
  Denver: "丹佛", Houston: "休斯顿", Anchorage: "安克雷奇", Honolulu: "檀香山",
  Bogota_: "波哥大", Port_of_Spain: "西班牙港", Kingston: "金斯敦", Santo_Domingo: "圣多明各",
  San_Juan: "圣胡安", Brasilia: "巴西利亚", Manaus: "马瑙斯", Recife: "累西腓",
  Fortaleza: "福塔莱萨", Belem: "贝伦", Cuiaba: "库亚巴", Campo_Grande: "大坎普",
  Rio_Branco: "里奥布兰科", Porto_Velho: "波多韦柳", Boa_Vista: "博阿维斯塔", Macapa: "马卡帕",
  Noronha: "费尔南多", Santarem: "圣塔伦", Aracaju: "阿拉卡茹", Bahia: "萨尔瓦多",
  Maceio: "马塞约", Natal: "纳塔尔", Para: "贝伦", Sao_Paulo_: "圣保罗"
};

/** 周的英文缩写（Intl 给的就是这三个字母） */
const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 状态机：上班中 / 休息日 / 深夜 / 已下班。给列表配色和文案用。 */
export type ClockPhase = "work" | "rest" | "night" | "off";

const PHASE_LABEL: Record<ClockPhase, string> = {
  work: "上班中",
  rest: "休息日",
  night: "深夜",
  off: "已下班"
};

export interface WorldClock {
  zone: string;
  /** 时区的中文城市名，认不出退回英文末段 */
  city: string;
  hour: number;
  minute: number;
  /** 当地 `HH:MM` */
  hhmm: string;
  weekday: number;
  weekdayCn: string;
  date: string;
  phase: ClockPhase;
  phaseLabel: string;
  /** 时区是怎么认出来的，例如「号码 +55」/「国家 巴西」，写进 title 便于排错 */
  from: string;
}

/**
 * `Intl.DateTimeFormat` 构造一次要几十微秒，列表每次重绘几十行、
 * 每分钟还要整表刷新一遍，不缓存会白白吃掉主线程。
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  const cached = formatters.get(zone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  formatters.set(zone, formatter);
  return formatter;
}

const CC_KEYS = Object.keys(ZONE_BY_CC).sort((a, b) => b.length - a.length);

function zoneFromPhone(phone: string): { zone: string; from: string } | null {
  let digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  for (const cc of CC_KEYS) {
    if (digits.startsWith(cc)) return { zone: ZONE_BY_CC[cc], from: `号码 +${cc}` };
  }
  return null;
}

function zoneFromCountry(country: string): { zone: string; from: string } | null {
  const key = String(country || "").toLowerCase().trim();
  if (!key) return null;
  const exact = ZONE_BY_COUNTRY[key];
  if (exact) return { zone: exact, from: `国家 ${country}` };
  // includes 匹配要长 key 优先：「saudi arabia」不能被「arabia」之类的短词抢走
  const hit = Object.keys(ZONE_BY_COUNTRY)
    .sort((a, b) => b.length - a.length)
    .find((candidate) => key.includes(candidate));
  return hit ? { zone: ZONE_BY_COUNTRY[hit], from: `国家 ${country}` } : null;
}

/** 号码优先（带国家码的号码最可信），国家名兜底 */
export function resolveZone(input: { phone?: string; country?: string } = {}): { zone: string; from: string } | null {
  return zoneFromPhone(input.phone || "") || zoneFromCountry(input.country || "") || null;
}

function cityOf(zone: string): string {
  const tail = zone.split("/").pop() || zone;
  return CITY_CN[tail] || tail.replace(/_/g, " ");
}

function phaseOf(hour: number, weekday: number): ClockPhase {
  if (!BUSINESS_DAYS.includes(weekday)) return "rest";
  if (hour < BUSINESS_HOURS[0]) return "night";
  if (hour >= BUSINESS_HOURS[1]) return "off";
  return "work";
}

export function worldClockOf(input: { phone?: string; country?: string }, at: Date = new Date()): WorldClock | null {
  const hit = resolveZone(input);
  if (!hit) return null;
  try {
    const parts: Record<string, string> = {};
    for (const part of formatterFor(hit.zone).formatToParts(at)) parts[part.type] = part.value;
    // 有的引擎在 hour12:false 下把午夜给成 "24"，不归一就会差一整天
    const hour = Number(parts.hour) % 24;
    const minute = Number(parts.minute);
    const weekdayIndex = WEEKDAY_ABBR.indexOf(parts.weekday);
    const weekday = weekdayIndex < 0 ? 0 : weekdayIndex;
    const phase = phaseOf(hour, weekday);
    return {
      zone: hit.zone,
      city: cityOf(hit.zone),
      hour,
      minute,
      hhmm: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      weekday,
      weekdayCn: WEEKDAY_CN[weekday] || "",
      date: `${parts.year}-${parts.month}-${parts.day}`,
      phase,
      phaseLabel: PHASE_LABEL[phase],
      from: hit.from
    };
  } catch {
    return null;
  }
}

function tooltip(clock: WorldClock): string {
  return `当地 ${clock.weekdayCn} ${clock.hhmm} · ${clock.phaseLabel}（${clock.zone}，时区按${clock.from}判定；上班时段 ${BUSINESS_HOURS[0]}:00-${BUSINESS_HOURS[1]}:00，周日不打扰）`;
}

/** 列表单元格：大字当地时刻 + 小字状态。城市/时区放 title，避免把列撑宽。 */
export function worldClockCell(lead: Pick<Lead, "phone" | "country">): string {
  const clock = worldClockOf(lead);
  if (!clock) {
    return `<div class="lead-clock-cell is-unknown" title="号码和国家都认不出时区 —— 补一个带国家码的电话，或在国家字段写清楚国名"><b>--:--</b><span>时区未知</span></div>`;
  }
  return `<div class="lead-clock-cell is-${clock.phase}" data-wc-zone="${clock.zone}" data-wc-city="${clock.city}" data-wc-kind="cell" title="${tooltip(clock)}"><b>${clock.hhmm}</b><span>${clock.phaseLabel}</span></div>`;
}

/**
 * 抽屉「联系与需求」网格里的一格。
 * 不做头部胶囊：标题长短不定，胶囊被挤到第二行时和「未跟进」不在一条基线上，看着散。
 * 放进网格位置永远固定，而且能顺带把星期和时区写在 title 里。
 */
export function worldClockField(lead: Pick<Lead, "phone" | "country">): string {
  const clock = worldClockOf(lead);
  if (!clock) {
    return `<div class="info info-clock is-unknown" title="号码和国家都认不出时区"><span>当地时间</span><b>时区未知</b></div>`;
  }
  return `<div class="info info-clock is-${clock.phase}" data-wc-zone="${clock.zone}" data-wc-city="${clock.city}" data-wc-kind="field" title="${tooltip(clock)}"><span>当地时间</span><b>${clock.weekdayCn} ${clock.hhmm} · ${clock.phaseLabel}</b></div>`;
}

/** 移动卡片里的一枚 meta：「15:41 上班中」 */
export function worldClockMeta(lead: Pick<Lead, "phone" | "country">): string {
  const clock = worldClockOf(lead);
  if (!clock) return "";
  return `<i class="lead-clock-meta is-${clock.phase}" data-wc-zone="${clock.zone}" data-wc-city="${clock.city}" data-wc-kind="meta" title="${tooltip(clock)}">${clock.hhmm} ${clock.phaseLabel}</i>`;
}

const ALL_PHASES: ClockPhase[] = ["work", "rest", "night", "off"];

/**
 * 只改文本和 class，不重绘整表 —— 整表重绘会把滚动位置、勾选状态和 hover 一起打掉。
 * 每个元素都带着自己的时区，所以一次遍历能同时喂单元格、胶囊和移动卡片。
 */
export function tickWorldClocks(now: Date = new Date()) {
  const nodes = document.querySelectorAll<HTMLElement>("[data-wc-zone]");
  if (!nodes.length) return;
  const cache = new Map<string, WorldClock | null>();
  nodes.forEach((node) => {
    const zone = node.dataset.wcZone || "";
    if (!zone) return;
    // 同一页里巴西线索常常十几条，按时区缓存，一屏最多算 5-6 次
    if (!cache.has(zone)) cache.set(zone, clockForZone(zone, now));
    const clock = cache.get(zone);
    if (!clock) return;
    node.classList.remove(...ALL_PHASES.map((phase) => `is-${phase}`));
    node.classList.add(`is-${clock.phase}`);
    const kind = node.dataset.wcKind || "cell";
    if (kind === "cell") {
      const big = node.querySelector("b");
      const small = node.querySelector("span");
      if (big) big.textContent = clock.hhmm;
      if (small) small.textContent = clock.phaseLabel;
    } else if (kind === "field") {
      const value = node.querySelector("b");
      if (value) value.textContent = `${clock.weekdayCn} ${clock.hhmm} · ${clock.phaseLabel}`;
    } else if (kind === "meta") {
      node.textContent = `${clock.hhmm} ${clock.phaseLabel}`;
    }
    node.title = tooltip(clock);
  });
}

/** 已知 IANA 时区 → 当地信息（tick 复用，不再走一遍号码/国家猜测） */
function clockForZone(zone: string, at: Date): WorldClock | null {
  try {
    const parts: Record<string, string> = {};
    for (const part of formatterFor(zone).formatToParts(at)) parts[part.type] = part.value;
    const hour = Number(parts.hour) % 24;
    const minute = Number(parts.minute);
    const weekdayIndex = WEEKDAY_ABBR.indexOf(parts.weekday);
    const weekday = weekdayIndex < 0 ? 0 : weekdayIndex;
    const phase = phaseOf(hour, weekday);
    return {
      zone,
      city: cityOf(zone),
      hour,
      minute,
      hhmm: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      weekday,
      weekdayCn: WEEKDAY_CN[weekday] || "",
      date: `${parts.year}-${parts.month}-${parts.day}`,
      phase,
      phaseLabel: PHASE_LABEL[phase],
      from: "已识别的时区"
    };
  } catch {
    return null;
  }
}

let timerStarted = false;

/**
 * 每分钟整点刷新一次（不是每 10 秒轮询）—— 分钟级显示不需要更细，
 * 对齐到分界线则不会出现「明明 15:00 了还显示 14:59」的尴尬。
 */
export function startWorldClock() {
  if (timerStarted) return;
  timerStarted = true;
  const schedule = () => {
    const wait = 60_000 - (Date.now() % 60_000) + 150;
    window.setTimeout(() => {
      tickWorldClocks();
      schedule();
    }, wait);
  };
  schedule();
}
