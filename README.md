# CXDT · Codex Desk Tunnel

在一台 Linux 服务器上运行 Codex，从命令行、桌面或浏览器继续同一段对话。设备项目通过原有 SSH 隧道执行命令。每个会话同一时刻只有一个控制端，不同会话可以同时运行。

当前为 **0.1.0 预览版**，基于 [CC Desk Tunnel](https://github.com/sun168567/cc-desk-tunnel) 0.3.31。服务端固定使用 Codex CLI 0.179.0 的 App Server。请使用独立数据目录，保留原 CCDT 部署与历史。旧版 Claude 会话不会自动转换。

## 在 Linux 服务器上部署

需要 Docker Engine、Compose v2、Bash、OpenSSL 和可连接 npm、nodejs.org 及 Ubuntu 软件源的网络。将服务端压缩包解到新目录，进入该目录。源码检出也可以直接运行以下命令。

```bash
bash deploy/manage.sh init --host YOUR_HOST
bash deploy/manage.sh build
bash deploy/manage.sh up
bash deploy/manage.sh summary
```

把 YOUR_HOST 换为客户端可访问的主机名或 IP。默认使用自签名证书和 TCP 8787。将地址、指纹和服务凭据保存在安全位置。建议仅对自己的设备或 VPN 开放。不要将部署汇总贴到公开页面。使用受信任证书时，可在初始化时指定 `--mode certificate --cert /path/fullchain.pem --key /path/privkey.pem`。

## 在 Linux x64 项目电脑上使用

客户端压缩包包含 Node.js。设备需要系统 OpenSSH、SFTP 服务程序和 Bash 或 Zsh。在新的解压目录执行以下命令。

```bash
sh cxdt/install.sh
export PATH="$HOME/.local/bin:$PATH"
cxdt login wss://YOUR_HOST:8787/ws --fingerprint 'SHA256_FINGERPRINT'
cxdt account login
cd /path/to/project
cxdt new
```

用部署汇总中的真实地址和证书指纹替换示例。根据提示输入服务凭据。使用受信任证书时省略指纹参数。按 OpenAI 页面提示输入设备码，或改用 `cxdt account api-key` 按提示输入 OpenAI API 密钥。请勿将密钥写在命令行。一个部署共用一个 Codex 账号，适合个人可信设备。

- 在项目目录运行 `cxdt` 续聊。用 `/yes` 和 `/no` 审批，用 `/stop` 中断，用 `/exit` 退出。
- 用 `cxdt sessions --all` 列出会话。交互命令 `cxdt open <ID>` 会接管该会话。原端立即失去控制权，已在运行的任务继续。非交互命令遇到其他端占用时返回错误。
- 让项目电脑保持运行 `cxdt online`，即可在别的设备上请求操作。批准前请核对设备、目录和完整脚本。脚本以电脑当前用户的权限运行，起始目录不限制脚本能访问的文件。设备离线时不会切换到服务器执行。
- 用 `cxdt config web.enabled on` 启用网页入口。建议使用浏览器信任的 HTTPS 证书。打开服务对应的 HTTPS 地址，使用服务凭据登录，可再启用两步验证。用 `cxdt config web.enabled off` 关闭。
- 服务器会话使用各自的工作目录和 Codex 沙箱。设备会话使用经过逐次审批的 cxdt_exec。请保持服务专用 CODEX_HOME 干净，避免启用额外工具、MCP 服务或钩子。不要把本服务当作多租户隔离系统。

启动时请检查服务器日志。缺少 Landlock 时，服务器文件面板会关闭，但服务进程及本地任务仍可能读取服务凭据。请使用独立环境，仅向可信设备开放。

## 开发与验证

使用 Node.js 24，在源码根目录运行。

```bash
npm ci
npm run typecheck
npm run build
npm install --prefix .local/codex @openai/codex@0.179.0
CXDT_CODEX="$PWD/.local/codex/node_modules/.bin/codex" npm run test:codex
```

测试在 Linux 上使用真实 Codex、WebSocket 和 SSH。独立的临时目录和模拟 Responses 服务使测试无需真实账号或付费调用。详见 [验证记录](docs/cxdt-validation.md)。从源码运行客户端可用 `npm run cxdt -- --help`，桌面版可用 `npm run desktop`。直接启动服务端须显式设置 `PROXY_ADAPTER=codex`、服务凭据、TLS 和数据目录。默认开发模式仅模拟对话。

## 预览版边界

- CLI 使用 CXDT 自己的交互界面。Codex 原生 TUI 仅做过独立的顺序恢复验证。
- Claude 专用设置、设备 MCP、浏览器工具、记忆同步、旧版安装器及自动更新尚未完成迁移。部分上游文档、测试及内部模块保留原名。请以本页为准，勿运行旧版在线安装脚本。
- 上游版权和许可见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)。本项目独立维护，与 OpenAI 和 Anthropic 无隶属关系。
