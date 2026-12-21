# CXDT 迁移可行性验证

基线为 CCDT 的 `351a054`。Linux x64、Node.js 24.22.3 下，Codex CLI 0.179.0 和 0.172.0-alpha.2 都通过了[验证脚本](../scripts/cxdt-probe.mjs)。现有隧道可以承载 Codex 发起的 SSH 操作，原生会话可以在不同入口间顺序交接。迁移前最重要的工作是保证每一次写入都指向选中的设备。

上面是第一阶段的底层验证记录。当前 0.1.0 预览已接入 Codex 0.179.0。新增的服务测试覆盖临时 API 密钥的登录退出、会话独占、接管后旧端审批失效、拒绝零写入、批准一次写入、断开后恢复、服务端任务取消，以及命令行流式回复。设备使用 SSH 测试端，模型由本地模拟服务提供。

## 验证了什么

脚本启动真实的 Codex App Server、命令行和交互终端，使用独立的临时 HOME 和 CODEX_HOME。回环地址上的模拟 Responses API 按脚本返回工具调用和文本。测试不需要登录，不会把项目交给在线模型。

| 场景 | 观察结果 |
| --- | --- |
| 显式请求审批的 SSH 命令 | 拒绝后设备端记录 0 次写入。批准后记录 1 次，工具结果包含设备返回的 `device-ok`，服务器同名文件不变 |
| 原生相对路径编辑 | 在分叉会话里批准 `apply_patch` 后，服务器工作目录里的 `marker` 被修改，设备同名文件保持原值 |
| 会话交接 | App Server 退出后，`codex exec resume` 看到之前的回复。交互式 `codex --no-daemon resume` 继承了 CLI 回复。重新启动 App Server 后，原线程包含交互终端的新回复 |
| 同时写入 | 第二个 App Server 恢复同一线程收到 `already has an active writer`。第一个进程取消订阅 500 ms 后再试仍被拒绝。进程退出后可恢复 |
| 其他接口 | 流式文本可还原。会话命名、分叉、运行中追加指令和中断可调用。追加请求返回当前轮次 ID，中断返回 `interrupted`。未测试模型对追加内容的理解 |

SSH 测试使用原项目的 [Tunnel 和 sshConfig](../apps/server/src/tunnel.ts)、回环 WebSocket、HTTP/2 CONNECT、系统 OpenSSH 客户端和临时密钥。设备侧由 [playDevice](../apps/server/test/fixtures/carrier.ts) 和只接受固定测试动作的 ssh2 服务模拟。两个目录在同一台机器上。测试没有覆盖公网 TLS、完整客户端认证、真实 PowerShell 或跨设备网络故障。测试显式请求了命令审批，不能由此推断所有 SSH 命令都会自动弹出审批。

## 初期设计与后续实现

CXDT 的目标是同一会话同时只允许一个端访问。其他端需先接管，不同会话可并行。

- CCDT 的 [openTerminal、attachTerminal 和 controlTerminal](../apps/server/src/server.ts) 已实现运行与终端互斥、终端持有者切换、旧连接输入失效。可沿用同一终端的转交逻辑。
- CCDT 的普通会话支持跨设备操作。[现有服务端测试](../apps/server/test/server.test.ts) 验证了另一台电脑可以答复审批和停止运行。CXDT 已在服务端校验订阅、历史读取、发送、审批、停止等操作的持有者。仅靠 Codex 的进程写锁无法限制指向同一进程的多个前端。
- 建议用会话 ID、连接和接管代次标识访问权。切换持有者时停止向旧端推送，并拒绝旧端延迟到达的输入和审批。网络中断可参考 CCDT 的重连宽限期。切换客户端不改变项目所在的电脑。
- 从图形界面切换到独立原生终端时，先结束当前轮次并释放对应的写进程，再按原线程 ID 恢复。可先按活跃会话隔离进程，避免一次接管打断其他会话。不要将取消订阅成功当作写锁已释放。

## 下一步验收

1. 在真实设备上回归读写、补丁和命令执行，检查审批期间设备断线和路径变化。
2. 用真实 Windows 客户端和在线模型测试中文及带空格的路径、同名文件、修改后回读、执行测试和断线恢复。验证过期审批和跨端接管，确认其他会话不受影响。
3. 在可写的独立 Codex 配置目录中，用官方登录流程验证订阅、额度、登出与服务重启。当前云环境已有配置目录为只读，无法直接启动使用该配置的 App Server。未复制账户凭据。未验证 Claude 历史上下文转换或两个产品的专属功能一一对应。

## 复现

在 Linux 上安装 Node.js 24、OpenSSH 客户端、Python 3、make 和 C++ 编译器。仓库根目录下运行以下命令。测试脚本单独执行，不加入日常 CI。临时目录路径使用不带空格和特殊字符的常规路径。

```sh
npm ci --ignore-scripts
npm rebuild node-pty
npm install --prefix .local/cxdt-tools @openai/codex@0.179.0
CXDT_CODEX="$PWD/.local/cxdt-tools/node_modules/.bin/codex" node --test scripts/cxdt-probe.mjs
```

也可直接使用 PATH 中的 `codex`。交互测试使用 `--no-daemon`，避免依赖用户已有的后台服务和套接字目录。默认后台模式在本次临时目录中遇到套接字目录权限检查失败。

另跑了原仓库四组测试。服务端 51/51，终端及记录 37/37，隧道 25/27。两项隧道测试在 `ssh -G` 解析会话配置时失败。此环境中的 `/etc/ssh/ssh_config` 属于 `nobody`，OpenSSH 拒绝包含它。验证脚本仅用 `ssh -F` 加载针对测试设备生成的配置并严格校验主机密钥。原版会话 SSH 包装脚本需在正式镜像中另验。
