# 04.7 模型管理专项候选版

基线：已验收的 0.9.1-dsh04.6 源码 ZIP，SHA-256 d6d21f57da5c400c5c69bf5f6fb2d32f57055a686a3c76bce050f6e37775f514。
仍为非官方 DSH 0.4.0-rc.1 兼容版本。未修改现有本机安装、用户数据、工作区、授权或 GitHub。

## 如何使用
1. CLI 连接 → 对应连接卡片 → 模型管理。支持原有可传模型参数的 Codex、Antigravity、OpenCode、Gemini CLI、WorkBuddy。
2. 自动目录支持 Codex、Antigravity、OpenCode。可刷新，连接/执行器粒度缓存沿用04.6；失败保持可用的旧显示并标为未验证。自动目录是 CLI 报告，不是账号权限认证。
3. 在模型列表点击编辑模型，或手动输入从 CLI 获取的模型 ID（OpenCode 要求 provider/model），填写可选显示名称和费用类型，保存。保存后的模型可在连接或 Bot 下拉框选择，无须更换默认模型来设置各自费用。
4. WorkBuddy 国内、国际版分别创建/使用现有独立连接，按实际 CLI 已知 ID 登记。未实现这两版自动目录，未做登录或权限变动。
5. 模型登记与费用按 connectionId 保存。执行器路径变化清空该连接的登记与费用；原 Bot 的配置仍保留为未验证。正在使用的模型不可移除登记；移除非绑定登记仅去除手动选择记录，不删除已确认的历史费用覆盖（可再次登记后设自动）。每连接最多100条手动登记和100条费用记录。
6. 模型下拉栏明确使用「费用未知」区分未获费用分类与模型目录。用户确认费用不代表自动扣费监控，仍不改变04.6的派工策略边界。

## 实现与依据
- Codex：使用现有指定的 CLI 可执行文件，启动 app-server --listen stdio://。仅发送 initialize、initialized 与 model/list，读取 model 字段作为调用ID，displayName作为显示名称，过滤 hidden。分页、重复 cursor、错误、超时、输出上限与进程结束均有控制。没有 thread/start、turn/start、登录、配置改写或额外付费推理请求。真实 CLI 可能自行访问其服务或缓存。官方协议参考：https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md ；目录不等于 entitlement 的说明：https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server 。
- Antigravity：基于既有真实 agy 1.5.32 双空格输出样本保留显示名，折叠推理强度后缀，跳过明确进度诊断。未声称兼容所有未来格式；其它文本行仍沿用旧解析规则。
- UI：连接卡片入口、独立管理弹窗、按模型保存、绑定提示、缓存时间、明确费用文字、对话框滚动、英文词条。
- 旧的 Codex 启动报告 Unicode 校验、实际模型证据、原权鉴及群调度未被主动改写。

## 自测与发布边界
Linux / Node v24.24.0 / Python 3.12.16：244 JavaScript + 25 Python = 269 项全通过。新增7个测试：Antigravity 诊断；Codex RPC 分页和缓存、错误和超时、真实本地模拟子进程；模型管理持久化/费用兼容；UI 操作路径。既有模型发现部分测试更新预期（Codex 新能力和真实友好名称），其它原断言保留。
本地模拟并非真实 Codex 服务。待 Windows DSH 实际安装、已登录 Codex app-server 目录调用、Antigravity 刷新、WorkBuddy 手工登记及 Bot 下拉选择验证。真实服务端实际模型、实时 Token/价格/订阅余量和 WorkBuddy 自动适配、DeepSeek 原生元数据仍不在本轮交付范围。先做一次独立专项验收，再考虑替换04.6。
