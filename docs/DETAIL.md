# 咨询顾问 / Consultant

给执行任务的 agent 加一个独立顾问。它不是另一个执行者，只回答一个问题：**这个方案/产物/结论，值不值得照做或交付。**

## 能力

新增一个模型工具 `consult`，四种模式：

| 模式 | 用途 |
| --- | --- |
| `advise` | 方案还没定：要首选做法、备选方案、取舍和最可能踩的坑 |
| `review` | 方案或产物已经写出来：按严重程度列缺陷和修法 |
| `challenge` | 反方推演：假设它注定失败，找失败链条、反例和被忽略的约束 |
| `verify` | 结论核对：哪些有证据、哪些是推断、缺什么材料 |

顾问以独立模型调用运行：使用当前会话的模型路由，结果只以工具输出回到主对话，不写会话历史，不额外占用上下文。

## 使用

模型会在这些时机自动调用：不可逆或高成本操作之前、多个方案势均力敌、长交付物完成前、结论依赖未验证推断。用户也可以直接说「先用顾问审一下」。

参数：`mode`、`subject`（在决定什么）、`plan`（方案/产物原文）、`context`（约束与已知事实）、`question`（更窄的具体问题）。

返回结构化结果：`verdict`（approve / revise / reject）、`headline`、`answer`、`findings`（severity: blocker / major / minor / nit）、`blind_spots`、`next_actions`、`confidence`，另附渲染好的 `text`。

## 配置

```yaml
- id: consultant
  name: '@local/dsh-consultant'
  config:
    maxTokens: 2600        # 单次顾问回答上限
    timeoutMs: 180000      # 端到端超时
    provider: deepseek     # 可选：不填就用当前会话路由
    model: deepseek-chat   # 可选：与 provider 成对出现
```

## 限制

- 顾问只看参数里给的材料，看不到会话历史；材料不足时它会明说缺什么。
- 它给的是意见，不是裁决；与执行 agent 的判断冲突时仍由执行方用证据决定。
- 每次咨询是一次额外模型调用，按输入输出计费。
