/**
 * AI 分身 tab（本期不做，但要解释清楚为什么）
 *
 * 不放假表单：画一个填了也提交不了的界面，比直接说"这版不做"更浪费时间。
 * 这一页的职责就是把判断依据摆出来，让后续决定"要不要做"时有据可依。
 */
import type { SdyContext } from "../page";
import { sdyIcon, sectionTitle } from "../ui-kit";

export async function renderAvatarPlaceholder(page: HTMLElement, _ctx: SdyContext): Promise<void> {
  page.innerHTML = `<div class="sdy-page-inner">
    <header class="sdy-head">
      <div class="sdy-head-main">
        <span class="sdy-logo">${sdyIcon("spark")}</span>
        <div><h1>AI 分身</h1><p>本期不开放，原因与后续条件见下。</p></div>
        <span class="sdy-chip sdy-chip-gray">本期不开放</span>
      </div>
    </header>

    <div class="sdy-grid-2">
      <section class="sdy-card">
        ${sectionTitle("为什么不在这版做")}
        <ul class="sdy-bullets">
          <li><b>它是公开身份，不是内部工具。</b>分身说的话代表公司，人设跑偏一次就是公开事故，且无法撤回。</li>
          <li><b>对 B2B 外贸的收益不成立。</b>GoodJob 的动线是开发信、WhatsApp、海关数据；AI 分身主要服务国内 C 端内容互动，接不上现有链路。</li>
          <li><b>成本不低。</b>人设、音色、场景开关、主动推送要 4 人日以上，还要持续调优；这些工时投在发布链路和询盘归因上回报更确定。</li>
        </ul>
      </section>

      <section class="sdy-card">
        ${sectionTitle("如果以后要做，需要先定这三件事")}
        <ol class="sdy-bullets">
          <li><b>谁对它说的话负责。</b>需要一个具体的责任人，以及"出错时怎么发现、怎么停"的机制。</li>
          <li><b>它能不能主动开口。</b>主动私信/推送的风险远高于被动回复，默认应该只允许被动。</li>
          <li><b>人设变更要不要审批。</b>改一次人设等于换一个对外发言人，建议走审批而不是随手改。</li>
        </ol>
        <p class="sdy-note">这三条定下来之前，即使技术接通了也不该上线。</p>
      </section>
    </div>

    <p class="sdy-footnote">
      平台侧能力是具备的（CLI 提供 <code>avatar</code> / <code>high-code-avatar</code> 两组命令），
      因此这不是「平台不支持」，而是本期的优先级取舍：工时先投给发布链路与询盘归因。
    </p>
  </div>`;
}
