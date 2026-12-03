# DEC-082 — PA 从历史中形成可修正的洞察

Decision ID: DEC-082
Status: Accepted
Updated: 2026-12-03
Authority: 维护者在 2026-12-02 的 PA 自进化讨论中确认下列产品选择，并要求据此设计方案。
Work item: B-199

## Context

2026-08 的讨论希望 PA 通过共同经历提供连续感。用户可以回到旧聊天，已有长期记忆也能影响回答，但前者需要记得去哪里找，后者的聊天抽取按偏好准入。维护者希望 PA 自己理解经历中的规律，允许它在有用时开口，也能在归因错误时改口。[早期情景设计](../../architecture/pa-episodic-memory-design.md) · [产品北极星](../pa-product-north-star.md) · [当前聊天抽取接线](../../../src/plugin.ts)

## Decision

1. **同一件事自然接续。** 用户无需再次讲解上一次的做法。跨到另一件事时，只有用户表达了适用的长期意图，才把旧做法当作默认。
2. **长期记忆以洞察为目标。** 维护者将“下次接着做时需要知道的事”明确修正为“更加抽象、洞察、规律性的东西”。进度和待办可以回查。PA 可以自行归纳关于事情、材料或特定协作经历的认识，保留适用条件；用户陈述和 PA 推断各自标明。一次有根据的复盘就可能值得记，频繁出现也不代表用户有长期意图。
3. **相关时可以主动提一句，用户决定是否采纳。** 一次采纳或拒绝只说明当前取舍。对归因的纠正应改变此后使用的洞察。用户明确表达的长期要求按其指明范围治理；跨任务与跨 vault 分别授权。
4. **聊天与已形成的记忆分开删除。** 无论手动删除或容量清理，已沉淀的洞察保留并可单独纠正、停用或遗忘。原对话不可访问时，如实说明依据的可用程度；摘要不能作为逐字引文。

## Options Considered

| 方向 | 取舍 |
| --- | --- |
| 只找回旧聊天或保存任务摘要 | 支持续聊，覆盖不了用户明确看重的自主归纳。保留查历史作为证据入口。 |
| 自主形成有范围、可修正的观察 | 采用。PA 可用它帮助当前判断，用户保有是否采纳、是否建立默认的决定权。 |
| 自动把成功操作变成技能或默认 | 留作另一项产品选择。一次成功、重复、点击或接受建议都不足以授予持久执行策略。[B-103](../../backlog.md) |

## Consequences

按现有 Memory 治理约束接纳低风险、来源可证、可逆的理解，并允许用户检查与纠正。来源、敏感性、用户画像、写入与外部行动沿用各自的授权。读取历史的范围、候选如何生成、存储表示和模型成本由设计论证，本决定不批准新的后台外发、跨设备同步或上线排期。[效应与风险准入](../specs/pa-memory-control-center-product-spec.md#5-effect-based-admission-and-disclosure) · [画像边界](../specs/pa-memory-type-taxonomy-product-spec.md#3-profile-boundary)

## Revisit Trigger

若正常任务中出现重复打扰、纠正后仍沿用旧归因、无关项目被套用旧方法，先按来源、语义或治理环节定位。只有现行取材不能支撑有价值的归纳时，再讨论扩大来源或引入定期后台反思。

## Traceability

[产品方案与验收](../specs/pa-agent-insight-memory-product-spec.md) · [当前架构](../../architecture/pa-agent-architecture-plan.md#conversation-history-and-insight-memory) · [B-199 验收记录](../../archive/2026/b199-agent-insight-memory-validation.md)
