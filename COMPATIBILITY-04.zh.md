# 大肥鱼指挥官 — DSH 0.4.0-rc.1 非官方兼容测试版

版本：0.9.1-dsh04.3

本地二次开发包，基于 MJorgin/dsh-agent-conductor 原版 0.9.0（MIT）。
保留原版权、包名、界面、13 个 CLI 类型和用户数据位置；没有发布到 npm 或冒充官方维护版本。
目标宿主固定为 DeepSeek Harness 0.4.0-rc.1，不承诺其它 alpha、rc、未来版本。

## GitHub 安装

本构建的 GitHub 仓库：https://github.com/Loop-621/dsh-agent-conductor-dsh04

1. 打开 DSH 的 插件 → 添加插件，输入 `https://github.com/Loop-621/dsh-agent-conductor-dsh04`，安装并启用。
2. 或在命令行执行 `dsh plugin --profile desktop add github:Loop-621/dsh-agent-conductor-dsh04`。
3. 安装后不需要保留本地 tgz 文件；仓库根目录本身就是可安装的 DSH bundle。

## Windows 安装

1. 将 `dsh-agent-conductor-0.9.1-dsh04.3.tgz` 保存到固定目录，例如 `D:\AI\DSH-plugins\`。不要解压安装包，不要移动或删除该存档（本地安装依赖可能使用其绝对路径）。
2. 关闭运行中的任务，并备份 DSH 配置、会话与工作区数据。已经卸载旧版的用户无需再次卸载。若插件列表中实际仍有同名已安装包，确认需要替换并备份后先从 UI 卸载。
3. 打开 DSH 0.4.0-rc.1 → 插件 → 已安装 → 添加插件。输入下载文件的实际完整绝对路径，例如：
   `D:\AI\DSH-plugins\dsh-agent-conductor-0.9.1-dsh04.3.tgz`
   若界面有本地文件安装入口，则选择该文件。核对包名、版本和本地来源后安装并启用。
4. 完全退出并重启 DSH。打开“指挥官”，检查原有群和 CLI 连接仍然存在。
5. 如果 UI 未接受本地路径，可用已安装的目标版本 dsh 命令进行安装（先确认 `dsh --version`，实际 profile 按桌面版本配置；不要误装到 Web 的 profile）：

   ```powershell
   dsh --version
   dsh plugin --profile desktop add "D:\AI\DSH-plugins\dsh-agent-conductor-0.9.1-dsh04.3.tgz"
   ```

   如果没有 dsh 命令或界面报错，请提供报错或诊断日志再排查，不需要改用 API Key。不要使用跳过版本检查的参数。

## 兼容修改点

- 精确声明宿主版本，避免仅靠宽泛版本范围进入未验证的宿主。
- Cordis 关联服务注入改用 `connection:authentication`（旧 API 使用点号）。保留连接 admission、owner 校验和 Web 路由鉴权。
- 工作区改为从 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 得到主目录，拒绝缺失或无效目录，防止错误工作路径。
- 新版工具注册不再接受旧式 `register(tool, {when})` 第二参数。通过动态 ToolRegistry inclusion 实现按 Agent 的可见性，有执行时权限复核。主管委派/审核、分段审校等功能不会因第二参数被忽略而全局开放。
- 不修改或读取外部软件登录凭据，不跳过权限审批，不增加任何计费调用，不引入新的网络服务。

## 04.3 WorkBuddy 文件编辑授权与模型配置

- 保留 04.2 的 Codex 修复与所有原存储位置、连接、Bot 和群资料。不修改登录凭据、不新增计费 API。
- 群详情 → 设置 → WorkBuddy 本群编辑授权：默认关闭。只可为本群指定 WorkBuddy 成员开启；不继承至私聊、其他群、其他 CLI、常规派遣、关联外部工作区或目录联接。更换关联工作区、Bot 连接或连接可执行文件时清除相关授权。执行中须结束本轮才可调整。
- 授权后只在指挥官自动创建的独立会话目录启动 CodeBuddy，传入用户已测试的 `-p --permission-mode acceptEdits`。这是 CLI 的编辑授权模式，不是操作系统级文件隔离。既有 CLI 配置、信任目录及 deny/ask 规则依然有效；不增加 `-y` 或 Bash/PowerShell 放行，也不自动同步 DSH 输入框权限。只读任务应关闭该新增授权。不要在重要文件目录内试验。
- WorkBuddy 支持连接的默认模型和 Bot 的独立模型，显式调用 `--model <ID>`；Codex 继续支持 `-m <ID>`。两者保留空值跟随 CLI 默认，并在编辑 Bot 时显示最终配置值。请从各自本机 /model 选取准确 ID，不自动猜测账号可用模型，也不自动换模型或计费渠道。
- 成功的 Codex/WorkBuddy CLI Bot 回复会附加来自调度器的调用模型参数；Codex 在能识别 CLI 启动头时另列启动模型名称，WorkBuddy 目前保持文本输出，实际模型未取得时明确标注未取得，不把模型自报或传入参数当成实际服务端模型。未实现实时模型列表发现、服务端计费核验或任意工具授权。
- 测试：JavaScript 209/209（包括新增授权范围、模型参数、回显和界面回归测试），Python 24/24。模拟进程和客户端测试通过；真实 Windows、CodeBuddy 及 Codex 运行仍需升级后验证。

## 04.2 修复 Codex 私聊和无关联项目的群聊
- 原因：Codex 0.180.0 在指挥官自动创建的非 Git 仓库会话目录中执行 `codex exec` 时要求 Git 仓库检查。
- 自动生成的 `conductor-room-work/session-UUID` 实体目录内，Codex CLI Bot 调用增加 `--skip-git-repo-check`。符号链接/目录联接、其他路径、显式关联工作区以及普通派遣工具不自动使用该参数。
- 保留原有 stdin 关闭处理、模型选择、登录配置、Bot 数据、任务时限和原有 Codex 权限配置；不使用绕过沙箱或审批的参数。
- 本次 JavaScript 全套 204/204 通过（含 2 个新增回归测试），Python 24/24 通过。新增测试覆盖参数、工作目录、其他 CLI/常规派遣不受影响以及目录联接拒绝。
- OpenCode 免费额度耗尽由服务端决定，本次不增加付费来源、不自动切换模型。
- 升级前备份 `%USERPROFILE%\.dsh`（若设置 DSH_HOME 则备份实际目录）。同包名和原数据目录不变。优先在插件界面直接升级/本地覆盖；若不支持，请先确认备份，再按下方原安装方式替换。不要删除用户数据或重建 Bot。
- 尚未在用户 Windows 上执行真实推理；安装后重新发送原失败的 Codex 私聊测试。

## 04.1 历史验证（兼容版本）

- 原版 JavaScript：200/200 通过。
- 修改后 JavaScript：202/202 通过（含新增 2 个兼容回归测试）。
- 原版 Python Skill：24/24 通过。
- 使用官方 npm `@deepseek-ai/dsh@0.4.0-rc.1` 安装并启动独立 Web profile 成功。
- 本地 HTTP：未认证访问指挥官状态返回 401；宿主正常 owner 授权后状态、Bot/CLI 列表、模型目录、资源接口均返回 200。
- 模拟 CLI 测试：使用本地已存在的 Node 可执行文件作为无害探测占位（没有发起 Codex 推理），创建连接、检测可执行文件、创建 CLI Bot、列表持久化全部通过。
- 保持原客户端源码；网页客户端测试由原测试套件通过。当前容器 Chromium 执行文件缺失，未能完成真实浏览器画面交互。
- 本地测试无用户账户、真实模型请求或付费 API 调用。Windows 桌面、真实 Codex/WorkBuddy 账号、多软件交叉讨论以及 0.4.0-rc.1 之外的版本仍需实际验证。测试用的 Node 占位连接未随包交付。

## 首次测试建议

使用测试文件夹、只读任务和你已登录的 CLI；先检测真实 executable，再发一句简短的无文件修改任务。各 CLI 仍独立处理账号、订阅额度和权限。本版尚未实现统一硬预算、自动额度路由或 WorkBuddy 国内/国际版独立认证配置。

源码： https://github.com/MJorgin/dsh-agent-conductor
宿主升级指南： https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.4.0-rc.1/docs/upgrade-guide
