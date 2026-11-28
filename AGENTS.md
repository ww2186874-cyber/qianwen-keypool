# 项目工作约定

## 分工

- **子代理模型**：只允许 `qianwen` / `qwen4-max` 与 `qianwen` / `deepseek-v4.1-flash-1017`。Qwen4-Max 用于知识推理、方案分析、普通及复杂前端、首版页面、复杂交互和高风险独立评审；DeepSeek 用于机械修改、普通后端、脚本、数据处理、明确设计下的小范围前端修改，以及复杂后端、疑难调试和大型重构。DeepSeek 不默认承担视觉探索、首版复杂页面或审美评审。每次派发必须显式传 `provider` / `model` / `reasoning_effort`，不得省略或继承。
- **思考强度**：简单机械任务用 `low`，普通任务用 `high`；复杂架构、疑难调试和高风险任务使用所选模型最高档，Qwen4-Max 为 `xhigh`，DeepSeek 为 `max`。首次使用或档位不确定时先查 `list_subagent_models`；`off` 仅用于明确不需要推理的任务。
- **独立评审**：普通任务不默认评审；复杂、高风险或用户明确要求时，使用 `qianwen` / `qwen4-max` / `xhigh` 独立评审。实现与评审不共用会话，主代理只汇总结论与证据。
