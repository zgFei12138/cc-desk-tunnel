# CXDT 变更记录

## 0.1.0

首个 Codex Desk Tunnel 预览版，基于 CC Desk Tunnel 0.3.31。

### 新增功能

- 通过 Codex App Server 对话、恢复会话、查看模型并处理审批。
- 同一会话只允许一个控制端。接管后旧端不能继续发送消息或审批。
- 设备项目通过 SSH 执行已批准的脚本。设备离线时停止执行。

### 升级说明

- 使用独立数据目录和账号。暂不导入 Claude 历史。
- 上游版本记录见 [CCDT 历史](docs/ccdt-history.md)。
