# ProxyDesk Agent Gateway

ProxyDesk 提供独立的 Agent 资源网关，连接本地搜索、模型代理、账号管理和创作资源。

## 接入

启动 ProxyDesk，进入「Ultra 权益 → Agent 统一资源服务」，选择安装通用 Skill、Codex Skill 或 Claude Code Skill。Skill 目录同时包含独立 Node.js 命令行客户端。需要 MCP 时点击复制配置，并在 Agent 的 MCP 配置中添加该服务。配置包含本机访问密钥，请仅保存到本机的私有配置文件中。

服务地址 `http://127.0.0.1:8339`，MCP Streamable HTTP 地址 `http://127.0.0.1:8339/mcp`。搜索 MCP 仍使用原有 8321 端口。网关默认绑定回环地址，不向局域网开放。首次启动生成独立访问密钥并保存在 Windows 用户数据目录中的 `agent-gateway.json`，不读取其他账号的访问密钥用于网关认证。

CLI 使用 Node.js 22+，从 `%APPDATA%\proxydesk\agent-gateway.json` 读取网关地址和密钥；可通过 `PROXYDESK_AGENT_CONFIG` 指定另一个本机配置文件。

```powershell
node scripts/agent.mjs health
node scripts/agent.mjs tools
node scripts/agent.mjs call resource_list '{}'
node scripts/agent.mjs openapi
```

## HTTP 和 MCP

`GET /health` 返回服务版本。其余端点要求 `Authorization: Bearer <本机访问密钥>`。

| HTTP 端点 | 功能 |
|---|---|
| `GET /v1/tools` | 完整工具参数 Schema |
| `GET /v1/openapi.json` | 动态 OpenAPI 3.1 文档 |
| `POST /v1/tools/{name}` | JSON 参数调用，返回 `result` |
| `POST /mcp` | MCP Streamable HTTP |

HTTP、MCP 和 CLI 使用同一套工具实现及参数校验。工具列表以运行时 `resource_list` 和 `tools` 为准。Agent 只需要读取 Skill 和实时工具描述即可调用。

## 资产任务

提交 `task_submit`，指定 `requestId`、`project`、`kind`（`music`、`image`、`video`）、`name`、`prompt`、可选的 `dependsOn` 和 `minMusicBalance`，以及 `approved:true`。同一个请求编号重复提交会返回已有任务；参数变更需要新编号。任务完成后通过 `task_status` 获得本地文件、字节数与 SHA-256，通过 `asset_search` 按项目筛选并使用 `asset_export` 导出。

队列持久化于用户数据目录 `agent-tasks`，ProxyDesk 运行期间按依赖及队列顺序执行任务。默认通过 StudioWright 原生 Chrome 生成图片、视频和音乐，选择 `engine:studio`。需要在 Ultra 权益页安装并分别登录 Flow 与 Flow Music。视频任务需提供 `maxCredits`，由 StudioWright 读取实际价格后决定是否提交。音乐使用 WAV。`studio_status` 查询安装状态；`quota_get` 的 `service:studio` 和 `service:creative` 均通过原生 Chrome 实时读取 Flow 与 Flow Music 账户余额及 Project Genie 会员状态。通过 `engine:mumu-music` 或 `engine:gemini-web` 显式选择原有服务；Gemini Web Proxy 自身重启后可能丢失视频任务。重启时优先恢复有上游编号的任务；提交结果无法确认则标记 `blocked`，禁止自动重复生成。服务端已开始执行的任务当前不能保证取消。

StudioWright 是 MIT 许可的独立开源项目，由其 CLI 控制用户自己登录的 Chrome。安装版本固定为 0.2.13 对应源码提交 `4f260a12d0e2f85d84b6258d67678d7ff79c2dfa`。Windows 需要 uv、Chrome 和可使用的网络环境。服务遵循上游的节流及错误处理规则，未登录时需要用户完成首次授权。ProxyDesk 不迁移浏览器凭据。

Colab 通过本机 WSL 中配置好的官方 CLI 和 ADC 调用。环境变量 `PROXYDESK_COLAB_DISTRO`、`PROXYDESK_COLAB_USER`、`PROXYDESK_MUMU_SERIAL` 可指定环境。Agent 通过命名实例执行用户提供的 Python 程序并传输文件，调用方负责结束后释放实例；实例创建与执行需要明确授权。Google Cloud 及其他服务的付费设置不在自动任务范围内。

完整操作示例参见 `skills/proxydesk/SKILL.md`。
