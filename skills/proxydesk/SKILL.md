---
name: proxydesk
description: 使用本机 ProxyDesk 查询 AI 模型、Ultra 会员额度、生成游戏图片视频配乐、管理 Colab GPU、执行持久化资产任务并导出成品。适用于游戏资产、科研计算和本地 Agent 调度。
---

# ProxyDesk Agent Gateway

启动 ProxyDesk 桌面程序后即可使用。Windows 本机需要 Node.js 22 或更新版本。此 Skill 安装目录内包含独立 CLI `agent.mjs`，无需安装额外 npm 依赖。也可以通过 ProxyDesk 的 Ultra 权益页面复制 MCP 配置。

## 使用流程

1. 在 Skill 所在目录执行 `node agent.mjs health`，确认网关启动。
2. 执行 `node agent.mjs call resource_list {}` 查询真实可用能力；`node agent.mjs tools` 查询工具名称及参数 JSON Schema。
3. 按服务调用 `quota_get`，根据真实余额及用户已授权的预算选择资源。不得启用充值、购买或其他付费账户。
4. 对图片、视频及纯音乐使用 `task_submit`。每项资产分配固定、唯一的 `requestId`，保存项目、名称、提示词、依赖。仅在用户明确授权消耗会员额度或代理额度时设置 `approved:true`。
5. 使用 `task_status` 或 `task_list` 检查任务。ProxyDesk 运行时会持续处理队列、轮询生成和保存文件。完成后调用 `asset_export`，目标为用户指定的已存在绝对目录。导出不覆盖文件。核查实际文件、格式和内容，再由项目的导入工具使用资产。

## CLI 示例

以下命令采用 PowerShell 的参数引用规则。也可将参数保存为 UTF-8 JSON 文件，使用 `node agent.mjs call task_submit --file request.json`。

```powershell
node agent.mjs call quota_get '{"service":"colab"}'
node agent.mjs call quota_get '{"service":"creative"}'
node agent.mjs call task_submit '{"requestId":"mygame-temple-001","project":"mygame","kind":"music","name":"山门配乐","prompt":"Original instrumental guqin and xiao flute, quiet mountain temple, no vocals","minMusicBalance":100,"approved":true}'
node agent.mjs call task_status '{"id":"mygame-temple-001"}'
node agent.mjs call asset_export '{"id":"mygame-temple-001","directory":"D:/mygame/assets/audio"}'
```

## 能力与限制

- 默认 `engine:studio` 通过开源 StudioWright 的本机 Chrome 资料调用 Flow 和 Flow Music。使用桌面 Ultra 权益页面安装并分别登录 Flow 和 Flow Music；调用 `studio_status` 检查安装与登录资料，`quota_get` 的 `service:studio` 或 `service:creative` 实时查询 Flow 和 Flow Music 账户积分及 Project Genie 会员状态。视频任务必须提供 `maxCredits`，由 StudioWright 检查 Flow 实际价格；音乐输出 WAV，`minMusicBalance` 是提交前余额下限。图片支持参考图文件或服务媒体编号。服务授权及生成结果以实际任务为准。
- 可显式选择 `engine:mumu-music` 使用已有 MuMu 音乐流程，或 `engine:gemini-web` 使用现有代理的图片、视频模型（先查询真实模型列表）。Project Genie 当前提供会员查询与网页入口。
- 三维模型和科研计算：使用 `colab_session` 创建实例、`colab_execute` 执行 WSL 内已有的 Python 文件，使用 `colab_transfer` 传输数据和结果。应由用户项目提供真实三维生成程序及依赖。工作结束必须调用 `colab_session` 的 `stop`；执行超时也需要释放实例。此版本不提供独立三维模型生成服务或 GPU 硬额度上限。
- Cloud 结算与赠金状态通过 `quota_get` 查询；充值及支付需要用户操作。
- 生成任务状态 `queued`、`submitting`、`submitted`、`completed`、`blocked`、`failed`、`cancelled`。提交结果不确定时停止自动重试；恢复时优先检查保存的上游编号。同一 requestId 不得更改请求；取消仅支持尚未提交的任务。Gemini Web Proxy 的视频编号在其进程重启后可能失效。
- `asset_search` 检索统一任务队列的成品，`music_tasks` 读取原有音乐记录。
- MCP 与 REST API 只绑定本机地址，并使用本机访问密钥。CLI 从当前 Windows 用户配置文件读取密钥。禁止将密钥、账号凭据、任务记录和用户资产提交到 Git 或分享给第三方。
