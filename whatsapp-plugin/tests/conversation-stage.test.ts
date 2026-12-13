import { describe, expect, it } from "vitest";
import {
  assessHandoff,
  classifySalesStage,
  DEFAULT_AUTO_REPLY_STAGES,
  type StageSignals
} from "../src/server/services/conversation-stage";

function signals(partial: Partial<StageSignals>): StageSignals {
  return {
    hasCrmRecord: true,
    customerStage: "",
    lifecycleStatus: "",
    pipelineStage: "",
    activeDealCount: 0,
    wonDealCount: 0,
    inboundText: "",
    ...partial
  };
}

const baseOptions = {
  escalateKeywords: ["投诉", "退款", "complaint", "refund"],
  amountThreshold: 0,
  autoReplyStages: DEFAULT_AUTO_REPLY_STAGES
};

describe("classifySalesStage 阶段判断", () => {
  it("没有 CRM 档案 → 新询盘（首次接触）", () => {
    const r = classifySalesStage(signals({ hasCrmRecord: false, inboundText: "Hello, need a quote" }));
    expect(r.stage).toBe("new_inquiry");
  });

  it("CRM stage=询盘 → 新询盘", () => {
    const r = classifySalesStage(signals({ customerStage: "询盘" }));
    expect(r.stage).toBe("new_inquiry");
  });

  it("CRM stage=已联系 → 跟进中", () => {
    const r = classifySalesStage(signals({ customerStage: "已联系" }));
    expect(r.stage).toBe("contacted");
  });

  it("客户来文在议价 → 谈判（覆盖旧阶段）", () => {
    const r = classifySalesStage(signals({ customerStage: "已联系", inboundText: "Can you give me the best price? Any discount?" }));
    expect(r.stage).toBe("negotiating");
  });

  it("中文议价词也命中谈判", () => {
    const r = classifySalesStage(signals({ customerStage: "询盘", inboundText: "能不能再便宜一点，给个底价" }));
    expect(r.stage).toBe("negotiating");
  });

  it("CRM lifecycle=won → 已成交", () => {
    const r = classifySalesStage(signals({ customerStage: "成交", lifecycleStatus: "won" }));
    expect(r.stage).toBe("won");
  });

  it("有成交笔数 → 已成交", () => {
    const r = classifySalesStage(signals({ wonDealCount: 2 }));
    expect(r.stage).toBe("won");
  });

  it("CRM stage=丢单 → 丢单", () => {
    const r = classifySalesStage(signals({ customerStage: "丢单" }));
    expect(r.stage).toBe("lost");
  });

  it("有档案但阶段空 → 保守按跟进中", () => {
    const r = classifySalesStage(signals({ customerStage: "" }));
    expect(r.stage).toBe("contacted");
  });
});

describe("assessHandoff 人工接入判定", () => {
  it("新询盘 + 普通问价 → 不需要人工（可自动）", () => {
    const s = signals({ customerStage: "询盘", inboundText: "What is the MOQ for TR200H?" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, baseOptions);
    expect(r.needsHuman).toBe(false);
  });

  it("命中升级关键词投诉 → 转人工", () => {
    const s = signals({ customerStage: "询盘", inboundText: "I want to make a complaint about the delivery" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, baseOptions);
    expect(r.needsHuman).toBe(true);
    expect(r.reason).toContain("升级关键词");
  });

  it("客户要求真人 → 转人工", () => {
    const s = signals({ customerStage: "询盘", inboundText: "Please let me speak to a human" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, baseOptions);
    expect(r.needsHuman).toBe(true);
  });

  it("客户质疑是机器人 → 转人工", () => {
    const s = signals({ customerStage: "询盘", inboundText: "Are you a bot?" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, baseOptions);
    expect(r.needsHuman).toBe(true);
  });

  it("谈判阶段 → 默认转人工（不在白名单）", () => {
    const s = signals({ customerStage: "已联系", inboundText: "give me your lowest price" });
    const stage = classifySalesStage(s);
    expect(stage.stage).toBe("negotiating");
    const r = assessHandoff(s, stage, baseOptions);
    expect(r.needsHuman).toBe(true);
    expect(r.reason).toContain("谈判议价");
  });

  it("已成交客户的售后 → 默认转人工", () => {
    const s = signals({ customerStage: "成交", lifecycleStatus: "won", inboundText: "The device is broken after 2 months" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, baseOptions);
    expect(r.needsHuman).toBe(true);
  });

  it("大额金额超阈值 → 转人工", () => {
    const s = signals({ customerStage: "询盘", inboundText: "We need 200 units, total about USD 85,000" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, { ...baseOptions, amountThreshold: 50_000 });
    expect(r.needsHuman).toBe(true);
    expect(r.reason).toContain("85000");
  });

  it("阈值关闭时不因金额转人工", () => {
    const s = signals({ customerStage: "询盘", inboundText: "total about USD 85,000" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, { ...baseOptions, amountThreshold: 0 });
    expect(r.needsHuman).toBe(false);
  });

  it("把 units 数量误当金额不会发生（无币种不计）", () => {
    const s = signals({ customerStage: "询盘", inboundText: "We need 50000 units" });
    const stage = classifySalesStage(s);
    const r = assessHandoff(s, stage, { ...baseOptions, amountThreshold: 50_000 });
    expect(r.needsHuman).toBe(false);
  });
});
