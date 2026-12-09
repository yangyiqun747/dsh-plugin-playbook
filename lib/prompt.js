/**
 * Model-facing usage text for the playbook plugin.
 *
 * One system-prompt section explains the loop: capture after success, search
 * before starting something familiar, report whether the reuse worked.
 *
 * @module playbook/prompt
 */

/** Build the usage section text for one resolved store directory. */
export function usageSectionText(dir) {
  return `## 经验库（Playbook）

成功跑完一个任务或一段复杂流程后，可以把「可复用的 SOP + 踩过的坑」沉淀成 playbook，存到工作区的 \`${dir}/\`；
下次遇到同质任务时再取出来复用。每条 playbook 是一份 Markdown 文件，active 状态的条目同时会作为原生 Skill
出现在技能目录里（名字形如 \`playbook-<id>\`），可以直接用 \`skill\` 工具加载。

三条使用时机：

- **开始一个新任务前**：如果你怀疑以前做过同类的事，先 \`playbook_search\` 查一下（按 tags/关键词）。命中就
  \`playbook_get\` 读全文，或直接加载对应 Skill，按其 SOP 执行并避开它记录的坑。
- **任务成功收尾时**：如果这次的成功路径包含非显然的步骤、顺序依赖、环境坑或验证手段，主动提议用
  \`playbook_save\` 把它沉淀下来。写进去的条目默认是 \`draft\`（草稿），需要用户确认后才转正为 active。
- **会话收尾 / 用户说「收工」时**：可以用 \`playbook_sessions\` 看看这个工作区还有哪些会话没有沉淀过，
  挑真正有复用价值的补成草稿。它直接读会话转录，不依赖你记得当时做过什么。
- **交接 / 换机器时**：\`playbook_export\` 把经验库和闸门打成**一个** JSON 交接包，对方 \`playbook_import\`
  导入（一律落 draft、闸门一律未确认），再做一次 \`playbook_verify\`：在本机实测条目里写死的路径和命令，
  给出 verified / needs-review / broken。
- **复用之后**：如果这次确实用了某条 playbook，且结果可判定，用 \`playbook_feedback\` 记一次 ok/fail，
  让经验库自己淘汰不可靠的条目。

规则：
- \`playbook_save\` 要写「怎么做成的」而不只是「做了什么」：steps 是可重放的步骤，pitfalls 要写清症状、原因和解决办法。
- 不要为了凑数而写入。一次性的、显然的、或换个任务就不成立的经验不要存。
- draft 条目不会被当作 Skill 暴露，必须先让用户确认再用 \`playbook_promote\` 转正。
- 过期的经验（项目已结束、机器已换、命令已不存在）不要硬删：用 \`playbook_promote\` 把 status 设成 \`archived\`，
  文件保留、检索默认跳过，以后还能 \`restore\`。用户说「这些用不到了」时主动提议归档。`;
}
