# 04.5-model-fix4 定向修订

## 基线
以 model-fix3 ZIP 为基线，仅修改 index.js 的 parseStartupModel 与 tests/conductor-output.test.mjs；新增本文档。未修改现有费用逻辑、审批、工作区、UI 或安装版本。

## P0-3：启动报告来源边界
- 不再 trim 每行，也不再 findIndex 搜索早期日志。版本化头只能从 stderr 第一行直接开始，或者紧跟唯一已知的完整提示行 `Reading additional input from stdin.`。任何未知前缀（空白、警告、错误、其它 CLI、回放、重复提示、缩进等）拒绝采集。
- 仍要求完整版本号、两条完整分隔线、换行结束、前20行和实际4000字符读取上限。块中只能有已知且不缩进的字段，拒绝未知键、控制字符、重复键以及冒号前空白（包含 model :、MODEL :、model name: 等歧义输入）。LF/CRLF、已知 stdin 提示、版本后缀及构建号保持支持。
- 有效完整头后的日志不会篡改已采集的启动报告。无可靠格式时 startupModel=null，保留 requested_unverified 或 cli_default_unverified，不误报 mismatch。
- 这仍是本地 CLI 文本报告，并非服务端可信签名；如果程序从第一行就输出一段完全符合格式的伪造头，单凭文本不能认证真伪。未知真实版本/字段格式宁可回退未知，实际服务端模型继续 null。未进行真实外部模型调用。

## 测试
新增3项 JS（含多个正反例子场景）：任意错误/告警/其它 CLI/缩进/重复提示前缀及畸形模型字段、4000字符精确边界、进程成功或失败时保存真实回执与持久化文件一致。
Linux Node v24.24.0：235/235；Python 3.12.16：25/25；合计260项，全部通过。测试使用模拟子进程，无付费调用。
Windows 实机、DSH宿主、Node最低版本、Windows symlink分支以及真实输出协议仍待验证。先做一次针对本变更的复审，不重复所有已关闭的费用专项；复审通过后再进入动态模型目录阶段。
