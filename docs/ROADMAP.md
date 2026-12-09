# 经验库插件产品化路线（数据驱动，2026-12-07）

> 这份文档只写**有数据支撑**的改进项。每一条都附「现象 / 证据 / 根因 / 修法 / 验收标准」。
> 没有证据的想法放在最后一节「明确不做」。

## 结论先行

面板、图标、详情页、配置页这些**已经够了**，再堆功能是自嗨。

用真实数据看，插件有两个真实痛点，都出在**读**的一侧，而不是写或展示：

1. **默认检索只看得见 10% 的知识**：`playbook_search` 不传 `status` 时只查 `active`，
   而库里 10 条有 9 条是 `draft`。实测同一个查询，默认返回一条 1.3 分的无关条目，改成
   `status: 'any'` 后正确条目是 41 分 —— 差 31 倍，而且默认输出还写成「命中 1/1 条」。
2. **质量闭环是死的**：`uses/ok/fail` 只有 `playbook_feedback` 会写，`playbook_get`/`playbook_search`
   都不记；于是 10 条里 9 条 `uses: 0`，降级逻辑（连续失败自动降级）永远不会被真实数据触发。

这两条修完，面板里那些「使用 0 · 成功 0 · 失败 0」才会变成有用的信息。

> **进度（2026-12-08）**：三个 P0 在 `0.7.0` 落地（单测 96/96，验收见「十」）；两个 P1「草稿转正提示」「保存去重」在 `0.8.0` 落地（100/100，见「十一」）；`0.9.0` 落地「归档/恢复」软退役（102/102，见「十二」）；`0.10.0` 落地「从会话转录批量沉淀」（113/113，见「十四」）；`0.11.0` 落地「可移植交接 + 接续检测」（129/129，见「十五」）；`0.12.0` 把交接三件事搬进面板按钮（132/132，见「十六」）；`0.12.1` 面板加「已验证」筛选与「待复查」徽章（133/133）；`0.13.0` 闸门通过时自动起草 playbook（141/141，见「十七」）；`0.13.1` 把「保留」规则扩到与闸门同名的 active 条目（142/142），并做了一次真实闸门的端到端演示（通过后自动生成 `gate-dsh-host` 草稿）。

## 一、真实数据（怎么采的）

采集方式：直接解 `~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd`（多帧 zstd，
按 `28 B5 2F FD` 切帧逐帧解压），统计 `tool/call` 记录；store 数字用插件自己的
`lib/store.js` 直接读，保证和工具看到的一致。脚本留在 `_report/`。

| 指标 | 数值 |
| --- | --- |
| 本工作区历史会话 | 77 个（144,003 条事件 / 2,012 条用户消息） |
| 经验库文件 | 10 条（active 1 / draft 9 / deprecated 0），0 个解析错误 |
| 从未被复用的条目 | **9 / 10** |
| 平均正文 | 5,115 字符 · 10.6 个步骤 · 28.1 条 bullet |
| 真实 `playbook_save` | 13 次（另有 1,237 次来自一次冒烟测试会话，写的是临时工作区，没进本库） |
| 真实 `playbook_search` | 18 次（默认 `status` 10 次 / `any` 5 次 / `draft` 1 次 / `deprecated` 2 次） |
| `playbook_get` | 7 次 |
| 用户手动 `playbook_promote` | **0 次**（4 次全是我在开发会话里做的） |
| `playbook_feedback` | 4 次（全是我） |
| 交付闸门 | 1 个，跑过 3 次；真实业务里 0 次使用 |
| 系统提示段 | 736 字符（每个会话都付，可接受） |
| 工具数量 | 11 个（playbook 5 + gate 6） |
| 面板路由 | 5 条，0.6.2 实测 200/404/405 全对 |

## 二、P0：默认检索把 90% 的知识藏起来了

**现象**：问一个明确有答案的老问题，工具回「命中 1/1 条」，答案却是不相关的一条。

**证据**（同一份 store，同一天实测）：

| 查询 | 默认（只查 active） | `status: 'any'` 最佳 |
| --- | --- | --- |
| `Node-RED 自定义节点 上板 验收 Jetson` | dsh-host **1.3 分**（命中 1/1） | jetson-node-red **41 分** |
| `jetson ssh 板端 远程 执行` | dsh-host **1.3 分** | ssh-2233-ttyd-7681 **27 分** |
| `jetson node-red 部署 nvm` | dsh-host 1.3 分 | 正确条目在 draft 里 |
| `zzz 完全无关的词组` | dsh-host **0.3 分**，仍报「命中」 | 全是 0 分或 0.3 分 |

历史里 10 次默认检索里有 8 次是真实的 Jetson / Node-RED / ComfyUI 工作主题 —— 也就是说
**这不是理论问题，是每天都在发生**：模型拿到一条无关经验，甚至可能照着它做。

**根因**：`lib/index.js` 的 `playbook_search.execute` 里
`const status = typeof args.status === 'string' ? args.status : 'active'`；
`active` 的语义是「已转正为 Skill」，不是「值得检索」。

**修法**
1. 默认改为 `status: 'any'`（不改语义：active 仍决定是否作为 Skill 暴露）。
2. 结果里每条带上 `status`，并在输出里点明「其中 N 条是草稿（未转正）」。
3. 提示语从「命中 N/N 条」改成「最相关 3 条（共 10 条候选）」。

**验收**：用上面三条真实查询跑 `playbook_search`，断言首条命中分别是
`jetson-node-red` / `ssh-2233-ttyd-7681` / 正确条目；单测覆盖「默认返回草稿」。

**工作量**：半天（含单测）。

## 三、P0：没有相关度下限，0 分也叫「命中」

**现象**：`zzz 完全无关的词组` 也能返回 0.3 分的条目，模型会以为库里有答案。

**证据**：`scored.slice(0, limit)` 不过滤分数；0.3 分来自正文里偶然出现的字符匹配。

**修法**：设一个最低分（建议 2 分，能挡住正文噪声、放过标签/标题命中），
低于下限直接回「没有足够相关的条目，这是新问题」，并保留 `status: 'any'` 的总数提示。

**验收**：无关查询返回空；三条真实查询仍命中；单测锁住阈值。

**工作量**：半天。

## 四、P0：使用记录不落盘 → 质量闭环失效

**现象**：库里有条目被检索到、被读全文，`uses` 仍然是 0。

**证据**：10 条里 9 条 `uses: 0`；`lib/index.js:705` 只有 `playbook_feedback` 会
`entry.stats.uses += 1`；`playbook_get` 与 `playbook_search` 都不写盘。

**修法**：
1. `playbook_get`（真正被消费的时刻）写 `uses += 1`、`lastUsed`。
2. 不给 `search` 记账 —— 搜了不等于用了，避免虚高。
3. 面板的「使用」列随之变成真实数据；降级逻辑（连续 ok/fail）才有输入。

**验收**：`playbook_get` 之后文件里 `uses` +1、`lastUsed` 更新；单测覆盖。

**工作量**：半天。

## 五、P1：草稿永远不转正（转正率 0）

**证据**：13 次真实保存 → 10 个文件，用户手动转正 **0 次**；面板顶上有 9 条 draft。

**修法**：`playbook_feedback` 判定 ok 且该条目还是 draft 时，在返回里加一句
「已 ok N 次，建议 `/playbook promote <id>`」；面板对 `ok ≥ 2 的 draft` 显示「建议转正」标记。
不做自动转正（转正意味着进入系统提示/技能目录，必须有人拍板）。

**验收**：模拟两次 ok 后输出里有建议文案；面板标记可见。

**状态**：`0.8.0` 已实现——`playbook_feedback` 在 `status === 'draft' && stats.ok >= 2` 时返回
`suggest_promote: true` 并附「这条草稿已经复用成功 N 次：可以问用户要不要用 `playbook_promote` 转正」；
面板草稿行状态后出现「建议转正」（`client.js` 按 `row.ok >= 2` 判断，无需改 API）。

**工作量**：1 天。

## 六、P1：保存去重

**证据**：同一个会话里两次保存了同名「为 DSH 开发并热装一个本地 Host 插件」；
13 次保存进库 10 条。

**修法**：保存时若 `id`/标题高度相似，返回既有条目 id 并提示用 `overwrite: true` 更新，
而不是悄悄再建一条。

**验收**：重复调用返回同一 id，库里不新增文件。

**状态**：`0.8.0` 已实现——`playbook_save` 在未带 `overwrite: true` 时，按标题（`trim().toLowerCase()`）
找同名条目；命中则返回既有 `id`、`duplicate: true`，并在文案里提示带 `overwrite: true` 更新。
中文标题 slug 为空时会退回 `pb-<hash>`，同一中文标题仍能命中同一条目。

**工作量**：半天。

## 七、P1：面板少一处噪声

面板的「使用」列目前恒为 0（因为第四节的 bug），修完才有意义；此外工作区标题太长时
路径被截断但缺 tooltip（已加 `title`）。**这两项随第三节一起收尾，不单独立项。**

## 八、明确不做

| 想法 | 为什么不做的数据理由 |
| --- | --- |
| 自动召回（每轮把最相关条目注入提示） | 先修好默认检索再评估。当前 18 次检索/77 个会话说明「搜得少」，但主因是搜了也没用（P0-1），不是没人想搜。现在做注入等于放大噪声。 |
| 更花哨的面板（图表、趋势、标签云） | 面板已能搜索/筛选/删除；真实请求只有 1 次面板使用记录，没有数据表明缺这个。 |
| npm 发布 / 图标美化 | 与实机痛点无关，用户已能本地 link 使用。 |
| 闸门自动化 | 闸门 3 次运行全在开发会话，真实工作 0 次；先等真实使用数据。 |
| 更多工具 | 已 11 个，每会话都付 schema 成本；没有证据表明缺工具。 |

## 九、建议执行顺序

1. **P0 三件套**（默认 any + 相关度下限 + get 记账）—— 已发布 `0.7.0`，单测 96/96。
2. 观察一周：`_report/` 里的采集脚本可复跑，看 `uses` 是否开始有非零值、默认检索首条是否命中。
3. 数据达标后再做 P1（转正建议、去重）。
4. 若一周后 `uses` 仍全 0，说明模型根本不检索 —— 那时才讨论自动召回，而不是现在。

## 十、验收记录（0.7.0，2026-12-08）

复跑方式：`node _report/verify-0.7.mjs`（不起 DSH，直接拿真实工具定义打真实 store）。

| 用例 | 0.6.2 结果 | 0.7.0 结果 |
| --- | --- | --- |
| `Node-RED 自定义节点 上板 验收 Jetson` | dsh-host 1.3 分 | **jetson-node-red 41 分**（后 4 条 jetson 相关草稿 28/25/23/20） |
| `jetson ssh 板端 远程 执行` | dsh-host 1.3 分 | **ssh-2233-ttyd-7681 27 分** |
| `jetson node-red 部署 nvm` | dsh-host 1.3 分 | **jetson-onnx-node-red-7 26 分** |
| `zzz 完全无关的词组` | dsh-host 0.3 分，报「命中 1/1」 | **无命中**，文案「没有足够相关的条目……已略去 10 条噪声」 |
| 空查询（浏览模式） | 返回 0 分条目并标「相关度 0」 | 按更新时间列最近 5 条，不显示相关度 |
| `playbook_get('dsh-host')` | `uses` 不变 | **uses 1 → 2**，`lastUsed` 落盘 |

单测覆盖同一批规则：草稿默认可被检索、无关 active 不再压过相关草稿、0 分噪声被丢弃、
战绩加成不能把无关条目抬过下限、正文单次命中低于下限、浏览模式按更新时间、`touchUsage` 不改 `updated`。

## 十一、验收记录（0.8.0，2026-12-08）

`node --test "tests/*.test.mjs"` → **100/100 pass**，新增 `tests/tools.test.mjs`（用假 ctx 驱动真实工具定义）：

| 用例 | 断言 |
| --- | --- |
| 同标题保存两次（大小写不同） | 第二次 `duplicate: true`、`id` 相同、文案含「同名」 |
| 带 `overwrite: true` 再保存 | `updated_existing: true`、`duplicate: false` |
| 纯中文标题保存两次 | 首次 id 为 `pb-<hash>`，第二次仍命中同一条 |
| 草稿连续两次 `ok` 反馈 | 第二次 `suggest_promote: true`、文案含「转正」；转正为 active 后回到 `false` |

## 十二、验收记录（0.9.0，2026-12-08）

`node --test "tests/*.test.mjs"` → **102/102 pass**。

| 用例 | 断言 |
| --- | --- |
| `search` 默认候选集 | 归档条目不在候选、浏览模式也不出现；`status: 'archived'` 仍可显式查到 |
| `/playbook list` 默认 | 不含归档；`list archived` 只出归档；`archive`/`restore` 往返正确 |
| `POST /playbook/api/archive` | 草稿→archived 且**文件仍在盘上**；重复归档 `changed:false`；`restore:true` 回 draft；未知 id 404 |
| 面板路由清单 | 新路由 `/playbook/api/archive` 与其他五条一起注册、一起卸载 |

## 十三、下一阶段（2026-12-08 用户拍板）

1. **自动沉淀 A+C**（不做每回合调模型的 B）：
   - A：保留系统提示里的「成功收尾时主动提议」，零额外成本；后续可以再叠加信号统计。
   - C：会话结束时批量提炼。已确认转录文件位置 `~/.dsh/sessions/--<编码工作区>--/<session>/session.v4.jsonl.zstd`
     （编码规则：`:` 与 `\` → `-`，非 ASCII 按 UTF-16 码元写成 `~%04X`），可以先落成 `/playbook capture`
     手动命令 + 扫描「有会话、无 `sourceSession` 条目」的待沉淀清单，验证提炼质量后再挂 `workspace/session-archived`。
2. **可移植交接**（用户选择先做导出/导入）：
   - `playbook export` / `import`：bundle 含 `.dsh/{playbooks,gates}` + `handover.json`
     （schemaVersion、dshVersion、`requires.plugins`、采集环境、checksum）；导入默认全部落 `draft`，
     冲突策略 keep / take / rename，由新主人复核转正。
   - 随后 `playbook verify` 接续检测：抽取可机检的环境假设（命令存在、路径存在、版本区间、依赖插件），
     输出 `verified / needs-review / broken` 并写回 `verifiedAt` / `verifiedBy`。

## 十四、验收记录（0.10.0，2026-12-08）

`node --test tests/*.test.mjs` → **113/113 pass**，新增 `tests/transcript.test.mjs`（11 条，覆盖
编码规则、多帧解压、截断尾部、注入过滤、摘要渲染、capture 报告的四种分支）。

| 用例 | 断言 |
| --- | --- |
| `encodeWorkspace` | `C:\Users\杨艺群\…` → `C-Users-~6768~827A~7FA4-…`，与 DSH 目录名逐字符一致 |
| `decodeTranscript` | 两帧 zstd 拼接后逐帧解压，记录顺序不丢；截断的尾行被忽略 |
| `digestRecords` | 只留真人诉求（过滤审批变更 / 时间采样 / 插件上下文 / 运行时快照）；工具按次数排序 |
| `captureReport` | 待沉淀清单、`sourceSession` 判定已沉淀、排除当前会话、单会话摘要、未知 id 报错 |
| 实库 | 76 个会话 · 已沉淀 5 · 待沉淀 71，单会话摘要含诉求/工具/收尾回复 |

## 十七、验收记录（0.13.0 / 0.13.1，2026-12-09）

| 检查项 | 结果 |
| --- | --- |
| 触发面 | 只有 `gate_finish(outcome="pass")` 会起草；`fail`/`exempt` 不写任何东西 |
| 内容来源 | SOP 逐项来自 `gate.items` + `session.evidence` 的 command/exit_code；「坑」来自 `gate.history` 的 fail 行；没有任何内容是编的 |
| 幂等 | 同一闸门二次通过 → `updated`（同一 id，保留 created 与 sourceSession），不产生第二份 |
| 不覆盖人工内容 | 已 `active` 的同 id 条目、或 tags 含该闸门 id 的 active 条目 → `kept`，文件一字不改 |
| 失败隔离 | 起草抛错只 `logger.warn`，闸门结论照常写盘（pass 不会因为 store 不可写而变 fail） |
| 单测 | 141/141（新增 `tests/gate-draft.test.mjs` 7 条 + `tests/gate-tools.test.mjs` 2 条）；0.13.1 再补 1 条同名保留用例 → 142/142 |

**端到端演示（2026-12-09，真实宿主）**：重启到 0.13.0 后重跑 `dsh-host` 闸门（L3）——6 个必过项逐项 `gate_check`，其中 `unit` 由派出的原生 subagent 独立复跑并自行记录（tests 142 / pass 142 / fail 0）；`gate_finish(pass)` 返回「已按这次的检查项与命令起草 playbook 草稿 gate-dsh-host」，`.dsh/playbooks/gate-dsh-host.md` 与面板 `/playbook/api/summary`（playbooks 11 / draft 1）同时出现。演示还暴露两个真问题并已修：`no-native-import` 旧措辞会把合法的 `@deepseek-ai/schemastery` 判红（改为「已发布依赖 + dependencies 声明 + 可解析」）；`gate_check` 记录的命令里写 `| tail` 会让 `0` 变成 tail 的退出码（草稿里已补成重定向写法）。

**为什么不做「每次会话结束都自动起草」**：真实数据里 77 个会话只有 13 次人工 capture、库里最终 10 条（1 条转正），按全会话起草会产出约 60 条草稿覆盖 7 倍于真实需求的噪声，且每条补干货约 2k+ tokens，信噪比约 1:6。闸门通过点历史上只出现 1 次（1 条闸门、3 次运行），精度接近 100%，是同样机械、但值得做的那个点。

## 十八、验收记录（0.13.2，2026-12-09）

| 检查项 | 结果 |
| --- | --- |
| 现象 | 重启 DSH 后面板显示 v0.13.1，但所有计数都是 0，工作区被截断成 `de…`；同一时刻 `/playbook/api/summary` 实返 11 条 |
| 根因 | `workspaces` 是进程内数组，只由 `session/created` 与工具调用登记；重启后老会话不再触发该事件，`fallbackWorkspace` 退回 `process.cwd()`，面板把它当成工作区渲染 |
| 修法 | 同时监听 `agent/created`（`source: 'resume'` 也会触发）登记 `agent.session.header.cwd`；`fallbackWorkspace` 改为 `lastWorkspace ?? ''`，没有已知工作区时不再编造 |
| 面板文案 | 工作区列表为空时显示「还没有记录到工作区…」而不是一张 0 条的表（`client.js` 新增 `noWorkspace`，中英各一条） |
| 单测 | 143/143（`tests/api.test.mjs` 新增 1 条：没有已知工作区时 `workspaces: []`） |
| 生效方式 | `client.js` 刷新页面即可；`lib/index.js` 的监听器仍需重启 DSH |

## 十六、验收记录（0.12.0，2026-12-08）

| 检查项 | 结果 |
| --- | --- |
| 面板按钮对应的三条 Host 路由 | `POST /playbook/api/export`、`/import`、`/verify` 注册成功，未认证即可访问（与 md-preview 同策略） |
| 导出 | 真实工作区 10 条 playbook + 1 闸门 → `.dsh/handover-2026-12-08.json`，路由返回 `ok:true` 与条数 |
| 导入 | `keep` 全跳过、`rename` 生成 `-2` 后缀、落库一律 `draft`、`verifiedAt` 不随包迁移 |
| 篡改 | 改一行校验和 → 路由 400 + `problems` 列表，库里一条都没写 |
| 检测 | 存在路径 → `verified` 并写回 `verifiedAt`；缺失路径 → `broken` 不盖章；无可检假设 → `needs-review` |
| 单测 | 133/133（`tests/api.test.mjs` 新增 3 条路由测试；`tests/client.test.mjs` 新增双语键与筛选开关的回归断言） |

## 十五、验收记录（0.11.0，2026-12-08）

`node --test tests/*.test.mjs` → **129/129 pass**，新增 `tests/handover.test.mjs`（15 条）。
真实数据验收脚本 `_report/verify-0.11.mjs`（导出→校验→篡改→导入→接续检测全链路）。

| 用例 | 断言 |
| --- | --- |
| 打包 | 本工作区 10 条 playbook + 1 个闸门 → 99,242 字节，`checksum` 稳定可复现 |
| 篡改 | 手改正文一行后 `parseBundle` 整包拒绝：`校验和不匹配（03789f19… / e00a98f2…）` |
| 版本/类型 | `kind` 或 `schemaVersion` 不对 → 拒绝；非法 JSON 不抛异常 |
| 导入 | 10 条全部落 `draft`、携带 `verifiedAt` 的条数 0、使用记录保留、闸门 `confirmed_by_user: false` |
| 冲突 | `keep` 跳过、`take` 覆盖成导入版、`rename` 生成 `alpha-2` 并存 |
| 抽取 | 只认反引号里的绝对路径与命令名；`/api/status`、`http://…`、`/tmp/xxx/`、`/playbook gates`、`C:/` 都不算 |
| 判定 | 路径缺失 → `broken`；命令缺失 → `needs-review`；无可检测假设 → `needs-review`；只有 `verified` 写回 `verifiedAt/verifiedBy` |
| 实库 | `dsh-host` verified（`node` 存在）、jetson 两条 broken（板上路径本机不存在）、其余 6 条 needs-review |

> 已知边界：接续检测只认「反引号里的字面量」，不做语义推断；Ubuntu 与 Windows 混用时，
> 目标机上的路径在本机一定报 broken——这是刻意的，它回答的是「本机能不能按这份 SOP 直接跑」。

## 附录：复现

```bash
# 会话与工具统计（需要 node 22+，自带 zstd）
node _report/usage.mjs
# 真实检索/保存清单（排除冒烟测试会话）
node _report/recall.mjs
# store 与闸门盘点
node _report/collect.mjs
# 面板路由实测（需要 DSH 在跑）
node _report/api.mjs
```
