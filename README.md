# dsh-consultant

给 [DeepSeek Harness](https://github.com/deepseek-ai) 加一个**独立顾问**：让另一个模型在 Agent 提交方案、长文、结论之前，先投一次**反对票**。

它不是自我反思，也不是「再问自己一遍」。它是一次独立、隔离、带角色设定的模型调用：不执行任务，不共享当前对话，只拿到你显式递过去的材料，然后必须给出**结构化裁决**——同意、要改、还是打回，附问题分级、盲区、下一步。

```
[consult · review · revise · 把握 82% · deepseek/deepseek-chat]
结论：先补回滚设计，再谈批量改写。

阻断 1 · 没有回滚脚本
  为什么：批量改写失败后无法复原
  怎么改：先做备份并演练一次回滚

次要 1 · 日志粒度太粗
  为什么：排障困难
  怎么改：按文件记录

盲区：并发写入未考虑
建议下一步：1) 补备份 2) 演练回滚
```

## 它解决什么

单模型自审有个结构性缺陷：**同一个上下文里，模型没有动机推翻自己**。你让它「审视一下刚才的方案」，它多半把方案重写得更漂亮，而不是告诉你这方案会炸。

`consult` 换掉的正是这一环：

| | 自我反思 | consult |
| --- | --- | --- |
| 上下文 | 共享，含自己刚说的话 | 隔离，只有你递的材料 |
| 角色 | 同一个助手 | 高级顾问，明确「不需要讨好提要求的人」 |
| 输出 | 自由文本，容易糊 | 强制 JSON 裁决 + 严重度分级 |
| 失败 | 顺着你说 | 允许 `reject`，并给出理由 |

上面的示例就是真实输出格式：那次探测里，顾问对一份「没有真实返回内容」的材料直接判了 `reject`，没有顺着探测者的意图附和。

## 四种模式

| mode | 用途 | 典型问法 |
| --- | --- | --- |
| `advise` | 方案还没定，要取舍建议 | 「两条路选哪条，代价分别是什么」 |
| `review` | 已有草稿/方案，要挑毛病 | 「这份报告结论和数字口径有没有问题」 |
| `challenge` | 要红队，逼它论证你会失败 | 「假设这方案注定失败，最可能死在哪」 |
| `verify` | 核对结论与证据是否对得上 | 「这个判断有哪几条是未经验证的推断」 |

## 安装

前提：DeepSeek Harness（任一含 Host 的 profile，如 desktop / web）。

**方式一 · 插件页**（推荐）
设置 → 插件 → 安装本地 bundle → 选择本仓库目录 → 启用。装完在插件列表里能看到「咨询顾问」，可随时停用。

**方式二 · 让 Agent 装**
把仓库克隆到本地，然后对 Agent 说：`用 plugin_manager 把 <本目录> 作为 bundle 安装并启用`。等价于 `install_bundle` 目标指向该目录。

**方式三 · 手动登记**
在 `~/.dsh/profiles/<profile>/package.json` 的 `bundles` 里加 `"@local/dsh-consultant": "link:<绝对路径>"`，装依赖后重启 DSH。

安装后**新开一个会话**（或在同一会话的下一轮），`consult` 就会出现在工具列表里。

## 用法

```
consult({
  mode: "challenge",
  subject: "把 sessions 表整体重写掉",
  plan: "...具体改法...",
  context: "没有备份，线上在跑"
})
```

参数：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `mode` | ✅ | `advise` / `review` / `challenge` / `verify` |
| `subject` | ✅ | 一句话说明要评审什么 |
| `plan` | | 方案、草稿、补丁、代码全文 |
| `context` | | 约束、现状、已知风险 |
| `question` | | 更窄的具体问题，覆盖 mode 默认问法 |

输入会被裁剪（`subject` 2000 / `context` 6000 / `plan` 14000 字符），超限时明确标注截断，不会悄悄丢内容。

返回：给模型看的紧凑文本 + 结构化值（`verdict`、`headline`、`findings[]`、`blind_spots[]`、`next_actions[]`、`confidence`），便于脚本或工作流按 `verdict` 分流。

## 主动调用

插件会往系统提示词注入一段常驻指引（`consultant:guidance`，order 8700），要求 Agent 在四类时机先取一次第二意见：

- 不可逆或高成本操作**执行之前**（删除、发布、覆盖、批量改写、对外发送）
- 两个以上方案都说得通、取舍基本靠猜
- 方案/代码/报告这类长交付物**完成前**自审
- 结论里存在未验证的推断，或用户明确要求「审一下 / 挑毛病 / 换个角度看」

它的输出是**输入而不是命令**：与主模型判断冲突时，用证据裁决，并把关键分歧告诉用户。

## 配置

最常用的三项就在输入框的模型菜单里：点模型按钮，菜单底部有「咨询顾问」一行 —— 左边是顾问使用的模型，右边是开关。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 模型菜单里的开关。关掉后 `consult` 直接返回「已关闭」，不发模型请求 |
| `provider` / `model` | `''` | 顾问自己的模型。留空 = 跟随会话模型 |
| `maxTokens` | `2600` | 顾问单次输出上限 |
| `timeoutMs` | `180000` | 单次调用超时（独立 abort） |

`enabled`、`provider`、`model` 是 volatile 字段：在菜单里改完立刻生效，不重启插件。`maxTokens`、`timeoutMs` 属于普通字段，写在 profile 的 `cordis.patch.yml` 里：

```yaml
- insert:
    - id: consultant
      name: '@local/dsh-consultant'
      config:
        maxTokens: 2600
        timeoutMs: 180000
```

路由优先级：模型菜单里选的 `provider`/`model` → 当前会话模型（`session.requestHeader().config`）→ profile 的 `agent-default-model`。都拿不到时工具直接报 `consult: no model route available ...`，不会静默返回空结论。

## 与 dsh-experimental-auto-review 的区别

两个都能叫「审核」，管的不是一层：

- `dsh-experimental-auto-review`：工具**调用前**的**权限**审核，决定「这条命令要不要批准」。安全闸。
- `dsh-consultant`：**内容与方案**的**质量**审核，决定「这个方案该不该这么干」。第二意见。

可以同时装，互不干扰。

## 实现要点

- 零运行时依赖的纯 ESM Host 插件（`index.js` 单文件），不需要构建，也不需要 `@deepseek-ai/*` 依赖——`link:` 安装时目标路径解析不到 profile 的依赖树，这是刻意为之。
- 走 `ctx.llm.prepareCall(...)` → `call.stream(...)`，先做能力校验再流式消费 `text-delta`，遇到 `finish` 为 `error`/`aborted` 抛带原因的异常。
- 输出解析容错：去 ``` 围栏、取首尾大括号 `JSON.parse`；实在不是 JSON 就保留原文并以 `verdict: unknown` 返回，绝不假装成功。
- 独立 `AbortController` 中继 + 计时 abort（`CONSULT_TIMEOUT`），父调用取消会立刻传导。

## 已知限制

- 顾问只看你递过去的材料；**没递的东西它不知道**。评审质量的上限由 `plan` / `context` 决定。
- 结构化的 `verdict` 是模型自评，不是形式化证明；`confidence` 同理，别当概率用。
- 单次调用，无工具、无检索、无多轮追问。需要深挖就再调一次，把上一轮结论塞进 `context`。
- 触发依赖模型自觉（提示词指引）；要确定执行就显式调用，或在工作流里按阶段强制插入。

## 开发

```bash
node --check index.js
node test/smoke.mjs      # 离线 smoke：注册、路由、解析、渲染、无路由报错
```

`test/smoke.mjs` 用桩上下文和固定流验证四条路径，不联网、不耗 token。

## License

MIT
