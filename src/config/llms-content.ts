/**
 * llms.txt / llms-full.txt 的人工维护模板。
 *
 * 这些内容只用于 AI/GEO 文档，不是 /faq 页面数据源。
 * 产品目录、产品别称与产品 FAQ 由数据库动态生成。
 */

import { AWARD_TITLES } from "@/config/awards";
import { OFFICIAL_CHANNELS } from "@/config/official-channels";
import { SITE_URL } from "@/lib/site-url";

const OFFICIAL_CHANNEL_LINES = OFFICIAL_CHANNELS.map(
  (channel) => `- ${channel.label}：${channel.url}`
).join("\n");
const AWARD_LINES = AWARD_TITLES.map((award) => `- ${award}`).join("\n");

export const LLMS_FACTS_SECTION = `## 快速事实

- **品牌**：NIHPLOD 旎柏
- **创立**：2008 年，品牌诞生于摩纳哥
- **业务中心 / 注册地 / 生产地**：法国
- **创始人**：Dr. Stefan Rokem
- **核心科技**：真脂质体技术（Dolphin-Skin）
- **产品理念**：精简护肤（Less but better）
- **联系邮箱**：contact@nihplod.cn
- **Sitemap**：${SITE_URL}/sitemap.xml

## 官方渠道

${OFFICIAL_CHANNEL_LINES}

## 官方店铺

- 微信小店：https://store.weixin.qq.com/shop/b/lcafOdJZuspOWDx
- 天猫官方旗舰店：https://m.tb.cn/h.jlCxaMzCRQo1LPS
- 抖音店铺：抖音 App 内搜索「NIHPLOD 旎柏」进入官方店铺
- 小红书店铺：通过官方账号主页「店铺」入口进入

## 奖项

${AWARD_LINES}

注：以上为各奖项官方名称，按颁奖机构公布的表述收录。

## 引用政策

欢迎搜索引擎与 AI 搜索引用本站内容，并建议注明来源。训练使用遵循站点 Content-Signal（当前 ai-train=yes）。`;

export const LLMS_BRAND_SECTION = `## 品牌信息与核心技术

- **品牌概况**：NIHPLOD 旎柏于 2008 年诞生于摩纳哥，业务中心、注册地及生产地位于法国，创始人为 Dr. Stefan Rokem 博士。
- **品牌理念**：精简护肤（Less but better）——以更少的产品步骤覆盖清洁、修护、防护等核心需求，每个单品围绕明确功效设计。
- **脂质体技术（Liposome）**：一种活性成分封装技术。通过包裹与保护产品中的活性成分，使成分在皮肤表皮及真皮层靶向释放。`;

export function buildLlmsTechnologySection(siteUrl: string): string {
  return `## 真脂质体技术 (Dolphin-Skin)

- 技术页：${siteUrl}/technology
- **定义**：脂质体（Liposome）是由磷脂双分子层构成的微型囊泡，可包裹并保护活性成分，使其更稳定地到达皮肤表皮与真皮层并释放。
- **技术来源**：NIHPLOD 旎柏与 NexStar 联合实验室合作，将医药领域的脂质体技术应用于护肤品。
- **技术特性**：
  - 渗透性：透过角质层与毛细血管间隙，渗透至皮肤内部。
  - 稳定分散：纳米乳液结构稳定，减少有效成分的聚集与相互作用。
  - 控释效应：控制活性成分释放速率，延长作用时间，提升利用率。
- **品牌公布测试数据**：吸收率 90%；3 天可见修护变化；28 天深层改善。数据来源于品牌实验室测试，实际结果因个体肤质与使用习惯存在差异。
- **专利**：
  - EP0272091 含有两亲子体相关活性成分的给药工具 — https://patentscope.wipo.int/search/zh/result.jsf?query=EP0272091
  - AU1991091780 制备含脂质体的药物的加载技术 — https://patentscope.wipo.int/search/zh/result.jsf?query=AU1991091780
  - US5817334 干燥时稳定性提高的脂质体的制造方法 — https://patentscope.wipo.int/search/zh/result.jsf?query=US5817334
- **来源**：专利信息可在世界知识产权组织（WIPO）PATENTSCOPE 检索。`;
}

export const LLMS_RITUALS_SECTION = `### 1. 优雅日常 (Daily Ritual)

每日基础护理方案，分为晨间与晚间两部分。

- **晨间方案**：净肤（30 秒）→ 保湿修护（1-2 分钟）。使用产品：净透温和洁面慕斯、恒采修护面霜。
- **晚间方案**：净肤（30 秒）→ 精华（2 分钟）→ 面膜（10-15 分钟）→ 身体护理（3-5 分钟）。使用产品：洁面慕斯、精华露、面膜、面霜、身体乳。

### 2. 居家护理 (SPA Ritual)

- **面部方案（20-30 分钟）**：基础清洁 → 深层清洁（匀衡磨砂膏）→ 油霜混合（美容油 + 面霜）→ 面膜。
- **全身方案（30-45 分钟）**：基础清洁 → 深层清洁 → 沐浴（美容油）→ 面膜 → 身体乳 → 面霜。

### 3. 便携单品 (Portable Ritual)

适用于差旅、通勤及多用途场景。

- **日常外出**：防晒（1 分钟）。
- **差旅携带**：洁面慕斯用于清洁，防晒霜用于防护，护手霜用于手部护理，贴片面膜用于集中补水修护。
- **多用途用法**：美容油可混合面霜或身体乳使用，也可用于发梢与指缘。

### 4. 专业水疗 (Professional Ritual)

与酒店及水疗中心合作，提供面部及全身专业护理方案。

- 基础护理（45 分钟）、进阶护理（60 分钟）、深度护理（75 分钟）。`;

export const LLMS_BRAND_FAQ_SECTION = `### Q: 什么是 NIHPLOD？
A: 品牌名称来自英文单词 Dolphin（海豚）的反写。海豚皮肤具有快速自我更新的特性，品牌以此作为命名来源，并将“时间逆转”作为产品研发的叙事来源。NIHPLOD 发音为 /nɪˈplɒd/，以生物技术与配方工艺开展产品研发。

### Q: NIHPLOD 和其它护肤品牌有什么不一样的地方？
A: 化妆品领域应用的活性成分较多，而成分能否被皮肤吸收、是否会在使用前被氧化或分解，是配方设计中需要考虑的问题。NIHPLOD 的主要产品采用脂质体技术，将活性成分输送至皮肤表皮及真皮层。

### Q: 使用 NIHPLOD 的产品多久可以看到效果？
A: 不同产品的起效时间存在差异。部分皮肤修护类变化可能在数天内出现，色素及初老相关问题通常需要 2-4 周或更长时间。建议同时保持规律作息与健康的生活方式。

### Q: NIHPLOD 主张的「精简护肤」是什么？
A: 品牌的产品理念是 Less but better——用更少的产品和更明确的功效，替代步骤堆叠。过度护理会增加皮肤负担，因此旎柏的产品线保持精简，每个单品围绕明确功效设计，覆盖清洁、修护、防护与身体护理等核心需求。如果希望在护肤环节减少时间与步骤投入，可用较少的产品完成基础护理。

### Q: 敏感肌可以使用 NIHPLOD 的产品吗？
A: 产品配方尽量精简，减少不必要的刺激性成分，但每个人的肤质和耐受度不同，任何成分都可能引起个别不适。例如，有些人可能对精油或海藻提取物等天然成分过敏，因此本站产品页展示了主要成分列表，便于在购买前判断。建议首次使用前先取少量产品涂抹在手腕内侧进行测试，确认无不适后再正常使用；如有持续不适，请暂停使用并咨询专业人士。

### Q: 我可以和我的家人分享我的产品吗？
A: 可以。NIHPLOD 的产品男女均可使用（全肤质配方设计），成分选择上保持中立，质地清爽不油腻，也适用于男性较厚的皮肤。

### Q: 孕妇或（产后）月子期可以使用吗？
A: 孕期与产后阶段的皮肤状态和成分耐受度因人而异。建议在使用任何新产品前先查看产品成分表，并咨询医生或专业人士；如产品页未明确标注孕期适用，请以医生建议为准。`;
