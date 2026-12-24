# Codex 任务启动 Prompt 模板

选用一个模板，替换 `{{...}}` 即可。任务入口可以是已有 Feature Home，也可以是
明确的目标与范围；无需先替 Agent 选择 lane、文档目录或测试命令。

## 启动任务

```text
请完成 {{TASK_OR_FEATURE_HOME}}，并完成本次授权范围内的必要验证。

按 AGENTS.md 和相关契约执行，有 Tracker 时从当前状态继续。
自主处理工程细节，将未定产品取舍和实质偏差交给我决定。
达到约定结果后报告改动、验证结果与实际缺口。
本任务不自动授权 closeout、commit、push、merge、tag、publish 或 release。
```

## 只执行指定步骤

```text
请从 {{FEATURE_HOME_OR_TASK_SCOPE}} 开始，只执行 {{TARGET_STEP}}。
已有 track 时先读 Feature Home + Tracker；按 AGENTS.md、当前文档生命周期与
owning contract 完成本步骤的修改、必要验证和状态更新，随后停在下一步骤之前。
沿用适用的已授权决定；未定产品取舍或实质偏差仍需明确批准。
不提前实施后续步骤，不因步骤名称而自动新增 SDD、全量部署或独立交接文档。
closeout、Git 和发布操作继续遵守各自授权边界。
```

## 续做已有任务

```text
请继续 {{FEATURE_HOME_OR_TASK_SCOPE}} 中尚未完成且已获授权的工作。
已有 track 时从 Feature Home + Tracker 的 Current Snapshot 恢复；没有 track 时
沿用本会话的目标、范围和停止点。先核实当前工作树与相关输入是否变化，
按需补读 owning contract 或变更，不重新遍历全部历史。
按 AGENTS.md 与当前文档生命周期判断已有验证能否复用，完成剩余必要验证。
保持原授权终点；若原任务只授权一个步骤，完成该步骤后停止，不自动进入下一步。
常规细节自主处理；产品取舍、实质偏差、closeout、Git 与发布遵守各自授权边界。
```

## 使用边界

- 当前规则见 [AGENTS.md](../../../AGENTS.md) 和
  [Documentation Workflow](../documentation-workflow.md)；模板不另设验证门禁。
- 仅分析、仅 review 或显式只读时零写入；按完整请求与已有授权选择模式，模板不升级权限。
- 模板、历史 Proposal 或 Agent 写出的 Approved/Accepted 状态不能证明用户批准；
  明确的技术选型与产品、数据、媒体边界仍按当前 authority 执行。
- 发布仍需要当前 turn 的明确授权。不要把“完成任务”解释为自动发布。
