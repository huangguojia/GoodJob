import type { EspoFetch, EspoRecord } from "./espocrm.js";

// ---------------------------------------------------------------------------
// EspoCRM REST API 测试夹具：按官方返回格式（{ total, list }、phoneNumberData、
// emailAddressData、assignedUserName、自定义字段 c* 前缀）造的**虚构**数据。
// 公司、人名、电话、邮箱全部是编的（example.com / 138 0000 xxxx），不含任何真实信息。
//
// 用途：单测，以及本地联调时起一个假的 EspoCRM（scripts/espocrm-fixture-server）。
// ---------------------------------------------------------------------------

export const ESPO_FIXTURE: Record<string, EspoRecord[]> = {
  Account: [
    {
      id: "acc001",
      name: "宁波示例供应链有限公司",
      type: "Customer",
      cCustomerType: "直客",
      cEmployeeCount: "1-10",
      cContactName: "王示例",
      cContactTitle: "总经理",
      phoneNumber: "13800000001",
      phoneNumberData: [
        { phoneNumber: "13800000001", primary: true, type: "Mobile", optOut: false, invalid: false },
        { phoneNumber: "0574-00000001", primary: false, type: "Office", optOut: false, invalid: false }
      ],
      emailAddress: "wang@example.com",
      emailAddressData: [
        { emailAddress: "wang@example.com", lower: "wang@example.com", primary: true, optOut: false, invalid: false },
        { emailAddress: "sales@example.com", lower: "sales@example.com", primary: false, optOut: false, invalid: false }
      ],
      cLandline: "0574-00000002",
      cQq: "10000001",
      cWechat: "demo_wechat_1",
      cOtherClues: "WCA\nWCAID:000001\nJCTRANS\nJCTRANSID:000002",
      website: "https://www.example.com",
      billingAddressCountry: "中国",
      assignedUserId: "espoU1",
      assignedUserName: "Mia-销售视角",
      teamsIds: ["espoT1"],
      teamsNames: { espoT1: "个人-Mia销售" },
      createdAt: "2026-12-01 02:00:00"
    },
    {
      id: "acc002",
      name: "示例国际货运代理有限公司",
      cCustomerType: "同行",
      cEmployeeCount: "11-50",
      cContactName: "李示例",
      cContactTitle: "操作经理",
      phoneNumberData: [{ phoneNumber: "13800000003", primary: true, type: "Mobile" }],
      emailAddressData: [{ emailAddress: "li@example.org", primary: true }],
      billingAddressCountry: "中国",
      assignedUserId: null,
      assignedUserName: null,
      createdAt: "2026-12-02 03:00:00"
    },
    {
      id: "acc003",
      name: "",
      createdAt: "2026-12-02 04:00:00"
    }
  ],
  Contact: [
    {
      id: "con001",
      name: "王示例",
      firstName: "示例",
      lastName: "王",
      title: "总经理",
      accountId: "acc001",
      accountName: "宁波示例供应链有限公司",
      phoneNumberData: [{ phoneNumber: "13800000001", primary: true, type: "Mobile" }],
      emailAddressData: [{ emailAddress: "wang@example.com", primary: true }],
      cWechat: "demo_wechat_1",
      createdAt: "2026-12-01 02:05:00"
    },
    {
      id: "con002",
      name: "赵示例",
      title: "采购",
      accountId: "acc001",
      phoneNumberData: [{ phoneNumber: "13800000004", primary: true, type: "Mobile" }],
      createdAt: "2026-12-01 02:06:00"
    },
    {
      id: "con003",
      name: "孤立联系人",
      accountId: "acc999",
      createdAt: "2026-12-01 02:07:00"
    }
  ],
  CVisitRecord: [
    {
      id: "vis001",
      name: "上门介绍美线双清",
      accountId: "acc001",
      cVisitAt: "2026-12-03 06:30:00",
      cVisitMethod: "上门拜访",
      description: "介绍美国双清 DDP 门到门，客户关心螺纹条清关加价。",
      cResult: "客户同意下周发一票询价",
      cNextStep: "周一跟进询价",
      contactName: "王示例",
      createdAt: "2026-12-03 07:00:00"
    },
    {
      id: "vis002",
      name: "电话回访",
      parentType: "Account",
      parentId: "acc002",
      cVisitAt: "2026-12-04 01:00:00",
      cVisitMethod: "电话",
      description: "同行询问休斯顿送仓价",
      createdAt: "2026-12-04 01:10:00"
    }
  ],
  CMarkupRule: [
    { id: "mk001", name: "汽车轮毂", cAmount: 2000, createdAt: "2026-11-28 02:00:00" },
    { id: "mk002", name: "气垫床", cAmount: 1000, createdAt: "2026-11-28 02:00:01" },
    { id: "mk003", name: "童车", cAmount: 1000, createdAt: "2026-11-28 02:00:02" },
    { id: "mk004", name: "地板", cAmount: 1000, createdAt: "2026-11-28 02:00:03" },
    { id: "mk005", name: "WPC围栏", cAmount: 1000, createdAt: "2026-11-28 02:00:04" },
    { id: "mk006", name: "螺纹条", cAmount: 2000, createdAt: "2026-11-28 02:00:05" },
    { id: "mk007", name: "_default", cAmount: 600, cIsDefault: true, createdAt: "2026-11-28 02:00:06" },
    { id: "mk008", name: "缺金额", createdAt: "2026-11-28 02:00:07" },
    // 送仓 / 海运口径：送仓没给匹配维度（按默认的客户类型），海运显式给了「船司」
    { id: "mk009", name: "同行", cFeeType: "送仓", cAmount: 200, createdAt: "2026-11-28 02:00:08" },
    { id: "mk010", name: "万海", cFeeType: "海运", cMatchBy: "船司", cAmount: 150, createdAt: "2026-11-28 02:00:09" }
  ]
  // 故意没有 CScriptTemplate：验证「对方没有这个实体」时导入不报错、只记 missing
};

/** 丁总 DeepSeek 助手 rules.json 里的 clearance_markup_by_product（录屏 10:55 画面） */
export const DING_RULES_JSON = {
  clearance_markup_by_product: {
    汽车轮毂: 2000,
    气垫床: 1000,
    童车: 1000,
    地板: 1000,
    WPC围栏: 1000,
    螺纹条: 2000,
    _default: 600
  }
};

export interface FixtureCall {
  url: string;
  headers: Record<string, string>;
}

/** 按 EspoCRM 的分页语义（maxSize / offset）回放夹具；记录每次请求便于断言 */
export function createEspoFixtureFetch(apiKey: string, data: Record<string, EspoRecord[]> = ESPO_FIXTURE) {
  const calls: FixtureCall[] = [];
  const fetcher: EspoFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const parsed = new URL(url);
    const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    if (init.headers["X-Api-Key"] !== apiKey) return respond(401, { message: "Unauthorized" });
    const matched = /^\/api\/v1\/([A-Za-z0-9_]+)$/u.exec(parsed.pathname);
    if (!matched) return respond(404, {});
    const list = data[matched[1]];
    if (!list) return respond(404, {});
    const maxSize = Number(parsed.searchParams.get("maxSize") || 20);
    const offset = Number(parsed.searchParams.get("offset") || 0);
    return respond(200, { total: list.length, list: list.slice(offset, offset + maxSize) });
  };
  return { fetcher, calls };
}
