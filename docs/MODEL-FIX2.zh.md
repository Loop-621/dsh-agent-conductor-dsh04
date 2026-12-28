# 04.5-model-fix2 交叉验收修订说明（2026-12-28）
基线：用户提供的 model-fix1。此包仅为源码复审包，未修改运行中的插件、用户配置或 GitHub。package.json 版本保持 0.9.1-dsh04.5；通过实机验收后再决定正式版本号。

## 修复
- 费用：区分历史 unknown/自动与明确选择 unknown。按模型保存显式标记；已确认的费用优先于 OpenCode 特定 provider-qualified -free 名称提示。UI 与后端执行一致的判定函数，并有前后端一致性测试（浏览器脚本加载机制不同，纯函数为同一逻辑的两处实现）。名称提示不是实际账单；保留旧 free-only 对此类提示的兼容策略，若希望严格仅已确认免费，应手动确认并另设策略。
- 模型：保存配置模型及配置来源（Bot 覆盖、连接默认、CLI 默认），直接从生成的 argv 记录请求模型（表示请求参数；进程启动失败不代表发生实际调用），从 Codex stderr 启动首部提取 startupModel，标记与请求不一致；不把 stdout/成员自报作为服务端证据。
- 回执：在进程结算前填入模型信息，持久化到 CLI 战报，旧记录没有新字段也能读；群派工 execution 原有透传链路保留。群任务明细与战报抽屉展示模型与费用分类。
- Windows：符号链接测试仅在 Windows EPERM/EACCES 时记录未验证链接分支并继续验证常规目录；不提升权限。Python CLI 输出无法编码字符时采用 backslashreplace，避免吞掉整个结果。
- 测试：新增 4 个 JS 用例（费用边界、UI 后端一致性、连接保存、历史重载），扩展现有 Codex 启动测试与 symlink 测试；新增 1 个 Python GBK 回归用例。

## 本地结果
Linux / Node v24.24.0 / Python 3.12.16：JS 225/225，Python 25/25；真实 Windows、DSH 宿主安装及真实外部 CLI 模型调用未测。测试不调用额外付费 API。

## 保留问题与下一步
- Antigravity、WorkBuddy、OpenCode、Gemini 尚无经可靠样本验证的启动模型解析器；actualModel、实际 token 和费用无服务端数据仍为 null。DeepSeek 原生模型元数据采集、动态模型枚举及 Antigravity 名称解析留待后续阶段。
- free-only 仍是群调度规则，不扩大至直接提及、私聊或独立 dispatch/Python 动态入口；这些路径不能视为已具备统一费用控制。名称后缀可能不代表实际免费状态。
- Windows 无符号链接权限时该分支未验证，而非全功能通过；Python 输出编码修复使用 GBK 子进程模拟，仍需 Windows 真实管道验证。
- 群聊独立执行含审批权限与 Opus 配额限制不属于本次代码修复，不应关闭审批解决。
- 待复核：新旧连接保存/重载、真实窗口费用下拉栏和战报展示、请求/启动不同模型、Windows 两套测试。先不安装、不发布。
