# 并行编排模式（Parallel）

一个 DeepSeek Harness Agent 模式（preset）包：**先判断值不值得拆，值得才把工作交给多个子代理并行推进**；主代理只做分解、派发、审查、整合与串行段。

## 它做什么

- **判断门**：只有同时满足"≥2 个可独立交付子目标、无前后产物依赖、能真正同时推进、协调成本更低"才拆；单点改动、同文件、顺序依赖、体量过小就自己做。判断只在开工时说明一次。
- **互不影响**：写作用域不重叠，同一文件同一时刻只有一个执行者；任务描述自足（目标/边界/验收标准/禁碰范围/交付形式）；拆完发现交叉立刻收回或改串行。
- **调度护栏**：
  - 连续 8 / 16 次工具调用仍未派发时提醒一次（每轮最多 2 条），派发后只重置计数；
  - 子代理返回时提醒"先同步 todo 状态，再重扫可独立项派下一批"；
  - 任何 agent 调用 `wait_agent` 都被拒绝——需要等就结束回合，子代理完成会自动唤醒新一轮。
- **Agent Teams 默认开启**：新根会话自动带上共享任务板（`team_task_*`）与团队策略。
- **按难度选子代理模型**：`subagent` 支持在调用时指定 provider/model/reasoning_effort；派生的子代理固定使用 `standard` 预设。

## 安装

在 Plugins 页面 **Add plugin** 选择本目录，或：

```
plugin_manager install_bundle target=<本目录绝对路径>
```

安装后**重启 DSH**，新建会话时在模式菜单选择 **并行编排**。

## 配置

- 提醒阈值：`index.js` 的 `DEFAULT_THRESHOLDS`（默认 `[8, 16]`）；每满 40 次未派发再升级提醒一次（`ESCALATION_COUNT`），要求在汇报里说明不可拆的理由。
- 关闭 `wait_agent` 拒绝：把 `index.js` 中 `apply(ctx, config)` 的 `config.denyWaitAgent` 设为 `false`（需在预设插件行里传 config 或直接改默认）。
- 子代理并行容量与递归深度：设置 → 插件 → Subagent（容量默认 8，深度默认 1）。
- 不想默认开启 Agent Teams：删除 `cordis.patch.yml` 顶部的 `agent-team` 覆盖块，或在单个会话里关闭"使用智能体团队"。

## 限制

- 规则是**提示词 + 轻度护栏**，不是运行时硬约束；DSH 不提供"没派子代理就拒绝执行"的拦截。
- `wait_agent` 被禁用是刻意的：它只适合程序化等待，不适合作为主代理的调度手段。
- Agent Teams 的默认值是 `agent-team` **服务级**配置，对所有模式的新会话生效（DSH 不允许 preset 修改宿主服务配置）。
- 依赖 `standard` 预设存在（子代理默认预设），以及 Agent Teams、subagent、workflow 等基础插件（标准 profile 均自带）。
- 需要 DSH 0.2.2 系列（在 0.2.2-rc.5 上验证）。
