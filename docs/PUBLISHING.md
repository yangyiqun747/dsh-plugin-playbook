# 发布说明（npm）

这份文档记录**发布前必须知道的事实**和每次发版的步骤。插件本身属于 Host 插件，
`dsh.bundle.patch` 让 DSH 在安装时把它挂进 profile；本地目录安装（`install_bundle`）
与 npm 安装走的是同一份清单。

## 一、名字现状（2026-12-09 实测）

npm 上「playbook」这一族名字被同一个发布者提前占用了（`dushaobindoudou`）：

| 名字 | 状态 | 说明 |
| --- | --- | --- |
| `dsh-plugin-playbook` | **已被占用**（0.0.1） | 占位包，描述 "Playbook plugin twin - name reserved; first release in development." |
| `dsh-playbook` | 已被占用（0.0.1） | 占位包，描述 "Playbook library for dsh - name reserved." |
| `dsh-sop` / `dsh-plugin-sop` | 已被占用（0.0.1） | 同上 |
| `dsh-playbooks` | 可用 | 无 scope，注册即发 |
| `dsh-purpose` / `dsh-plugin-purpose` | 可用 | 无 scope |
| `@yangyiqun747/dsh-plugin-playbook` | 可用（scope 未被占） | 需要 npm 账号名就是 `yangyiqun747` |

同类竞品参考：`dsh-experience@1.3.1`（Aatzer0）——"Cross-session self-learning plugin:
auto-capture, fingerprint-verified promotion, lifecycle decay"。它的关键词是
`dsh / deepseek-harness / agent-memory / self-learning / ai / agent / cordis / plugin`，
可以用来对齐检索词。

**结论（2026-12-09 已定）**：改用 scope **`@yangyiqun747/dsh-plugin-playbook`**。
`package.json` 的 `name`、`cordis.patch.yml` 的 `name:`、`client.js` 的模块 id
（`window.__ModuleLoader__.load({ id })` 必须等于包名）三处已同步；README 的安装命令
也改成了带 scope 的写法。发布前需确认 npm 账号名是 `yangyiqun747`（scope 才能创建）。

> 名字只影响**安装来源**。工具名（`playbook_*`）、插件 id（`playbook`）、技能前缀
> （`playbook-<id>`）都与包名无关，改名字不会破坏已有数据。

## 二、发版步骤

```bash
cd dsh-plugin-playbook

# 1. 干净目录 + 依赖
pnpm install --frozen-lockfile

# 2. 跑全量测试（prepublishOnly 也会跑一遍）
node --test "tests/*.test.mjs"

# 3. 检查实际打包内容：lib / client.js / patch / locale / docs / icon / README / LICENSE / CHANGELOG
npm pack --dry-run

# 4. 登录官方 registry（本机默认是 npmmirror 镜像，不能用来发布）
npm login --registry=https://registry.npmjs.org/

# 5. 发布（package.json 的 publishConfig.registry 已指向官方源）
npm publish

# 6. 发布后立刻验证：另一个干净环境里 dsh plugin add <包名>@<版本>
```

## 三、发布后要做的自查

- `npm view <包名>@<版本> dist.tarball` 能拿到地址，且 `npm view <包名> files` 里
  有 `lib/`、`client.js`、`cordis.patch.yml`、`locale/`、`docs/`、`icon.svg`、`LICENSE`。
- 在**没有 link 记录**的环境里安装一次，确认面板能出图标、详情页、Config 页签、
  经验库设置页——这四样正是「跟市场插件看齐」的门面。
- `dsh` 版本门控：`engines.dsh = ">=0.2.0-rc.2"`，比它旧的 DSH 会在安装时被拦下，
  这是有意的（`agent/created` 监听等 API 在 0.2.0-rc 系列里才有）。

## 四、版本号约定

- 补丁：文案、面板、修 bug（不改变工具契约）。
- 次版本：新增工具 / 路由 / 状态 / 配置项（如 `archived`、`playbook_export`）。
- 主版本：破坏已有 playbook 文件格式或工具参数（目前没有发生过）。

新增条目时同步三个地方：`package.json` 的 `version`、本文件上面的标题、以及
`CHANGELOG.md` 顶部的 `## <version> — <date>`。
