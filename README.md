# CXDT · Codex Desk Tunnel

在一台 Linux 服务器上运行 Codex，从命令行、桌面或浏览器继续同一段对话。设备项目通过原有 SSH 隧道执行命令。每个会话同一时刻只有一个控制端，不同会话可以同时运行。

当前为 **0.1.0 预览版**，基于 [CC Desk Tunnel](https://github.com/sun168567/cc-desk-tunnel) 0.3.31。服务端固定使用 Codex CLI 0.179.0 的 App Server。请使用独立数据目录，保留原 CCDT 部署与历史。旧版 Claude 会话不会自动转换。

## 第一步，在 Linux 服务器安装

在服务器的 SSH 终端运行以下命令。客户端在另一台电脑上安装。

```bash
curl -fsSL https://raw.githubusercontent.com/zgFei12138/cc-desk-tunnel/v0.1.0/deploy/install.sh | sudo bash
```

填写 Windows 能访问的服务器 IPv4 地址或域名。默认用 TCP 8787、自签名证书和随机服务凭据。第一次构建需要几分钟，服务健康检查通过后会显示**服务地址、证书指纹和服务凭据**。请妥善保存这三项，不要公开部署汇总。只向自己的设备或 VPN 开放端口。

- 已经下载源码或[服务端包](https://github.com/zgFei12138/cc-desk-tunnel/releases/tag/v0.1.0)时，在解压目录运行 `sudo bash deploy/install.sh`。需要指定端口时用 `sudo bash deploy/install.sh --host YOUR_HOST --control-port 18787`。已有域名证书或 nginx 反代时用 `sudo bash deploy/install.sh setup`。
- 需要 Linux x64 或 arm64、Docker Engine、Compose v2、BuildKit、Bash、curl、tar、OpenSSL 和 sha256sum。Ubuntu 上缺少组件时会询问是否通过 apt 安装。其他发行版请先装好 Docker 和 Compose。构建需要能访问 GitHub、Docker Hub、Ubuntu 软件源、nodejs.org 和 npm。
- 在线安装使用 `/opt/cxdt`，默认数据目录为 `/srv/cxdt`。中断后可重跑，已有配置会复用。用 `sudo cxdt-server summary` 再看连接信息，`sudo cxdt-server status` 查看状态，`sudo cxdt-server logs` 查看日志。

## 第二步，在 Windows 电脑安装

从 [GitHub 预览版](https://github.com/zgFei12138/cc-desk-tunnel/releases/tag/v0.1.0) 下载 Windows x64 的 `.exe`，双击安装，在开始菜单打开 **Codex Desk Tunnel**。在线安装器约 4.3 MB，安装时会从 GitHub 和 nodejs.org 下载约 300 MB 的 Electron、Node.js、PowerShell 和 OpenSSH 组件并校验 SHA-256。使用完整离线包时无需下载这些组件。两种方式均无需在客户端安装 Codex。

1. 将服务端显示的服务地址、证书指纹和服务凭据填入连接窗口，核对无误后点击连接。
2. 在「设置与账号」中登录 ChatGPT，或设置 OpenAI API 密钥。请勿把 OpenAI 密钥填在服务凭据栏。
3. 打开项目并新建会话。设备上的命令会先显示脚本等待审批。用其他设备接管前，请保持项目电脑的客户端在线。

预览包没有代码签名。请核对发布页的 SHA-256，若 Windows 提示来源未知，请确认文件来源后再决定是否安装。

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

## 打包

- 在 Windows x64 上运行 `npm run setup:desktop`、`npm run prepare:windows:package`、`npm run package:windows`。原生构建会启动客户端进行离线检查。
- 在 Linux 上安装 NSIS 3、unzip 和 curl，运行 `npm run package:windows:cross` 交叉构建。脚本核对组件下载的 SHA-256，产物在 `artifacts/windows/`。加上 `-- --online` 生成在线安装器。交叉构建不会启动 Windows 应用。
- 用 `bash deploy/test-quick.sh` 验证安装和重试流程，使用临时目录和模拟 Docker。

## 预览版边界

- CLI 使用 CXDT 自己的交互界面。Codex 原生 TUI 仅做过独立的顺序恢复验证。
- Claude 专用设置、设备 MCP、浏览器工具、记忆同步、自动更新尚未完成迁移。部分上游文档、测试及内部模块保留原名。请以本页为准，勿运行旧版在线安装脚本。
- 上游版权和许可见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)。本项目独立维护，与 OpenAI 和 Anthropic 无隶属关系。
