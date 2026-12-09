# @yangyiqun747/dsh-plugin-playbook

DeepSeek Harness 的**经验复用 + 交付闸门**插件：一次任务成功跑完后，把「可复用的 SOP + 踩过的坑」沉淀成一条
playbook；下次遇到同质任务时，它作为**原生 Skill** 出现在技能目录里，模型按需加载并照着做。
同一个任务族累计到足够样本后，SOP 可以升级成**交付闸门**：执行前必须让用户 review，
交付前必须逐项拿到客观证据，否则写文件的动作会被硬拦截。

一句话：**成功经验 → 结构化 playbook → 同质任务自动召回 → 用户确认成闸门 → 交付前强制达标**。

## 它做了什么

| 贡献 | 说明 |
| --- | --- |
| 9 个经验工具 | `playbook_save` / `playbook_search` / `playbook_get` / `playbook_promote` / `playbook_feedback` / `playbook_sessions` / `playbook_export` / `playbook_import` / `playbook_verify` |
| 6 个闸门工具 | `gate_status` / `gate_propose` / `gate_confirm` / `gate_start` / `gate_check` / `gate_finish` |
| 1 个硬拦截守卫 | `tools/pre-execute` 上拦住 `write` / `edit` / `present`，直到已确认的 L2+ 闸门逐项通过 |
| 1 个 Skill Provider | `active` 状态的每条 playbook 都以 `playbook-<id>` 出现在技能目录，用内置 `skill` 工具加载 |
| 1 个斜杠命令 | `/playbook list \| show <id> \| promote <id> \| deprecate <id> \| draft <id> \| stats \| gates [id]` |
| 2 段系统提示 | 经验库用法（`playbook:usage`）+ 当前闸门状态播报（`playbook:gates`） |

## 存储

工作区内的纯 Markdown，可 git、可手改、可分享：

```
<workspace>/.dsh/playbooks/<id>.md     # 经验
<workspace>/.dsh/gates/<id>.md         # 闸门
```

```markdown
---
id: "windows-sandbox-build"
title: "Windows 沙箱里跑构建"
status: "active"          # draft | active | deprecated
scope: "project"
tags: ["windows", "sandbox", "build"]
whenToUse: "需要在沙箱内执行 pnpm/node 构建时"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-02T00:00:00.000Z"
sourceSession: "abc123"
stats:
  uses: 3
  ok: 2
  fail: 1
  lastUsed: "2026-01-02T00:00:00.000Z"
  lastOutcome: "ok"
---

# Windows 沙箱里跑构建

## 何时使用
...
## 前置条件
## SOP
## 坑
## 验证
## 证据
```

文件名 `<id>` 会被规整成 **ASCII kebab-case**：因为 `active` 条目要变成原生 Skill，
而 skill 名（`playbook-<id>`）必须是 ASCII。规则是抽掉标题里的 ASCII 字母数字拼成 kebab
（「为 DSH 开发…Host 插件」→ `dsh-host`）；标题里完全没有 ASCII 时退回 `pb-<8位内容哈希>`。
中文标题本身不受影响，完整保留在 frontmatter 的 `title` 字段里，检索和展示都用它。

## 生命周期

```
playbook_save  →  draft        只有你（用户）确认后才转正
playbook_promote → active      active 才会作为 Skill 暴露、才会被召回
             ↓ 复用
playbook_feedback(ok|fail)     写回 stats
             ↓ 连续失败
        自动降级 → draft / deprecated
             ↓ 项目结束 / 用户说「用不到了」
        归档 archived         文件保留、检索默认跳过、随时 restore 回 draft
```

自动降级规则（只在 `active` 上触发）：

- `fail >= 2` 且 `ok === 0` → `deprecated`（从来没成功过，直接淘汰）
- `fail >= 3` 且 `fail > ok * 2` → `deprecated`（成功过但基本不灵）
- `fail >= 2` 且 `fail > ok` → 退回 `draft`（需要修订）

顺序不能反：`draft` 分支必须排在最后，否则条目在第 2 次失败时就离开 `active`，
后面那些 `active` 专属的 `deprecated` 判断会变成永远够不到的死代码。

写入与转正提示（0.8.0）：

- **同名不建副本**：`playbook_save` 遇到库里已有同名标题（忽略大小写与首尾空格）时不再新建 `-2` 副本，
  而是返回既有条目的 id 并标 `duplicate: true`，提示带 `overwrite: true` 更新。此前 13 次保存只进库 10 条，
  差的正是这类重复标题。
- **该转正时会喊**：草稿被复用成功 2 次后，`playbook_feedback` 返回 `suggest_promote: true` 和一句提示，
  面板里同一行的状态后面出现「建议转正」。实测 0 次用户主动转正、9/10 条停在草稿，
  所以把「该转正了」的时机交给数据来说。

归档与恢复（0.9.0）：

- **`archived` 是退役状态，不是删除**：`playbook_promote({ status: 'archived' })`、`/playbook archive <id>`
  或面板上的「归档」按钮都会把条目改成 `archived`。文件留在 `.dsh/playbooks/` 里，只是
  `playbook_search` 的候选集不再包含它（显式 `status: 'archived'` 仍可查），Skill 目录也不再暴露。
- **为什么要有这个状态**：实测库里 10 条有 9 条是两个月前的旧项目（jetson / node-red），用户看面板时
  被旧条目淹没；而原来的「删除」是硬删（`unlink`），删掉就找不回来。
- **恢复**：`/playbook restore <id>`、`playbook_promote({ status: 'draft' })` 或面板「恢复」按钮，
  回到 `draft` 重新确认，不会直接变成 `active`。
- **`/playbook list` 默认 `visible`**（不含归档），`list all` 才列出全部；面板默认视图同样隐藏归档，
  顶部多一个「archived」筛选。

## 批量沉淀（0.10.0）

捕获一直有个硬伤：全靠模型在收尾时「想起来」调 `playbook_save`。实测 77 个会话只沉淀了 13 次，
大部分经验随上下文压缩一起消失了。`0.10.0` 补上从**会话转录**批量提炼的入口：

- **`playbook_sessions`（工具）/ `/playbook capture`（命令）**：直接读
  `~/.dsh/sessions/--<编码工作区>--/<session>/session.v4.jsonl.zstd`，列出**还没沉淀过**的会话，
  每个会话给一行「id · 日期 · 轮数 · 标题」和第一条真实诉求。
- **`/playbook capture <session-id>`**：渲染单个会话的摘要——用户诉求（截断）、用过的工具及次数、
  收尾时的那段回复——够模型判断「这个会话值不值得沉淀」，再调 `playbook_save` 落成草稿。
- **已沉淀判定**：`playbook_save` 会把当前会话 id 写进 frontmatter 的 `sourceSession`，
  capture 用它把「已沉淀 / 待沉淀」分开，不会重复推荐同一个会话。
- **转录处理细节**：文件是多帧 zstd（每次追加一帧），按魔数 `28 B5 2F FD` 切帧逐帧解压；
  `user/message` 里混着运行时注入（审批模式变更、时间采样、插件上下文、压缩摘要），
  按 `source.kind` 与固定前缀过滤，只留真人说的话；没有真实诉求的会话（fork/中止）直接跳过。
- 实测（本工作区）：76 个会话 · 已沉淀 5 · 待沉淀 71，输出示例：

  ```
  共 76 个会话 · 已沉淀 5 · 待沉淀 71

  - session-2163b88f-eb30-4b26-b933-5feed0d25fbc · 2026-12-06 · 20 轮 · 通信原理复习资料网页化
    @C:\Users\杨艺群\Desktop\通信原理习题\第3章习题.docx …
  ```

自动触发只做了「提示级」：系统提示里写明会话收尾时可以看 `playbook_sessions`，不额外挂钩子，
避免每回合都多烧 token；批量自动提炼（会话归档时跑一遍）留给 `0.12`。

## 交接与接续检测（0.11.0）

经验库只在「同一个人、同一台机器」里有用是不够的。员工离职、换机器、交给新同事时，
对方需要的是**提炼过的结论**，不是一段聊天记录。0.11.0 补上可移植交接：

- **`playbook_export`（工具）/ `/playbook export [file]`（命令）**：把工作区里**全部** playbook
  （含 archived，历史不丢）和交付闸门打成一个自包含 JSON：
  `kind/schemaVersion/exportedAt` + `source{workspace,host,user}` + `requires{dshVersion,node}`
  + `counts` + 每条 playbook 的 frontmatter 与正文 + 每个闸门的检查项 + **`checksum`**。
  默认写到 `<工作区>/.dsh/handover-<日期>.json`，可以直接进 git、发给别人，或拖进任意一台机器。
- **`playbook_import`（工具）/ `/playbook import <file> [keep|take|rename]`（命令）**：
  先校验 `kind`/`schemaVersion`/`checksum`，**整包拒绝**而不是导入一半；通过后：
  - 一律落 `draft`（**active 是本机、本人的决定**，别人的确认不能继承）；
  - 闸门一律 `confirmed_by_user: false`（未确认的闸门永远不会拦截工具调用）；
  - `uses/ok/fail` 使用记录保留（历史跟着知识走），`verifiedAt/verifiedBy` 丢弃（换机器就是换环境）；
  - id 冲突策略：`keep` 保留本地跳过、`take` 用导入的覆盖、`rename` 导入的自动改名（默认 keep）。
- **`playbook_verify`（工具）/ `/playbook verify [id]`（命令）**：接续检测。把条目里**写死的环境假设**
  在本机实测一遍，每条给出 `verified` / `needs-review` / `broken`：
  - 只认反引号里的内容：绝对路径（`C:\…`、`/home/…`、`~/…`）和命令名（`node`、`pnpm`、`ssh`…）；
  - URL/`/api/…`、斜杠命令、带占位段的路径（`/tmp/xxx/`、`<profile>`）一律跳过，不制造误报；
  - 路径不存在 → `broken`；**命令**不存在 → `needs-review`（工具可以装，也可能属于目标机器）；
  - 条目里没写可检测的假设 → `needs-review`（诚实地说「没法自动判断」）；
  - 只有 `verified` 会写回 `verifiedAt/verifiedBy`，失败不会盖上「已验证」的章。

实测（0.11.0，本工作区 10 条 playbook + 1 个闸门）：导出 99,242 字节、校验和一致；手改一个字后
导入被「校验和不匹配」整包拒绝；导入侧 10 条全部 `draft`、0 条携带 `verifiedAt`；
逐条接续检测 → `dsh-host` **verified**（本机有 `node`）、两条 jetson 条目 **broken**（板上路径本机不存在，
如实报出来）、其余 6 条 **needs-review**（条目里没写可检查的假设）。

## 召回方式

1. **Skill 目录**：`active` 条目以 `playbook-<id>` 出现，`description` 用 `whenToUse`，模型自己判断相关性后加载。
2. **主动检索**：`playbook_search` 按 tags（权重 6/4）+ 关键词（标题 5、标签 4、何时使用 3、正文 1）打分，
   并按 `stats.ok/fail` 微调——已验证有效的排在前面。两条规则由实测数据定死：
   - **默认 `status: 'any'`**：`draft` 也参与检索。`active` 只决定「是否作为 Skill 暴露」，
     不决定「经验是否值得读」。此前默认只查 `active`，实测 10 条库里 9 条是草稿，10 次真实检索里 8 次
     返回的是不相关条目。
   - **相关度下限 2 分**：只看 tags/标题/`whenToUse`/正文的文本相关度（`relevanceScore`），
     不含战绩加成。单个正文子串命中只有 1 分，会被当作噪声略去，不再出现「0 分也叫命中」。
     不给关键词、也不给 tags 时是浏览模式：按更新时间列最近的条目，不设下限。
3. **全文**：`playbook_get`。读全文就是一次真实复用，会写 `uses += 1` 与 `lastUsed`
   （`updated` 不动，浏览顺序仍是发布顺序）；写盘失败只记日志，不影响正文返回。

## 交付闸门

经验库解决「怎么做」，闸门解决「做完敢不敢交」。闸门的定义**只能由用户确认**，插件只能提议。

### 闸门等级与风险分

风险分把一个任务族量化成 `R`，再由 `R` 决定门有多硬：

```
D = clamp01( mean(改动面, 链路长度, 认知密度) × (有客观验证手段 ? 0.7 : 1) + (不可逆 ? 0.3 : 0) )
P = runs === 0 ? 0.5 : passed / (runs + reworks × 2)
R = 0.5 × D + 0.5 × (1 − P)
```

| `R` | 等级 | 行为 |
| --- | --- | --- |
| < 0.25 | `L0` | 不设闸门 |
| 0.25 – 0.5 | `L1` | 逐条自检并列证据（软提醒，不拦截） |
| 0.5 – 0.75 | `L2` | 客观验证，`write`/`edit`/`present` 被硬拦截 |
| ≥ 0.75 | `L3` | 同 `L2`，另外要求独立验证者：至少一个必过项必须由**别的 agent** 自己调 `gate_check` 记录 |

`P` 里用户返工（`reworks`）的权重是普通成功/失败的 2 倍——**用户被迫纠正的代价比一次失败更大**。

### 流程

```
1. gate_status            看本会话与工作区里有哪些闸门、历史通过率
2. gate_propose           提议一条闸门（写入时为「未确认」，不拦截任何动作）
3. gate_confirm           通过原生提问通道直接问用户；用户同意后才落库
4. gate_start             先通过原生提问通道把本次方案交给用户 review；
                          用户点「开始执行」后才启用闸门（顺带尽力切进原生 plan mode）
5. gate_check ×N          每项记录客观证据（命令 + 退出码 + 输出摘要）
6. gate_finish(pass)      全部必过项就绪 → 放行交付，写回统计
                          （L3 时另外要求第 5 步里至少一项由别的 agent 记录）
```

不想经过模型时用斜杠命令直接看：`/playbook gates` 列出工作区里的闸门（等级、是否已被用户确认、
通过率、按当前数据建议的等级），`/playbook gates <id>` 看单个闸门的检查项与历史。

### 闸门状态按工作区存放，不按 agent

`gate_start` 把会话建在**工作区的闸门目录**上，所以同一个工作区里的所有 agent 共用一条闸门：

- 用原生 `subagent` 派出去的子 agent 落地在同一个会话，它自己调 `gate_check` 记的证据会被标记
  `verifier: <子 agent id>`，并计入 `independent`；
- 子 agent 的 `write`/`edit`/`present` 一样会被硬拦截；
- `gate_finish` 只有**开启闸门的那个 agent**能调，子 agent 会被告知改用 `gate_check`。

这是 L3「独立验证者」的实现方式——**不是**让模型声明「我找了人复核」，而是让另一个 agent 自己
调用工具、由宿主填上它的身份。模型无法伪造。

### 四条不变量

1. **不许自证放行**：`gate_confirm`（确认闸门定义）和 `gate_start`（执行前 review 方案）都用
   `ctx.userQuestions.ask` 直接问用户，答案由人在界面上给出，模型说了不算；模型只能在原生通道
   不可用时用 `user_confirmed` 兜底，且兜底这件事会记进 `history` / 工具输出（`confirmed_via` /
   `reviewed_via`）。
2. **L2 以上必须有客观证据**：`gate_check` 要求命令 + 退出码 + 输出摘要，自评不算证据；
   `L3` 还要求至少一条证据的记录人不是开启闸门的那个 agent。
3. **闸门定义只能由用户确认后变更**：`gate_propose` 写出的永远是 `confirmed_by_user: false`；
   连等级被改动都要重新确认。
4. **必须有熔断与逃生舱**：同一个闸门连拦 2 次（`MAX_BOUNCES`）后自动打开熔断、放行并把判断权交回用户；
   用户说「这次不用闸门」时用 `gate_finish(exempt)` 出闸，豁免**不计入**统计。

### 失败时的行为（降级保护）

守卫自己出错时**绝不会静默放行**：它会把错误写进闸门状态段落、警告用户，然后按「未通过但放行 + 警告」处理。

### 与已有机制的关系

- **不造轮子**：执行前 review 用原生 `ctx.userQuestions.ask`（与内置 `ask_user_question` 同一条
  通道）；动作级阻断用原生 `tools/pre-execute`（纯数据通道）；闸门状态播报用原生
  `ctx.systemPrompt.section`。插件**不 import 任何 `@deepseek-ai/*`**。
- **plan mode 只是尽力而为**：首次真实运行里 `ctx.get('planMode')` 在插件上下文返回空
  （详见下面「实测记录」），所以 `gate_start` 不再依赖它——用户 review 走的是提问通道，
  plan mode 能拿到就顺带切、拿不到就把原因写进 `plan_mode` 字段。
- **不叠门禁**：任务已经跑在 AgentTeams 团队里时，用它的 requirements/review verdict，
  闸门只负责把 verdict 回写成 `gate_check` 的证据。
- **信号共用**：`playbook_feedback` 的 ok/fail 同时是闸门升降级的输入。

## 配置

插件导出了 `Config`（`lib/config.js`，schemastery），所以它的配置页在「设置 → 插件」里能直接改，
保存时 DSH 会把表单值写回 `cordis.patch.yml` 的 `config`。字段与默认值：

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `dir` | string | `.dsh/playbooks` | 经验库目录，相对当前工作区 |
| `gateDir` | string | `.dsh/gates` | 闸门库目录，相对当前工作区 |
| `promptSectionOrder` | natural | `140` | 「经验库（Playbook）」提示段落的排序 |
| `slashCommand` | boolean | `true` | 是否注册 `/playbook` 斜杠命令 |

同一份值也可以手写进 `cordis.patch.yml`：

```yaml
- insert:
    - id: playbook
      name: '@yangyiqun747/dsh-plugin-playbook'
      config:
        dir: .dsh/playbooks
        gateDir: .dsh/gates
        promptSectionOrder: 140
        slashCommand: true
```

> 缺字段一律回落到上表默认值；填了非默认值时，配置页表单会把它标成「已修改」。

### 闸门通过时，草稿自己长出来（0.13.0）

`gate_finish(pass)` 是整次任务里唯一「证据已经以机器可校验的形式存在」的时刻：检查项、每项的命令和退出码、以及历史上被打回的原因，全都齐了。所以这时插件会顺手起草一条 playbook（**不需要模型参与**）：

- id 固定为 `gate-<闸门 id>`，标题是「<闸门标题> 的交付流程」，状态一律 `draft`；
- SOP 段落 = 闸门检查项逐条 + 当时真正跑过的命令与退出码；
- 「坑」段落 = 闸门历史里被打回的那几次（没有失败记录就不写）；
- 已经转正（`active`）且**与闸门同名**的条目、同 id 条目、或者 tags 里带着这个闸门 id 的手写条目，**不会被覆盖或重复创建**，`gate_finish` 的结果行会说明是新建、刷新还是保留。（同名规则是 0.13.1 补的：`dsh-host` 闸门对应的手工条目 id 正好也叫 `dsh-host`，0.13.0 会为它再起一条 `gate-dsh-host`。）

起草只是把机械可推的部分放到你面前；真正值得复用的「为什么这么做、哪里出乎意料」还得有人补。补完在面板点「转正」。

## 面板（设置 → 经验库）

### 不用记命令：工作区那一行三个按钮（0.12.0）

面板上每个工作区的表头右侧有一组按钮，动作都落在**这个工作区**上，不需要在会话里敲命令：

| 按钮 | 等价命令 | 做了什么 |
| --- | --- | --- |
| **导出交接包** | `/playbook export` | 把所有 playbook（含 archived）和闸门写成一个 `.dsh/handover-<日期>.json`，结果行显示路径、大小、条数 |
| **导入交接包** | `/playbook import <file>` | 弹文件选择框，读完直接在浏览器里 POST 给 Host；旁边的下拉是冲突策略（保留本地 / 覆盖本地 / 改名并存），导完自动刷新列表 |
| **接续检测** | `/playbook verify` | 逐条在本机实测写死的路径和命令，行内出现三色徽章：本机成立 / 待复核 / 本机不成立，悬停看每一项检查 |

检测通过的条目，状态列后面会多一个绿色的「✓ 本机已验证」（悬停显示时间与机器）；这个标记只由 `playbook_verify` 写，导入不会带过去。

表头的「已验证 N」是个开关：点一下只看本机验证过的条目，再点一下取消。条目在验证之后又被改过时会多一个黄色「⚠ 待复查」——说明当时的结论已经不是最新内容，建议重跑一次检测。

子命令还接受中文别名：`/playbook 导出`、`/playbook 导入`、`/playbook 检测`、`/playbook 沉淀`、`/playbook 列表`。

### 重启之后面板不该是空的（0.13.2）

工作区列表是进程内状态，只由 `session/created` 和工具调用登记。刚重启 DSH、还没跑过任何 playbook 工具时，
面板以前会退回到 Host 进程自己的 cwd，渲染出一张「0 条」的假工作区。0.13.2 起：

- 同时监听 `agent/created`（`source: 'resume'` 也会触发），重启后打开会话就能重新登记工作区；
- 没有已知工作区时不再拿 `process.cwd()` 兜底，面板显示「还没有记录到工作区…」而不是一张空表。

> 这一条改的是 `lib/index.js` 的监听器，仍需重启 DSH 生效；`client.js` 的文案刷新页面即可。


0.6.1 起插件带一个自己的设置页，注册在 `settings.section`（`id: playbook`，`order: 30`）
并用同 id 的 `settings.section.icon` 贡献左侧导航图标 —— 换成独立设置页而不是塞进
`settings.plugins.tab`，是因为后者渲染在「设置 → 内置插件」那一节里，跟侧栏的「插件」页不是一回事。

页面内容：搜索框（标题 / id / 标签）、状态筛选（全部 / active / draft / deprecated 带计数）、
每个工作区一张表（标题、id、状态、相对时间、使用计数、操作），点一行展开 Markdown 正文，
草稿与已废弃行可「转正」或「删除」（都是两步确认），下方是同一工作区的交付闸门表
（等级、建议等级、是否用户确认、跑数、通过率）。

面板要读工作区，而 Client 读不到，所以 Host 侧开了五条路由（`lib/api.js`）：

| 路由 | 方法 | 返回 |
| --- | --- | --- |
| `/playbook/api/workspaces` | GET | 这次会话导航过的工作区 + 插件版本 |
| `/playbook/api/summary?cwd=` | GET | 该工作区的条目与闸门摘要（省略 `cwd` 时取已知工作区） |
| `/playbook/api/playbook?cwd=&id=` | GET | 单条条目（含 Markdown 正文与文件路径） |
| `/playbook/api/promote` | POST | 把草稿转正，等价于 `playbook_promote` |
| `/playbook/api/delete` | POST | 删掉一条草稿/已废弃条目；`active` 回 409（先降级再删） |

所有响应 `cache-control: no-store`；方法不对回 405 并带 `allow`；除转正与删除外全部只读，
两个写操作都只在状态真的变化时才落盘。`id` 只接受 `[A-Za-z0-9][A-Za-z0-9._-]*`，
`..` 与路径分隔符一律拒绝，删不掉不存在的文件时回 404 而不是报错。没有 `webServer` 服务的
无头 profile 不会注册这些路由，工具/斜杠命令/技能照常可用。

> Client 侧改 `client.js` 只需刷新页面（`dsh.client.platform: web` 会重新加载）；
> 改 `lib/*.js` 仍需重启 DSH 重新 `import`。

## 展示元数据（插件面板里长什么样）

面板和设置页**不激活插件**就要显示它的标题、描述、图标和详情页，所以这些必须作为包资源导出（0.5.0 起已补齐）：

| 资源 | 作用 |
| --- | --- |
| `locale/en.json` / `locale/zh.json` | `meta.title`、`meta.description`、`meta.detail`（中文指向 `docs/DETAIL.zh.md`，英文指向 `docs/DETAIL.md`） |
| `icon.svg` | 36×36 图标，纯 path、无 `<text>`/`<style>`/`<image>`/动画 |
| `docs/DETAIL*.md` | 详情页正文：**只允许一行图片**，即 `![alt](preview.svg)` |
| `docs/preview.svg` | 功能图，640×300 viewBox，无文字（中英文共用一张） |

`package.json` 里对应的 `exports` 是 `"./locale/*.json"` 与 `"./icon"`，`files` 里要包含
`locale/*.json`、`docs`、`icon.svg`。少一个字段不会让插件挂掉，但面板会退回显示包名、
或者把安装信息显示成一段 spec 字符串。

> 本地目录安装（`add <路径>`）会把依赖记成 `link:<绝对路径>`，面板据此显示「本地开发」；
> `dsh plugin` 重复安装同一个包只会回 `already-installed`，要刷新内容得 `remove` 之后再 `add`。

## 安装

要求：DSH `>=0.2.0-rc.2`（清单里的 `engines.dsh`），Node `>=22`。

```bash
# 本地目录——开发时用这个：依赖记成 link，改 client.js 刷新页面即生效
dsh plugin --profile desktop add <本目录的绝对路径>

# 从 git 装
dsh plugin --profile desktop add github:yangyiqun747/dsh-plugin-playbook

# 从 npm 装（发布名 `@yangyiqun747/dsh-plugin-playbook`）
dsh plugin --profile desktop add @yangyiqun747/dsh-plugin-playbook@0.14.1
```

装完重启 DSH。`client.js` 的改动刷新页面即可；`lib/*.js` 必须重启才会重新 import。

卸载：`dsh plugin --profile desktop remove @yangyiqun747/dsh-plugin-playbook`。

> 依赖 `@deepseek-ai/schemastery`（`^3.19.0`）是真实 dependency，安装时随包一起装，
> 不需要宿主预先提供。

> **profile 被 pnpm 卡住时**：如果 `install_bundle` 报的错跟本插件无关（例如
> `ENOENT ... dsh-plugin-whale-maid-1.0.0.tgz`），那是 profile 的 `pnpm-lock.yaml` 里
> 某条 `file:` 依赖指向了已删除的本地压缩包——pnpm 每次 install 都会去读它。
> 修法：在对应源目录执行 `pnpm pack --pack-destination <lockfile 期望的目录>`，
> 再用 SHA512 重算并更新 lockfile 里该条目的 `integrity`。

## 测试

```bash
npm test
# 等价于 node --test "tests/*.test.mjs"
```

注意别写成 `node --test tests/`，Node 会把它当模块路径而报 `MODULE_NOT_FOUND`。

## 闸门层的实测记录

以下都是**真实宿主里的运行结果**，不是设计推测：

| 机制 | 实测结论 | 证据 |
| --- | --- | --- |
| `tools/pre-execute` 硬拦截 | ✅ 生效 | 闸门激活时 `write` 被拒，错误原文含 `交付闸门「…」(dsh-host, L2) 尚未通过，已拦截 \`write\`。缺证据：syntax, unit, no-native-import, module-import, activation, restart`；探针文件未被创建 |
| `ctx.userQuestions.ask` 确认闸门 | ✅ 生效 | `gate_confirm` 返回 `已确认为 L2（确认来源：user-question）`，用户在界面上点的按钮被真实记账 |
| `gate_status` / `gate_propose` / `gate_check` / `gate_finish` | ✅ 生效 | 完整跑通 propose → confirm → start → check×7 → finish(fail) |
| `ctx.get('planMode')` | ❌ 插件上下文取不到 | `gate_start` 曾返回 `plan mode：unavailable`；官方 Service 目录写的访问方式是 `optional: {expression: 'ctx.get("planMode")', requiresUndefinedCheck: true}`，但同一个 `ctx.get` 取 `userQuestions` 是成功的 → 改为「尽力而为 + 失败原因写进输出」 |
| `gate_propose` 的 factors 落盘 | 🐛 曾有 bug，已修 | 首次真实调用写出 `factors: 全 0`，而同一处 `assess` 算出 `D=0.86` → 漏传 `factors`，`normalizeGate` 补了默认零值；修法：导出 `normalizeFactors()` 并显式写入，回归测试 `gate_propose persists the risk factors it scored with` |
| optional 检查项失败 | 不阻塞 `pass` | `readme` 记为 failed 时 `gate_check` 返回 `证据为失败：（无）`——`failedEvidence` 只统计 required 项 |
| `L3` 独立验证 | ✅ 生效 | 派原生 `subagent` 复跑验证：它的 `gate_check` 返回 `检查项 \`unit\` → passed（记录人：adacdbbe-dc41-4b51-806c-56c3b920a2e9，独立验证）`（root 是 `session-d509ba29-8737-45c1-b9be-9a18e2fb151a`，两者 id 不同），提示段落随之出现 `L3 独立验证已覆盖：unit`；它自己跑出的 `tests 68 / pass 68 / fail 0` 与我的记录一致 |
| `gate_finish(pass)` 拒绝放行 | ✅ 生效 | `activation` 记为 failed 后调用，返回 `Error: cannot pass: missing evidence for []...; failed items [activation]`，没有放行 |
| 提示段落对 failed 项的播报 | 🐛 曾有 bug，已修 | 旧版 `sectionText` 把「有记录」当「已通过」：`activation` 已是 failed 仍播报「必过项证据已齐」。现在会播报 `⚠ 必过项证据为 failed：activation（补一份通过证据，补不上就只能 gate_finish(outcome="fail")，不许放行）`；回归测试 `the gate section names failed items instead of announcing the gate is ready` |
| 重复 `install_bundle` | ⚠ 会返回 `application: failed` | 包已 link 到 profile 时再装，返回 `{"stage":"install","enabled":true,"changed":false,"application":"failed","error":{"code":"ambiguous-install"}}`。**这不代表插件没激活**：`node_modules/@yangyiqun747/dsh-plugin-playbook` 仍是指向本目录的 Junction、profile 的 `dsh.profile.bundles` 仍含它、新工具照常可调用 |
| `gate_status` 的会话查找 | 🐛 曾有 bug，已修 | 它用 `sessions.get(keyOf(agent))`（agent id）查，而会话按**工作区闸门目录**存 → 闸门开着也报「本会话还没有激活闸门」。0.14.1 改用 `sessionFor(agent)`，和守卫、提示段落走同一套查找 |
| 闸门会话的生命周期 | ✅ 0.14.1 起不再丢 | 会话表原先在 `registerGates` 里新建，`set_bundle` 开关或任何重装都会**清空在飞的闸门证据**；现在改成模块级单例（重装只重跑 `apply`、不重新 import 模块）。回归测试 `re-applying the plugin keeps an in-flight gate session`：重新 apply 后守卫仍拒 `edit`，`gate_status` 仍报同一个 `active_id` |
| `/playbook gates` 斜杠命令 | ✅ 生效 | 对着真实闸门文件跑：列表给出 `✔ L3  dsh-host  为 DSH 开发并热装本地 Host 插件` + `通过率 0%（跑 2 · 过 0 · 失 2 · 返工 2）· R=0.918`；`gates <id>` 打出全部 7 个检查项的 `[必过]/[可选]` 标记与历史；未知 id 与拿不到工作区目录各有明确报错 |

闸门自己的三次运行结果记在 `.dsh/gates/dsh-host.md`：第一次 `通过 0/1 · 失败 1 · 返工 1`；第二次
`通过 0/2 · 失败 2 · 返工 2`；第三次 `通过 1/3 · 失败 2 · 返工 2`——**第三次是干净的 pass**。
第二次的失败**不是插件缺陷**：`syntax / unit / no-native-import / module-import / restart` 全部通过
（其中 `unit` 还由独立 subagent 复跑确认），只有 `activation` 这一项按字面要求 `application: applied`，
而重复安装拿不到——这是**检查项措辞写成了不可重跑的形式**，教训是「写检查项时要让它在同一工作区里
能重复执行」。把该项改为「插件已 link 进 profile 且新工具此刻真的可调用」之后，第三次一次性通过，
并且这次 `unit` 与 `no-native-import` 由独立 subagent（记录人 `6a69ac69-…`，root 是
`session-d509ba29-…`）亲自复跑并记录。等级仍是 L3（`D=0.837 · P=0 · R=0.918`）。

## 开发与热加载

- 插件以 **symlink / Windows Junction** 形式安装（`node_modules/@yangyiqun747/dsh-plugin-playbook` → 本目录），所以改代码不用重装。
- **改 `lib/*.js` 的代码，必须重启 DSH 才生效**（实测两次，见下）；只有 `cordis.patch.yml` 里
  的 `config` 变化能靠重装即时生效：
  - `set_bundle(false)` → `set_bundle(true)` 返回 `applied`，但只重跑 `apply`，**不重新 import 模块**。
  - `remove_bundle` → `install_bundle` 同样返回 `applied`，**也不重新 import 模块**。
  - 证据：在 `playbook_search` 的空结果文案里加标记 `【RT3】`，重装后调用它——文案里没有标记；
    同一时刻新加的工具 `gate_status` 调用报 `unknown tool "gate_status"`。
  - 原因：Node 按文件 URL 缓存 ESM 模块，symlink 不改变 URL，重装不构成 cache bust。
- 全新安装只要包能被 import，一次 `install_bundle` 就是 `application: applied`，不需要任何手动补刀。
  如果第一次就失败，先查包解析（见下），而不是急着补刀。**已经装好的包再装一次只会拿到
  `application: failed` + `ambiguous-install`**（见上表），别把它当成激活失败。
- 重装会动 profile 的依赖与挂载表，仍建议先用 `npm test` 把逻辑测透再重装。
- 插件顶层**不要 import `@deepseek-ai/*`**：symlink 之后 Node 按真实路径解析依赖，那些包只在
  宿主运行时里存在，装了也会在激活阶段报 `failed to import`。自检方法：

  ```bash
  cd ~/.dsh/profiles/desktop
  node --input-type=module -e "import('@yangyiqun747/dsh-plugin-playbook').then(m => console.log(m.name))"
  ```

## 设计取舍

- **纯 Host、纯 ESM、无构建链**：不引入 TypeScript/esbuild 步骤，改完代码直接生效（不需要编译，但**要重启 DSH**）。
- **手动为主**：不在 `turn/end`、`workflow/end` 上自动复盘。自动写入要额外模型调用，且容易产生噪音条目；
  先用手动路径验证经验质量，再考虑加自动草稿。
- **工作区级**：不写全局目录，避免项目相关经验污染其他项目。
- **不依赖 `@deepseek-ai/*` 运行时导入**：工具参数直接写标准 JSON Schema。没有 Config schema 时
  `cordis.patch.yml` 的 `config` 依然会原样传给 `apply(ctx, config)`——已用「把 `dir` 改成
  `.dsh/playbooks-probe`，观察系统提示里的路径同步变化」实测确认。
