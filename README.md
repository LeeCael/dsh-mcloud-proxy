# dsh-mcloud-proxy

开箱即用的 DeepSeek Harness 插件：内置中国移动云盘 AI 代理运行时（`runtime/server.mjs`，OpenAI 兼容接口），点「登录」即在独立隔离浏览器窗口扫码/验证码登录，自动捕获令牌、校验上游并同步模型到 DSH 模型选择器，无需手动配置或粘贴凭据。附带「深度思考」自检，可验证上游是否真的返回 `reasoning_content`。

## 快速开始

1. 安装本插件并启用（Plugin Manager → 安装 / 启用 `dsh-mcloud-proxy`）。插件会自动启动内置的 `runtime/server.mjs`，监听 `http://127.0.0.1:8787`。
2. 打开 DSH「设置 → 中国移动云盘」，点「登录」，在弹出窗口用手机号验证码或扫码登录中国移动云盘。
3. 登录成功后凭据自动入库、模型同步到 DSH 模型选择器，窗口自动关闭；在模型下拉里选择「中国移动」下想要的模型即可使用。

> 插件**不读取你日常浏览器的 Cookie、密码或登录态**；登录使用插件自建的隔离浏览器配置目录，与日常浏览器完全分开。

## 功能

- **托管运行时**：插件启动时检查 `http://127.0.0.1:8787/health`，未运行则用本机 Node 后台拉起 `server.mjs`（日志追加到 `server.log` / `server.log.err`）。不修改代理源码，不改 `config.json` 的其它字段。
- **登录 / 退出登录（分享给他人时也不会自动弹窗）**：设置页未登录时**只显示「登录」「复制登录链接」两个操作按钮**（另有「插件版本与更新」卡片），其余状态与操作全部隐藏。点「登录」会启动一个**插件自建的独立浏览器窗口**（`<dataDir>/browser-profile`，与你日常浏览器的账号、Cookie、书签、扩展完全隔离），带仅绑定 `127.0.0.1` 的回环 DevTools 端口，并在页面第一个请求前注入主世界钩子：
  - 只观察页面自己已经发出的 `Authorization: Basic …` 请求头（fetch/XHR）或登录 JSON 响应里的 `token` / `authToken`；不读密码、不读 Cookie、不碰其它标签页。
  - 把观测结果发给代理 `POST /setup`，再调用 `GET /setup/test` 让上游确认新令牌真的可用；校验失败会回滚旧凭据。
  - 成功后自动**把模型与 `MCLOULD_API_KEY` 写入 DSH 原生模型选择器**（提供方「中国移动」/ `mclould`，只列当前账号 `available` 的 12 个模型），关闭这个独立浏览器窗口，设置页轮询到已登录后展开全部按钮。结果只保留账号掩码与到期时间，不落盘明文凭据（明文只进入代理自己的 `config.json`）。
  - `autoCapture` 默认 `false`：未登录时后台健康检查不会自行弹窗；只有用户点击「登录」才打开窗口。已登录时如需在凭据失效/临期前自动续期，可在配置里显式设 `autoCapture: true`。
  - 「复制登录链接」把 `https://yun.139.com/w/#/` 复制到剪贴板，方便在其它浏览器或手机上打开。
- **退出登录**：点「退出登录」先弹出确认对话框（「确定要退出登录吗？」+「取消 / 确认退出登录」），确认后才清掉代理 `config.json` 与内存中的账号/令牌（重启代理使旧令牌失效）、从 DSH 模型选择器移除「中国移动」路由，并清理插件自建的隔离浏览器目录（`<dataDir>/browser-profile`）。**不碰日常浏览器的配置、Cookie 与其它站点登录态**，不影响其它模型提供方。
- **模型选择器同步**：登录成功自动执行，也可在已登录页面手动点「获取模型并同步到 DSH」。按宿主世代经 `credentials` + `configEditor`（0.3+ 独立 provider 行、0.1.7–0.2.2 字典合并）或 `settings` 命名空间（0.1.6 及更早）写入，不直接手改 `cordis.patch.yml`；模型列表来自代理 `/v1/models`，自动过滤 `available: false` 的目录占位模型。
  - **选择在 DSH 中显示的模型**：已登录页提供复选框列表，默认全部勾选；取消勾选后点「保存模型选择」，插件只把勾选的模型写入 DSH 模型选择器（选择保存在 `<dataDir>/enabled-models.json`，重启后保留）。
- **检查更新**：设置页底部「插件版本与更新」卡片显示当前版本，点「检查更新」才联网读取 GitHub 仓库 `LeeCael/dsh-mcloud-proxy` main 分支 `package.json` 的版本号并做 semver 比较（仓库无 release/tag，以 main 为准）；有新版时给出钉最新提交哈希的安装目标（可一键复制，如 `github:LeeCael/dsh-mcloud-proxy#<sha>`，在 DSH 插件页重新安装或执行 `plugin_manager install_bundle target=…` 更新），已是最新或检查失败都会明确提示。**不会静默联网、不会自动下载或执行代码**，也没有启动自动检查。Host 工具 `mcloud_proxy_check_update` 复用同一逻辑。
- **深度思考自检**：通过代理 OpenAI 兼容路由发一条需要推理的题，带 `reasoning_effort`，统计上游是否返回了 `reasoning_content`（最多尝试 3 道题，因为上游会对简单题自适应跳过推理）。

## 提供的工具（Host 侧，`apply` 时注册）

| 工具 | 作用 |
| --- | --- |
| `mcloud_proxy_status` | 运行时状态、DSH 模型目录中「中国移动」是否注册及模型清单、凭据是否有效、到期时间（不含任何密钥） |
| `mcloud_proxy_start` | 启动/重启代理并立即检查上游凭据（不会在未登录时自动弹窗） |
| `mcloud_proxy_stop` | 停止代理（先经 `/health` 确认 pid 是本服务） |
| `mcloud_proxy_login` | 打开独立隔离浏览器窗口等待用户登录，自动捕获并校验凭据后同步 DSH 模型并关闭窗口；返回掩码账号与到期时间 |
| `mcloud_proxy_logout` | 退出登录：清代理令牌、刷掉旧会话、清除隔离浏览器登录态、从 DSH 移除中国移动路由 |
| `mcloud_proxy_sync_models` | 把代理的可用模型与 `MCLOULD_API_KEY` 同步到 DSH 模型选择器（可重复执行） |
| `mcloud_proxy_check_update` | 检查插件是否有新版本（联网读 GitHub main 的版本号并比较，只报告结论与更新方式，不自动下载执行） |
| `mcloud_proxy_reasoning_check` | 验证某个界面档位（`xhigh`/`max` 映射为 `high`）是否真正返回思考内容 |

## 配置（`cordis.patch.yml` 里的 `mcloud-proxy` 行）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `runtimeDir` | 留空自动探测 | 代理运行时目录（含 `server.mjs`）。默认直接内置在插件的 `runtime/`，无需配置；也可用环境变量 `MCLOUD_RUNTIME_DIR` 或本字段指向自定义目录。 |
| `host` / `port` | `127.0.0.1` / `8787` | 代理监听地址，需与 DSH 路由 `baseURL` 一致 |
| `autoStart` | `true` | 健康检查失败时自动拉起代理 |
| `autoCapture` | `false` | 为 `true` 时：已登录且凭据失效/临期才自动打开登录窗口续期；未登录永远不自动弹窗 |
| `healthIntervalSec` | `600` | 后台健康检查间隔（秒，最小 60） |
| `refreshLeadDays` | `2` | 令牌到期前多少天开始续期捕获 |
| `captureWaitSeconds` | `300` | 每次捕获窗口最多等待秒数 |
| `captureUrl` | `https://yun.139.com/w/#/` | 捕获窗口打开的地址 |
| `nodePath` / `browserPath` | 自动探测 | 浏览器可执行文件。Windows 读 `UrlAssociations\https\UserChoice` 的 ProgId → 其打开命令的可执行文件（仅接受 Chromium 系的 Chrome/Edge/Brave/Vivaldi/Chromium）；非 Windows 或默认浏览器不是 Chromium 系时回退到已安装的 Chrome/Edge。`browserPath` 可显式覆盖（本机 patch 指向 `msedge.exe`）。 |
| `browserMode` | `isolated` | `isolated` = 插件自建隔离配置目录（默认，登录即时捕获、不碰日常浏览器）；`profile` = 高级选项，使用日常真实浏览器配置（需要额外配置下面两项，且调试端口启动可能导致浏览器账号登出）。 |
| `browserUserDataDir` | 留空 | 仅在 `browserMode: 'profile'` 时使用的真实 User Data 目录；`isolated` 模式忽略。 |
| `browserProfileDirectory` | 留空 | 仅在 `browserMode: 'profile'` 时使用的配置目录名；`isolated` 模式忽略。 |
| `debugPort` | 随机空闲端口 | 隔离浏览器 DevTools 端口（仅绑定 127.0.0.1），运行时信息写入 `<dataDir>/browser-instance.json` |
| `dataDir` | 系统临时目录下 `dsh-mcloud-proxy` | 状态文件与隔离浏览器配置目录（`<dataDir>/browser-profile`）的位置；也可用环境变量 `MCLOUD_STATE_DIR` 指定 |
| `apiKeyEnv` | `MCLOULD_API_KEY` | 从 DSH 凭据存储读取的代理访问密钥引用 |
| `model` / `reasoningEffort` | `deepseek-v4.1-flash` / `high` | 深度思考自检默认模型与档位 |

## 使用

1. 在 DSH「插件」页确认 `dsh-mcloud-proxy` 已启用（本包由 `plugin_manager install_bundle` 安装到当前 profile）。
   **设置页入口**：DSH「设置 → 中国移动云盘」（英文界面 **Settings → MCloud AI proxy**）。
   - **未登录**：页面只显示登录说明和「登录」「复制登录链接」两个按钮（没有刷新/启动/停止/退出登录/同步/自检等任何其它操作）；点「登录」会打开独立窗口并在登录成功后自动关闭、刷新为已登录状态。
   - **已登录**：显示完整部署配置（运行时目录、监听地址、凭据引用、默认模型/档位、自动启动与自动捕获、健康检查间隔、续期天数、捕获等待、状态目录、浏览器/Node 路径、调试端口）、实时运行状态、账号掩码与到期时间、DSH 模型目录中已注册的「中国移动」模型列表，并可一键启动/重启/停止代理、检查凭据、重新捕获/登录、退出登录（需二次确认）、获取模型并同步到 DSH、发起深度思考自检。数据通过同源 `/mcloud-proxy/*`（同时挂载 `/api/mcloud-proxy/*` 别名，走 DSH 默认鉴权）读取，路由内置回环 Host 与同源 Origin 校验，页面不显示任何密钥。修改配置可编辑插件的 `cordis.patch.yml`（对应 `mcloud-proxy` 行）后重载插件。
2. 新会话里让模型调用 `mcloud_proxy_start`，或直接等插件在约 2.5 秒后的启动自检。未登录时后台检查只更新状态，不会弹窗。
3. 在设置页点「登录」：插件启动一个独立隔离浏览器窗口（空白配置，不带你的日常账号与数据）并打开中国移动云盘；在该窗口用手机号验证码或扫码登录，凭据会被立刻捕获、经代理校验后自动同步 12 个模型到 DSH 模型选择器，然后窗口自动关闭。是否在临期时自动弹窗续期由 `autoCapture` 控制（默认关）。
4. 在 DSH 的模型设置里选择 `中国移动` → `DeepSeek V4.1 Flash`，界面档位选 `高`/`xhigh`/`max`；由插件写入的 provider 行已带 `reasoning: high` 与六档 `reasoningEfforts` 映射。

## DSH 版本兼容

`engines.dsh`：`>=0.0.1-rc.5 <0.5.0-0`。插件按宿主能力探测分流，不依赖单一世代的 API：

- **0.3.0 起**：模型路由写成独立的 `@deepseek-ai/dsh-llm-pi-ai/provider` 行（`llm-pi-ai-mcloud-provider`），经 `configEditor.insert/editRow/remove` 管理；升级前遗留的旧字典路由会在同步时先清理、失败时回滚恢复，不会重复注册。
- **0.1.7 – 0.2.2**：`configEditor` 只有 `entries/configuration/edit`，路由合并进 `llm-pi-ai` 行的 `config.providers.mclould`（保留其它 provider，不整段替换）。
- **0.1.6 及更早**：没有 `configEditor` 服务，路由改写 `settings` 的 `llm-pi-ai` 命名空间（`settings.mutate` 只动 `providers.mclould` 一个键）；退出登录同样清理。
- 工具、凭据、设置路由、client 设置页均为可选服务探测：`tools` / `credentials` / `webServer`（0.0.1-rc.2 前叫 `httpServer`）/ `slots` / `locale` 缺失或形态不同时降级而不是整插件挂载失败；设置路由的 `auth: 'anonymous'` 字段在不支持的旧宿主上会被去掉重试，插件自有的回环/同源校验始终保留。

下表为 2027-01-01 的隔离实测（每代独立 `DSH_HOME` + web profile，本地目录安装插件，假代理 mock 模型同步，未登录真实中国移动云盘）：安装接受、启动挂载、设置路由可达、mock 同步后模型目录注册「中国移动」、退出登录清理路由、移除插件，全部通过才记 PASS。

| DSH 版本 | 结果 | 路由写入方式 |
| --- | --- | --- |
| 0.0.1-rc.5 | PASS | settings 命名空间 |
| 0.1.0-rc.8 | PASS | settings 命名空间 |
| 0.1.2-rc.1 | PASS | settings 命名空间 |
| 0.1.5-rc.3 | PASS | settings 命名空间 |
| 0.1.6-alpha.2 | PASS | settings 命名空间 |
| 0.1.7-alpha.1 | PASS | `providers` 字典合并 |
| 0.1.7-rc.2 | PASS | `providers` 字典合并 |
| 0.2.1-rc.5 | PASS | `providers` 字典合并 |
| 0.2.2-rc.5 | PASS | `providers` 字典合并 |
| 0.3.0-rc.5 | PASS | 独立 provider 行 |
| 0.4.0-rc.2 | PASS | 独立 provider 行 |
| 0.4.1-alpha.2 | PASS | 独立 provider 行 |

另外实测了同一 `DSH_HOME`/profile 从 0.2.2-rc.5 升级到 0.3.0-rc.5：旧字典路由先被新宿主读到，同步后迁移为独立 provider 行、字典键清空，路由不重复；退出登录后无残留。

下限说明：0.0.1-rc.1 / rc.2 的宿主依赖 `@deepseek-ai/dsh-agent-tool-mode` 已不在 npm registry 上（404），宿主本身无法安装，故下限取最早可安装且实测通过的 0.0.1-rc.5。表内未逐个列出的中间版本未单独实测，靠同一能力分流覆盖。旧版本宿主的 cordis 依赖是 caret 范围，今天直接 npm 安装可能解析到不兼容的新版 cordis 导致宿主自身起不来（与本插件无关）；实测时按当年版本 pin 了 cordis 系列依赖复现当时的解析结果。client 设置页未做真实浏览器逐代渲染验证，证据为 client 单测 + 各代 Host 路由可达。

## 灵感来源 / 致谢

本插件的灵感来自 UP 主 **LZP665** 的 B 站视频 [https://b23.tv/sJSijaA](https://b23.tv/sJSijaA) 及其项目 [lzp665/mc-loud-proxy](https://github.com/lzp665/mc-loud-proxy)，感谢原作者的分享。本插件是受其启发的独立实现，并非原作者的官方作品。

## 已知限制与实测状态

- 登录窗口需要用户交互（扫码或验证码）；插件不能替你输入密码或验证码。
- 隔离窗口是全新的浏览器配置，没有日常浏览器的 Microsoft 账号、书签、扩展与 Cookie；这是为了保证「登录即捕获」且不改动用户的日常浏览器登录态。若你确实需要用日常浏览器配置登录，可显式设 `browserMode: 'profile'` 并配置 `browserUserDataDir` / `browserProfileDirectory`（需要注意带调试端口启动同配置目录的浏览器可能导致浏览器账号登出，且 Windows 下 Edge 159 需要用 `\\?\` 扩展长度路径传 `--user-data-dir` 才能正常开启调试端口）。
- 登录成功后捕获窗口会自动关闭；如果用户在登录完成前手动关闭窗口，设置页会提示「登录未完成：…」并复位按钮，可再次点「登录」。
- 在受限的沙箱会话里，Chrome/Edge 可能因进程令牌限制无法启动（stderr 出现 `crash server failed to launch` / `platform_channel` 拒绝访问），此时请在正常桌面环境下的 DSH 中重试。
- 推理探针观察到上游模型会对部分题目自适应跳过思考（返回空 `reasoning_content`），所以探针最多换 3 道题并在结果中报告尝试次数与单次思考字数；单次为空不等于深度思考未开启。
- 本机验证：
  - `node test/update.test.mjs`：检查更新单测（mock fetch：semver 比较含 prerelease、有新版钉哈希目标、已是最新、本地高于远端、拿不到哈希、HTTP/网络/版本解析失败）。
  - `node test/compat.test.mjs`：跨代兼容单测（mock 多代 `configEditor` / `settings` / `credentials` / `tools` / `webServer` / client 服务，含迁移顺序、写入失败回滚恢复、settings 世代 set/unset）。
  - `node test/hook.unit.mjs`：主世界钩子的 9 项单测（fetch/XHR/JSON.parse/域名边界/去重）。
  - `node test/provider-logout.test.mjs`：模型目录转换（过滤 unavailable、六档 reasoningEfforts、baseURL 规范化）与退出登录清理（令牌/会话/模型路由）的 mock 单测。
  - `node test/stub.test.mjs`：8 个 Agent 工具在真实代理上的实测（含 `high` 与 `xhigh→high` 深度思考探针）。
  - `node test/settings-api.test.mjs`：Settings HTTP API 的单测 + 回环 HTTP 往返 + 跨源拒绝（需实时代理/凭据可用）。
  - `node test/client-render.test.mjs`：浏览器端 `client.js` 在 stub React 下的渲染测试：未登录仅「登录」+「复制登录链接」两个操作按钮（另有版本与更新卡片，含当前版本号与「检查更新」）、点「复制登录链接」把 `https://yun.139.com/w/#/` 写入剪贴板、点登录发 `action=login`、登录后显示全部操作与 DSH 模型目录、反馈位于触发按钮下方、点「检查更新」发 `action=checkUpdate` 并显示新版本与可复制的钉版安装目标；点「退出登录」弹出 `role=dialog` 确认对话框（取消不发请求，确认才发 `logout`）后回到登录视图。
  - `node test/capture.test.mjs`（需 Electron run-as-node / Node 22+）：本地 mock 代理 + mock 云盘页面 + 真实 Edge/Chrome headless，验证 `authorization:fetch` 与 `token:json` 两条捕获路径及结果不含明文凭据。
  - `node test/mock-cdp.test.mjs`（需 Node 22+ / Electron run-as-node）：模拟 CDP 的注入/绑定/导航/超时路径测试。
