# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 1.5.0 — 2026-12-18

- **实时模型目录校准**：新增 `live-catalog.js`，向 opencode Go（`https://opencode.ai/zen/go/v1/models`）与 DeepSeek 官方（`https://api.deepseek.com/models`）查询实时模型目录，并叠加到内置 `pi-ai` 目录上。实测 opencode Go 的 `deepseek-v4.1-flash` 已指向 **DeepSeek V4.1 Flash 1214**（`deepseek/deepseek-v4.1-flash-1214`，2026-12-14 更新），而 DSH 0.3.0-rc.3 内置目录仍显示 1017；多款模型（MiMo、MiniMax、Qwen、Kimi、LongCat、Step、Muse 等）也已换名 / 新增 / 下线，现在页面按供应商实时目录显示最新名称。
- 已装但供应商已下架的模型标为「已离线」（仍可屏蔽 / 恢复）；供应商新增但内置目录不支持的模型以只读「未内置」行展示，不会进入 `models` 白名单，也不可设为默认。
- 请求 10 分钟缓存、失败 60 秒退避，超时 12 秒；无凭据、网络失败或上游异常时自动回退内置目录并给出提示，模型页刷新按钮与 `?live=1` 强制刷新。
- `hidden.js` 在写 `models` 白名单时保留已有条目的自定义字段（如模型显示名）；仅在无自定义条目且恰为裸 ID 全集时才删除 `models` 键。
- 新增 `test/`（`npm test`）：实时目录归一化 / 合并 / 缓存、屏蔽逻辑、`/models` 与 `/hidden` 路由集成测试，共 12 项。

## 1.4.2 — 2026-12-16

- 适配 DSH 0.3：移除对新版已改签名的 `connection.admit` 的直接调用，改为 WebServer 路由 `auth: 'required'` 统一鉴权；移除失效的 `rejectionFor`/`structuralRejection` 死代码。
- 修复 DSH 0.3 下 `/api/model-manager/*` 返回 503 的问题。

## 1.4.1 — 2026-10-29

- 修复：额度网格只显示有积分/钱包账户的供应商，导致纯计划计量的 `opencode-go` 整张卡片不出现（补 `hasPlan()` 判定）。
- 优化：计划额度卡片头部改为展示**最紧的一档**窗口（滚动 / 本周 / 本月取最小剩余），其余窗口在下方逐条列出，避免与头部重复。
- 移除调试路由 `/debug-scan`、`/debug-fresh`。

## 1.4.0 — 2026-10-29

- **用量统计改为真实计量**：直接解析会话日志 `~/.dsh/sessions/**/session.v4.jsonl.zstd`（Node 内置 zstd），取 `assistant/message.usage` 与 `message.source.{provider,model}`，覆盖 API 直连供应商（如 `opencode-go`），不再是估算或渠道账本口径。
- 新增增量缓存（按 `mtime + size`）：首次扫描 3–4 秒，之后刷新 30–60 毫秒；会话写入中的最近 2 个文件始终重扫。
- **新增 opencode Go 计划额度**：滚动窗口 / 本周 / 本月剩余百分比与重置时间，来自官方用量接口（按 API key 计量）。
- 用量视图新增「会话日志全文：N 个会话 · M 次请求」来源说明。

## 1.3.0 — 2026-10-28

- WorkBuddy 双版本治理：模型打「国际版 / 国内版 / 共用」标签，详情页按版本分组，可整组屏蔽。
- 修复国际版屏蔽不生效的观感问题（屏蔽链路本身正常，问题在未实际执行屏蔽）。

## 1.2.0 — 2026-10-27

- 用量统计：小时 / 日 / 周 / 半月 / 月五档粒度。
- 模型屏蔽：眼睛按钮逐模型开关，支持「全部恢复 / 全部屏蔽 / 显示已屏蔽」。

## 1.1.0 — 2026-10-26

- 新增「额度与消耗」视图：剩余积分、套餐明细、DeepSeek 钱包、今日与 7 日消耗、逐模型消耗速度（加权÷日）。

## 1.0.0 — 2026-10-24

- 首个版本：侧栏「模型管理」入口，按供应商分组查看模型、搜索筛选、一键设为默认。
