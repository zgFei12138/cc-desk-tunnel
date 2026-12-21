cxdt：在自己的终端里使用 Codex Desk Tunnel 服务端上的原版 Codex，与图形客户端共用会话。

安装
  Windows：在这个文件夹里运行  powershell -ExecutionPolicy Bypass -File install.ps1
  macOS、Linux：在这个文件夹里运行  ./install.sh
  不安装也可以直接运行这里的 cxdt.cmd（Windows）或 bin/cxdt。

开始
  cxdt login          登录服务端（地址和证书指纹默认取自图形客户端）
  cxdt account login  登录 ChatGPT，也可以用 cxdt account api-key
  cd 你的项目目录
  cxdt                接着这个项目最近的会话；没有就新建
  cxdt -r             从这个项目的会话里选一个
  cxdt --help         全部命令

cxdt 的版本须与服务端相同。预览版请手动安装配套版本。
卸载：删除安装目录（Windows 为 %LOCALAPPDATA%\Programs\cxdt，并从用户 PATH 去掉它；
macOS、Linux 为 ~/.local/share/cxdt 与 ~/.local/bin/cxdt，以及 shell 配置文件里标着 # cxdt 的一行）。设置与保存的登录在 %APPDATA%\cxdt（Windows）、
~/Library/Application Support/cxdt（macOS）或 ~/.config/cxdt（Linux）。

----------------------------------------------------------------------------------------------------

cxdt: the original Codex on a Codex Desk Tunnel server, in your own terminal, sharing sessions with the
desktop client.

Install
  Windows: in this folder, run  powershell -ExecutionPolicy Bypass -File install.ps1
  macOS, Linux: in this folder, run  ./install.sh
  You can also run cxdt.cmd (Windows) or bin/cxdt from here without installing.

Get started
  cxdt login          Sign in to the server (address and certificate fingerprint default to the desktop client's)
  cxdt account login  Sign in with ChatGPT or use cxdt account api-key
  cd your-project
  cxdt                Continue this project's latest session, or start one
  cxdt -r             Pick one of this project's sessions
  cxdt --help         All commands

cxdt must be the same version as the server. Install matching preview packages manually.
Uninstall: delete the install folder (on Windows %LOCALAPPDATA%\Programs\cxdt, and remove it from the user PATH;
on macOS and Linux ~/.local/share/cxdt and ~/.local/bin/cxdt, and the line marked # cxdt in the shell's
configuration file). Settings and saved sign-ins are in %APPDATA%\cxdt (Windows),
~/Library/Application Support/cxdt (macOS) or ~/.config/cxdt (Linux).
