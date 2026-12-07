# 华为巡检云平台工程规范

## 1. 架构与红线路径

- 技术栈：FastAPI + SQLite (WAL) + `python-docx` + React 19 + Vite 8 + Ant Design 6。
- 真实线上数据库位于 `/opt/docker/huawei/data/runtime/app.db`，严禁在 `/opt/docker/huawei/data/app.db` 误建空库或用线上库跑写入测试；自动化测试与浏览器调试必须使用隔离的临时 `DATA_ROOT`。
- `backend/routes/email.py` 必须保留双安全边界：附件路径须通过 `resolve_job_report_path` 校验，收件人须严格为白名单配置的子集（越权返回 `403`）。

## 2. 业务与邮件分发规范

- **TOB 周五周巡检**：每周五自动保留日巡检 `TOB{YYYY-MM-DD}日巡检报告.docx`，并额外生成周一至周五自然日期周巡检 `TOB{YYYY-M.D-M.D}周巡检报告.docx`（跨年为 `TOB{Y1.M.D-Y2.M.D}周巡检报告.docx`，月日不补零），文档大标题同步更新为 `TOB网络设备{range}周巡检报告`，收件人白名单与 TOB 相同。
- **邮件发信分组**：仅网管 1/2/3（NM1 / NM2 / NM3）在收件人集合完全相同时合并为 1 封邮件（多附件）；其余所有报告（TOC、GPRS、TOB 日报/周报、短信、智能网、软交换、5GToB 月报等）均按单份文件各自独立发送 1 封。
- **邮件标题**：统一格式 `{YYYY-MM-DD} {系统简称}巡检报告`（如 `2026-12-04 TOB巡检报告`、`2026-12-04 网管巡检报告`、`2026-09-04 TOB周巡检报告`、`2026-12-04 西藏5GToB月巡检报告`），网管 1/2/3 统称为「网管巡检报告」，禁止拼接“网设备”或“智能网网”等重复字样。
- **邮件正文**：默认模板为 `尊敬的领导，{M}月{D}日设备巡检结果无异常，见附件`（管理员可在后台「内置配置全景」随时在线编辑或恢复默认，支持 `{M}`/`{D}`/`{MM}`/`{DD}`/`{YYYY}`/`{YYYY-MM-DD}` 动态日期占位符，优先取本次巡检报告归档日期、缺失时回退当天）。
- **后台配置权限**：仅管理员可在后台维护 SMTP 发件邮箱/授权码（支持未保存先测通与发测试信）、全局固定抄送人名单、邮件正文模板及 10 大系统白名单；普通用户仅允许在白名单子集内点选收件人，发信与预览时全局抄送人仅可见、不可取消或篡改。

## 3. 前端布局、交互与样式规范

- **流式单栏与紧凑空间**：全站优先 100% 全宽上下流式布局，严禁使用左右分栏挤压表格或表单；采集包上传区保持紧凑横向条带；任务进度指标不得压在主操作按钮上方。
- **减弱动效与浮层安全**：严禁在 `@media (prefers-reduced-motion: reduce)` 中对 `*` 施加 `0.01ms !important`（会导致 Antd 6 浮层测量偏移至视口外）；删除、停用、变更角色等高风险操作统一使用屏幕居中 `modal.confirm({ centered: true })`。
- **表格与向导可读性**：宽表格启用 `tableLayout="fixed"` 精确分配列宽确保零横向溢出与表头不折行，19 位时间戳必须配合 `white-space: nowrap` 完整显示；新建任务第 2 步默认展示「紧凑表格」且支持点击缺失状态直接展开缺失主机。
- **CSS 门禁**：严格遵守 `web/stylelint.config.js`——颜色/圆角/间距/阴影全部使用 `var(--app-*)`，禁止硬编码 Hex、禁止编写 `.ant-*`/`.rc-*` 覆写、禁止 `!important`，选择器特异性不超过 `0,3,0`。
- **静态资源缓存策略**：`backend/static_files.py` 必须对 `index.html` 与 SPA 路由返回 `Cache-Control: no-cache, no-store, must-revalidate`，并对缺失的 `assets/*` 返回真实 `404`（同时兼容 Starlette `0.46.2` 与 `1.9.0`）。

## 4. 测试、验收与上线回退规范

- **单测隔离规范**：非冒烟单测禁止在模块顶层 `import backend.config`（以免干扰 `tests/test_api_smoke.py` 的隔离 `DATA_ROOT` 初始化）；涉及路由、任务、邮件或数据库状态的测试统一放在 `tests/test_api_smoke.py` 内按需延迟导入。
- **构建与端到端验收**：每次前端改动必须通过 `npm run lint && npm run lint:css && npm run build`（0 errors / 0 warnings）；后端必须通过 `pytest -q`；涉及 UI 或交互改动发布前必须在隔离测试环境使用无头 Chromium（`1440×900` + `reducedMotion: 'reduce'`）实点验证，确认零 `console.error`、`pageerror` 与零水平溢出。
- **发布与回退安全**：严禁将 `.env`、`data/`、数据库文件或私有口令脚本提交至公开 GitHub 仓库；构建并切换新容器镜像 `huawei-inspection-backend:<git-sha>`，始终保留原始回退镜像 `huawei-inspection-backend:85c2f25` / `rollback-85c2f25` 与 `scripts/rollback.sh`，上线后核验 `/api/health` 返回 `200 OK`。
