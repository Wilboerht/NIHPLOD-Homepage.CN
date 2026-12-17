# 管理端 UI 规范

## Modal

- 统一使用 `src/components/ui/Modal.tsx`，禁止页面自建 Portal。
- 所有弹窗必须有 `title`（无标题时提供 `ariaLabel`）。
- 表单类弹窗的操作按钮放在 `footer`，移动端固定在滚动区外并包含安全区（sheet 详情抽屉见下方「详情抽屉与 URL」）。
- 长表单/批量导入使用 `mobileFullScreen`，手机端全屏显示。
- 需要确认关闭的表单传 `closeGuard`，保存中禁止关闭。
- 一次性密钥/密码：禁止遮罩、Esc、X 关闭，必须显式确认已保存。
- 嵌套弹窗由 Modal 统一处理：下层 `inert + aria-hidden`，仅顶层 `aria-modal`。
- 管理端视觉（`.admin-theme`）对齐 shadcn：`ring-1` 描边、无边框头部、full-bleed 底部操作区（`bg-surface-subtle`）、右上角 ghost 关闭按钮；C 端保持原样。
- 长内容详情抽屉（如用户详情）使用 `drawerStyle="sheet"`：对齐 Co-data Sheet，右侧 980px 上限、透明内容区 + 12px 间距的独立悬浮卡片；桌面端主内容与 360px 侧栏卡片分栏独立滚动，移动端整页滚动；操作入口放在侧栏操作卡，不使用 footer。

## 字号与控件高度

- 桌面端基线对齐 Co-data / shadcn：管理端统一 Geist + Tailwind 标准字号；正文与控件 14px，页面标题 24px，卡片标题 16px，卡片描述与正文说明 14px，辅助信息 12px。管理端禁止 `text-2xs` 与任意字号。
- 标准控件高度统一为 32px：`Input` / `Select` / `DatePicker` / 工具栏 `Button` / `SegmentedControl` / `AdminHubTabs` / `Pagination` / `IconButton`。`Button lg` 为 36px，`Button sm` 在管理端保持 32px。
- `Textarea` 最小高度 64px；表格表头 40px、单元格 44px；紧凑表格表头 36px、行高 40px。
- 侧栏桌面菜单 32px，移动端保持 44px 触控高度；移动端输入框字号保持 16px 防止 iOS 缩放。
- 认证页（`admin-login` / TOTP 恢复）使用 `.admin-auth` 例外：输入框与主按钮保持 40px。
- 登录页视觉：品牌 logo +「SSO」锁定标识置于白卡上方，页面底色使用 `surface-page`，卡片使用 `surface` + `shadow-hairline`；不在登录页暴露「控制中台」等后台称谓，也不放置其他项目的登录入口。
- 仪表盘 KPI 使用单个 `PanelCard` 内的紧凑指标条：桌面三列分隔、移动端单列，数值 24px；待处理汇总只由上方业务待办队列呈现，不再额外放置「待处理」汇总卡。
- 上述尺寸通过 `.admin-theme` 的 CSS 变量控制，C 端继续使用组件 fallback，不受影响。

## 表单

- 使用共享 `Input` / `Select` / `Textarea` / `DatePicker`，通过 `label`、`hint`、`error` 渲染辅助信息。
- 分区使用 `FormSection`，底部操作使用 `FormActions`。
- `<form>` 加 `noValidate`，由 Zod 校验；校验失败调用 `focusFirstInvalid`。
- 表单脏值时接入 `useUnsavedChanges`，使用 `confirmClose` 作为 Modal 的 `closeGuard`。
- 桌面端首字段用 `data-autofocus`；触屏设备由 Modal 自动跳过，避免弹出键盘。

## 列表与响应式

- 桌面表格容器使用 `hidden md:block`。
- 表格列表的移动端卡片优先使用 `DataTable` 的 `mobileCard`；非表格的移动端卡片列表直接使用 `PanelCard` + 标准卡片布局。
- 移动端操作触控区不小于 44px；禁止仅 hover 可见的关键操作。
- 分页统一使用 `Pagination`，移动端自动切换紧凑模式。
- 弹窗内表格使用横向滚动，避免在 Modal 内再嵌套纵向滚动区。

## 共享组件使用约定

### 页面骨架

- 页面根容器统一使用 `PageStack`（`flex flex-col gap-6`），禁止再写 `space-y-*` / `gap-5` 等页级节奏。
- 区块标题统一使用 `SectionHeading`：页面级分区 16px，弹窗/仪表盘子区块 14px；禁止用 12px 作为内容区块标题。
- 新建页面必须同时使用 `PageHeader` + `PageStack`；认证页是唯一例外。

### Alert

- 页面/区块级提示统一使用 `Alert`（`tone` + `density` + `title/icon/action`），禁止手写 `border-status-*-line + bg-status-*-soft` 提示条。
- 警告/错误默认 `role="alert"`；信息/成功默认 `role="status"`。
- 需要保留原布局时使用 `bodyClassName`（如 `space-y-1`、`flex items-center gap-2`），不要再加一层手写容器。

### StatusBadge

- 状态文案与颜色统一由 `src/lib/admin-status.ts` 维护；页面使用 `<StatusBadge domain="..." status="..." />`，禁止再维护 `STATUS_META / STATUS_BADGES / statusConfig` 颜色映射。
- 同状态不同业务叫法可传 `label` 覆盖文案，但颜色必须来自注册表。
- `Badge` 只用于非状态标签；状态一律用 `StatusBadge`。

### DescriptionList

- 标签 + 值的详情信息统一使用 `DescriptionList` + `DescriptionItem`（支持 1–4 列、compact、mono）。
- 禁止再手写 `rounded-control bg-surface-muted p-*` + `<p>label</p><p>value</p>` 的字段块。
- 横向 key-value 行（如“用户 ID：xxx”右对齐）可保留 `flex justify-between`，但同一页面内必须一致。

### Skeletons

- 加载态统一使用 `PageSkeleton / StatsSkeleton / CardListSkeleton / DetailSkeleton / SheetDetailSkeleton`，底层是 `Skeleton`；表格行骨架由 `DataTable` 内部渲染。
- `SheetDetailSkeleton` 用于 `drawerStyle="sheet"` 详情的首屏加载（标题条 + 摘要块 + 主内容块，对齐 Co-data 达人详情）；子分区各自加载时使用同一套 `Skeleton`（不覆盖底色/圆角），并带 `aria-busy`。
- 禁止页面手写 `animate-pulse` 骨架；表格列表由 `DataTable` 自动渲染行骨架。

### TableCheckbox / StaticTable

- 表格批量勾选统一使用 `TableCheckbox`；表单勾选使用 `Checkbox`。
- 只读静态表格（弹窗/详情/预览）使用 `StaticTable`；需要分页/排序/空态/移动端卡片的列表仍使用 `DataTable`。
- 禁止在页面中直接写 `<table>`。

### FormField

- 原生 `Input/Select/Textarea/DatePicker` 优先使用内置 `label/hint/error`。
- 单选卡片组、自定义 textarea、标签组等组合控件使用 `FormField` 包裹，避免手写 label 与控件失联。

### PanelCard

- 页面级/区块级描边卡片统一使用 `PanelCard`，禁止新增 `rounded-card border border-line bg-white` 手写容器。
- 内边距：`padding="sm"`（工具栏/紧凑区块）、`md`（默认）、`lg`（长表单/设置区块）、`none`（表格或全幅内容）。
- 消息型卡片使用 `tone="danger|warning|success|info|muted"`，不要再手写状态描边和底色。
- 标题用 `title`、说明用 `description`、右侧操作用 `action`；表格卡片用 `padding="none"` 并保留自定义表头。
- 仅以下场景允许保留自定义卡片：登录页、可点击卡片、文件夹 chips、看板列/卡片、弹窗内微卡片、向导步骤卡。

### SegmentedControl

- 列表筛选、视图切换、域内工作区切换统一使用 `SegmentedControl`，禁止手写 `aria-pressed` 胶囊组。
- 视觉与 `AdminHubTabs` 对齐（灰底容器 + 白色选中胶囊）；计数通过 `count` 传入。
- 真实 tablist（需要键盘方向键与 tabpanel 语义）仍使用 `role="tablist"` 实现（如用户详情分区）。

### ListToolbar / MultiSelect / ColumnVisibility

- 列表筛选区优先使用 `ListToolbar`：搜索 + 主筛选 + 高级筛选 + 右侧操作。
- 多选筛选使用 `MultiSelect`（搜索、全选、清除、计数）；长列表单选使用 `SearchableSelect`。
- 筛选条件必须由工具栏控件本身反映当前值，禁止再额外渲染「当前筛选」摘要造成重复展示。
- 不要额外放「清除筛选 / 重置筛选」按钮：搜索框自带清空，`Select` / `SegmentedControl` 都有「全部」项；仅 `audit-logs` 这类含隐藏高级筛选的场景可保留。`DataTable` 筛选空态内的清除入口属于上下文操作，不受此限。
- 列显隐使用 `ColumnVisibility` + `usePersistentColumns`，名称/主键列必须锁定。
- 行内状态编辑使用 `InlineSelect`：仅低/中风险字段；高风险继续走 TOTP 与确认弹窗。

### C 端隔离

- Radix/Recharts 只能出现在管理端组件与 `src/components/admin/*`；禁止 C 端 import。
- 共享原语（Button/Input/Checkbox 等）的视觉差异必须通过 CSS 变量与 `.admin-theme` 作用域实现，fallback 保持 C 端现状。
- 新增管理端依赖后运行 `npm run check:c-end-isolation`；任何 C 端引用都会使 CI 失败。

### AdminSearchInput

- 所有列表搜索框统一使用 `AdminSearchInput`，禁止页面手写 Search 图标 + Input + 清空按钮。
- 已生效值以 URL 参数为准；`onCommit` 里写 URL 并使用 `router.replace`，写入时自动回到第 1 页。
- 仅自动补全（地点、用户选择）可保留自定义输入框。

### ErrorState / InlineError

- 页面或列表加载失败使用 `ErrorState`（卡片 + 重试）。
- 页面顶部、表单区块、局部的错误提示使用 `InlineError`（`role="alert"` 错误条）。
- 表格 cell 内状态文字、字段校验错误保持原样，不强制替换。

### 错误处理与数据加载

- 预期错误（接口/网络/校验）必须走页面内联：列表使用 `DataTable error/onRetry` 或 `ErrorState`，局部使用 `InlineError`，异步操作结果才使用 Toast；禁止用 Toast 代替加载失败态，也禁止把错误吞成 boolean。
- 管理端列表统一使用 `useAdminListQuery` + `useListQuery`：自动处理竞态/abort/loading/error/重试，页面只维护 URL 筛选参数与展示。刷新失败保留上一次数据，由 `DataTable` 顶部错误条提示；非列表请求（详情/下拉/操作）可继续使用 `useLatestRequest`。
- 轮询或后台静默刷新使用 `refresh({ silent: true })`（不切换 loading、失败不覆盖 error）；强制绕过缓存等一次性参数使用 `refresh({ query: { refresh: "1" } })`。
- 渲染期未捕获异常由 `src/app/(admin)/admin/error.tsx` + `AdminErrorView` 统一兜底：展示并可复制错误编号，主操作调用 `retry()`，保留“刷新页面”兜底，开发环境展示 message/stack，并通过 `POST /api/admin/client-errors` 上报脱敏后的结构化日志。禁止页面自行实现错误边界。
- chunk 加载失败统一使用 `@/lib/chunk-error`（`isChunkLoadError` / `reloadOnceForChunkError`）：30 秒冷却内自动整页刷新一次。Next 16 路由错误组件统一使用 `retry()`，不要只依赖 `reset()`。
- 多区块页面（子站概览、仪表盘、对账中心等）按区块独立取数与重试，单区失败不得隐藏其他正常数据。
- 列表接口返回异常结构时页面必须降级（如 `Array.isArray` 兜底空数组），不得让渲染异常触发整页错误边界。
- 列表页、高风险页面必须覆盖正常加载、空态、错误态与重试用例。

### Spinner

- 加载指示统一使用 `Spinner`，禁止再手写 `animate-spin rounded-full border-*`。
- 页面级加载用 `size="lg"` 并传入 `label`；按钮内加载继续使用 `Button loading`。

## 仪表盘信息层级

- 仪表盘按「概览 / 洞察 / 治理」三个视图组织（`/admin?tab=insights|governance`，默认概览）：概览只保留系统告警、业务待办、KPI 与近 7 日趋势，保证 1080p 一屏可见；分布与年度日历放在「洞察」，Owner 治理、安全监控与最近留言/SSO 放在「治理」。
- 顺序固定为「系统告警 → 业务待办 → KPI 指标 → 近 7 日趋势 → Owner 治理/安全监控 → 最近留言/SSO」，行动优先于展示；次要模块首屏展示摘要，完整内容点击弹窗查看。
- 系统异常同时使用页头 `SystemAlertIndicator` 与首屏 `SystemAlertsPanel`：前者用于全站常驻入口，后者在仪表盘展示逐项明细；不要混进业务待办。两者必须通过 `@/lib/system-alerts` 的 `buildSystemAlerts` 共用同一告警模型，禁止各页自行拼装。
- 系统告警按处理权限显示：注销失败需 `users:read` + `users:security:write`（与注销队列页面一致），Webhook 需 `webhooks:read`，定时任务需 `cron:read`（计数为近 24 小时失败运行次数），邮件同步需 `email:read`（同一邮箱连续失败 3 次或持续失败 15 分钟后触发，单次失败仅在账号详情展示），审批临期需 `approvals:review`。
- 「告警历史」(`/admin/alerts`) 默认展示「告警事件」（系统告警触发/恢复时间线，来自 `SystemAlertEvent`），第二标签「通知流水」展示企业微信通知发送审计（`GET /api/admin/alerts`，支持类型/投递状态/日期范围筛选）。两者概念不同，空态与文案必须区分；通知 `lines` 仅对具备 `audit:sensitive:read` 的管理员展示，无权限时显示隐藏提示。
- 业务待办与系统告警各使用一张 `PanelCard`，内部用 `gap-px` 网格分隔线平铺，不再套小卡片；移动端单列，桌面端按队列数量自适应列数。按权限裁剪，只显示有积压的队列，并展示「最老 X 天」；积压 ≥24h 转琥珀色、≥72h 转红色；全部为 0 时不渲染待办队列，完成态由页头文案承担，不再额外放汇总卡。
- 消费补录是用户站外消费申报/同步，仅代表会员运营数据，不是站内营收；金额文案使用「申报 ¥N」。
- 站内没有订单/支付，产品为站外购买链接：禁止在仪表盘增加营收、GMV、成交、经营数据等模块。
- 招聘域的 KPI 与分布图不在仪表盘呈现；「待处理简历」业务待办仅对拥有 `applications:read` 的管理员展示，其他角色不可见，避免跨域噪声；招聘入口保留在侧边栏「招聘管理」。
- 仪表盘顶层 KPI 使用 `StatsCard` 网格（`md:grid-cols-2 lg:grid-cols-3`），整卡可点击下钻到对应管理页；待处理数量只由业务待办队列呈现，避免汇总卡重复计数。弹窗内或紧凑区域使用 `StatStrip` + 细分隔线，避免重复描边。
- KPI 优先展示「总量 + 今日/本周增量」，避免只有静态累计值。
- 近 7 日趋势使用单张 `PanelCard`，多个序列在桌面端等分平铺，图表区高度不低于 96px；不要在每个序列外再套浅色小卡。
- 分布洞察使用 `DistributionCard` + `HorizontalBarChart`（Recharts）：最多展示 3 张，柱条可点击跳筛选页，必须附带 `sr-only` 数据表与可聚焦兜底链接。
- 活动日历使用 `ActivityCalendar`：365 天、指标切换（新增用户/管理操作/新增留言，按权限出现）、汇总与近 12 周趋势；颜色使用 `--chart-*` token，禁止写死十六进制色值。
- Owner 治理、安全与资金监控、最近留言、SSO 概览使用 `DashboardModalCard`；卡片首屏展示摘要和可读预览，点击「查看详情」打开弹窗查看完整内容，不在卡片内就地展开。Owner 治理与安全监控在 `lg` 并排两列，最近留言与 SSO 按 2:1 排列。待办与风险通过摘要提示；保护规则等二级信息在弹窗内使用嵌套 `details`。
- 页面内不重复侧边栏导航：快捷操作入口一律放在壳层导航，仪表盘不再堆快捷按钮。
- 区块间距使用 `gap-4`，卡片内边距 16px，数字使用 `tabular-nums`。
- 新增/编辑页的返回按钮使用 `IconButton` 放在 `PageHeader` 左侧，不要嵌进 `h1`；避免 SVG 块级布局把箭头挤到标题上方。

## 侧边栏信息架构

- 分组顺序固定为「仪表盘 → 会员运营 → 商品管理 → 内容管理 → 招聘管理 → 安全与审计 → 系统与集成 → 子站概览」；SSO 管理并入系统与集成。
- 分组由 `adminNavGroups` 显式声明，禁止依赖数组相邻生成；权限过滤后为空的分组整体隐藏。
- 侧边栏底部只保留账号菜单；展开态只收「安全设置」「退出登录」，折叠态补充身份信息；使用固定宽度（`w-60`）向上展开的 `Dropdown`（`side="top"`），禁止跟随触发器宽度铺满侧栏。
- 顶部栏「查看站点」使用同一套站点选择：官网首页、测肤首页、BA 首页 + 按权限展示的测肤工作台 / BA 工作台，子站工作台走现有 SSO 深链并在新窗口打开。
- 账号菜单触发器显示头像、姓名和角色；折叠态只显示头像，并保留 `aria-label`，菜单项移动端 44px、桌面 32px。
- 导航待办数量通过 `NavItem.countKeys` 绑定 `/api/admin/nav-counts`（支持多来源求和），禁止在壳层按 href 硬编码判断。
- 系统告警（注销失败、Webhook、定时任务失败次数、审批即将过期、邮件同步异常）在桌面端内容顶部栏展示，移动端仍在侧边栏抽屉底部展示，与仪表盘共用同一告警模型；danger 级（注销失败、通知投递失败）使用红色强调并优先展示。
- 折叠开关使用 `PanelLeftClose / PanelLeftOpen` 图标按钮，放在桌面内容区顶部栏左侧；折叠模式下保留分组分隔线，避免纯图标导航丢失分组语义。
- 折叠状态写入 `admin_sidebar_collapsed` cookie，由 `(admin)/layout.tsx` 服务端读取并传入初始值；支持 Ctrl/Cmd+B，输入框内不拦截快捷键。
- 新增 `/admin` 页面必须同步在 `src/lib/admin-page-permissions.ts` 注册路径权限；服务端 layout 会对未注册路径 fail-closed（直接访问/刷新/首屏），客户端路由跳转仍由 `RequirePermission` 兜底。API 权限校验是最终防线，任何一层都不能替代 API 校验。

## 列表状态与 URL

- 列表的 `page/pageSize/筛选/搜索/排序` 统一写入 URL，刷新、分享、前进/后退可恢复。
- 搜索输入防抖后使用 `router.replace`，避免每次击键产生历史记录；翻页/筛选可 `push`。
- 修改筛选自动回到第 1 页；URL 中 `page` 越界时收敛到最后一页。
- 删除/丢弃/终止最后一行时，若当前页已空且 `page > 1`，先回退一页。
- 编辑页保存/取消返回列表时通过 `returnTo`（仅允许 `/admin` 站内路径）保留筛选。
- 列表工具栏：搜索框与筛选器在桌面端保持同一行，`Select` 外层用固定宽度容器（不要只给内部 select 加宽度）；批量操作单独成行，避免勾选后挤压筛选器。
- 侧边栏待办用标题后的红色小圆点表示，不使用数字胶囊：留言=主站未读+BA 待处理举报、注销申请=执行失败、消费审核=待审核、积分兑换=待履约+售后待处理、简历管理=待处理简历；数量放在 `title`/`aria-label` 中。

## 高风险操作 step-up

- 用户删除、管理员账号/角色/权限变更、break-glass 查看、OAuth Client 密钥轮换/缩权/停用/删除、分类编辑：
  服务端必须调用 `requireAdminStepUp`，前端用 `useTotpConfirm` 拉起二次验证。
- 未启用 TOTP 时 fail-closed，引导前往「安全设置」，不得静默放行。
- 一次性恢复码/临时密码弹窗：禁止遮罩、Esc、X 关闭，必须勾选“已保存”后显式关闭。

## 留言备注

- 管理端「回复」字段语义统一为「内部备注」，不会发送给用户；筛选器/徽章/成功提示不得再出现“已回复/发送回复”。
- 留言正文/内部备注、简历文本/下载路径、候选人备注不得写入通用审计 `detail` 原文；只记录是否变更、长度或脱敏值。
- 读取/导出审计详情时对所有查看者再次剥离上述字段（包括 `audit:sensitive:read`），历史遗留数据不会重新暴露。
- 不要用数据迁移直接改写历史 `AuditLog.detail`：会破坏每日审计摘要锚点（`audit-integrity.ts`）的可验证性；历史数据的隔离应在读取侧完成。

## 导出与下载

- CSV/文件导出统一使用 `src/lib/client-download.ts` 的 `downloadFromUrl`（fetch + blob），禁止 `window.open`。
- 这样可携带同源 Cookie、读取 `Content-Disposition` 文件名，并在 401/403/500 时展示服务端错误，不会留下空白标签页。

## 文字对比度

- 管理端主文字使用 `text-ink`，次级文字使用 `text-ink-secondary`，弱化信息使用 `text-ink-muted`；`text-brand-charcoal` 仅作为历史别名保留，新代码禁止使用。
- 禁止在正文、表头、说明、占位符使用低透明度文字；纯装饰图标使用 `text-ink-faint`。

## Owner 治理与审批流

- owner 首屏顺序：业务待办 → 运营概览 → Owner 治理 → 安全与资金监控 → 最近留言/SSO。
- Owner 治理卡仅 `role === "owner"` 可见，使用 `DashboardModalCard` 弹窗展示；待审批、待执行、非 owner 越权操作等计数通过卡片摘要提示。
- 审批流：非 owner 达到阈值的操作只能发起申请；owner 审批必须使用一次性 TOTP，不能复用 step-up 缓存。
- AUTO 模式审批通过后立即执行；REQUESTER 模式由申请人在审批中心执行，一次性密钥只返回一次，禁止写入数据库、审计、通知或页面缓存。
- 执行失败可由 owner（AUTO）或申请人（REQUESTER）使用 fresh TOTP 重试；EXECUTING 超过 30 分钟由 cron 回收为执行失败。
- 审批详情不得展示原始密钥；目标手机号/IP 按现有规则脱敏。
- 审批申请与执行必须写审计，业务动作保留原 audit action，并补充 `approvalId` / `requesterId` / `approverId`。

## 高风险操作 step-up 补充

以下操作服务端必须调用 `requireAdminStepUp`：

- 用户状态/生日修改（单个与批量）
- 用户外部身份解绑
- 用户数据导出
- 高德密钥查看
- OAuth Client 创建、普通更新、SSO 授权撤销、SSO 会话终止
- 产品/职位单条删除与批量删除
- 定时任务手动执行
- Webhook 失败记录删除

## 域中心与页签

- 低频域（SSO、审计、通知投递、积分兑换、BA 平台）使用“一个导航入口 + 域内页签”，页签由 `src/config/admin-sections.ts` 统一声明。
- 页签按权限过滤；权限过滤后只剩一个页签时不渲染页签条。
- 域内页签使用紧凑左对齐分段控件（`w-fit self-start`），不要拉伸成整行灰底；横向溢出时才显示左右渐隐滚动提示。
- 保留现有页面 URL；不要为了合并导航而破坏书签和外部链接。
- 面包屑按“管理后台 > 域中心 > 当前页”生成。

## 详情抽屉与 URL

- 用户、审批、简历、BA 证书等重详情使用右侧抽屉（`Modal variant="drawer"`），移动端全屏。
- 抽屉状态写入 URL（如 `?user=id`、`?approval=id`、`?application=id`、`?certificate=id`），支持刷新、分享和前进/后退。
- 表单类弹窗仍使用居中 Modal，不把未保存草稿写进 URL。

## 敏感信息展示

- 完整手机号、收货地址等 PII 必须使用 `useSensitiveReveal`：默认 5 分钟自动隐藏，并提供手动“隐藏”和倒计时提示。
- 列表类页面到期后重新拉取脱敏数据，避免本地残留明文。
- 导出默认脱敏；需要完整 PII 的导出必须经过权限校验和 TOTP。
- 只读查看用户详情、顾问画像、测肤报告、护肤日记等不要求 TOTP step-up，但必须写审计；对应的写操作（换绑手机号、重置密码、解绑身份、删除等）仍必须 step-up。

## 日期范围

- 列表日期筛选统一使用 `DateRangeFilter`，参数为 `dateFrom` / `dateTo`，按 UTC+8 解析。
- 服务端统一使用 `parseAdminDateRange` 校验，限制最大 366 天。
- 快捷范围：今天、近 7 天、近 30 天、本月。

## 招聘流程

- 阶段：待处理 → 初筛通过 → 待面试 → 已面试 → Offer → 已录用；拒绝/放弃可重新打开。
- 面试安排、评级、标签、来源和状态变更都会写入候选人时间线。
- 详情抽屉保持扁平 section：简历文件使用紧凑文件条；状态/分类使用左侧标签 + 胶囊；评价/备注的保存按钮放在 section 标题右侧；操作时间线使用扁平 details 或单行空态，不再套卡片。
- 看板支持拖拽换阶段；键盘用户可通过详情抽屉查看候选人并操作状态。
- 候选人导出固定脱敏手机号，需要 `applications:export` + TOTP。

## 移动端

- 375px 下所有管理页必须可用；表格优先提供 `mobileCard`，弹窗内表格允许横向滚动。
- 抽屉、页签、筛选工具栏在窄屏下允许横向滚动或自然换行，不得压缩到不可操作。

## 状态与角色显示

- 二进制状态在**有表头的桌面表格**中可用纯图标：`CircleCheck` 绿色=启用、`CircleX` 红色=禁用；必须同时提供 `title` 与 `sr-only` 文本，筛选器保留文字。
- 移动端卡片没有表头，状态必须使用“图标 + 短文字”，不允许纯图标。
- 二次验证：`ShieldCheck`=已绑定、`ShieldOff`=未绑定；`ShieldAlert` + “待重绑”文字，异常状态不允许纯图标。
- 角色列只允许一个徽标：
  - owner 显示“主管理员”；
  - 非 owner 且存在个人权限覆盖时统一显示“自定义管理”；
  - 其余显示基础角色标签。
- 测肤/验真权限列使用“全部权限 / 管理员 / 部分权限 / 无”，不使用“超管”。
- “自定义管理”必须可通过 `title`/`sr-only` 说明基础角色与权限差异（如“基于运营角色，权限 +2/-1”）；编辑弹窗仍展示基础角色与权限模板。
- 角色筛选中的“自定义管理”是特殊选项，走 `customized=1`，不新增第二个下拉。
- 安全说明、帮助文案继续使用“超级管理员”全称；角色标签使用“主管理员”。

## 管理端 shadcn 风格基线

- 管理端通过 `(admin)/layout.tsx` 在 `<html>` 挂载 `.admin-theme`；`AdminShell` / 登录页根节点也带同类名，保证首屏与 Portal（Modal / Toast / Tooltip）一致。
- `.admin-theme` 将语义表面、线条、文字切换为中性灰阶，并把主色切换为 Co-data 风格近黑 `#1a1a1a`；认证页通过 `.admin-auth` 保留品牌海军蓝。C 端继续使用 `:root` 默认品牌 token，不受影响。
- 字体：管理端使用 Geist Variable（`--font-geist`），中文回退苹方/思源/雅黑，数字也使用 Geist；C 端继续使用 Futura。
- 控件高度由变量控制：管理端 `--btn-h-sm/md/lg = 32/32/36px`，输入框 32px；移动端仍保证 44px。C 端保持原尺寸。
- 禁止对带固定 alpha 的 token 使用透明度修饰符：`line`、`surface-subtle/muted/hover/active`、`ink-muted/faint`（例如不要写 `border-line/70`、`bg-surface-muted/50`）。需要更浅效果时改用 `surface-subtle` 等语义 token。
- 圆角：控件/浮层 10px、卡片/弹窗 14px、菜单 8px；C 端保持原圆角。
- 侧边栏：桌面三面贴边（top/left/bottom），无右边线；内容区为 8px inset 圆角卡，无边框、使用轻阴影；桌面内容区顶部栏 h-16，左侧折叠按钮 + 面包屑，右侧系统告警与站点菜单入口；顶部栏和内容区铺满内容卡，不再套 `max-w-7xl` 居中（与 Co-data `SidebarInset` 对齐）；16rem / 折叠 3rem；菜单项 32px 桌面、44px 移动；选中态为中性灰底 + 近黑文字，不使用竖线、阴影或彩色胶囊。
- 背景：使用实色 `surface-page`（Co-data `--sidebar: oklch(0.985 0 0)` ≈ `#FAFAFA`）同时铺页面底色、桌面侧栏和移动抽屉；内容卡/顶部栏使用 `surface` 白色。不要用半透明 `surface-subtle` 铺侧栏，避免父子层叠加产生色差。

## 视觉 token

- 表面：`bg-surface` / `bg-surface-page` / `bg-surface-subtle` / `bg-surface-muted` / `bg-surface-hover`。
- 线条：`border-line` / `border-line-subtle` / `border-line-strong`。
- 文字：`text-ink-secondary` / `text-ink-muted` / `text-ink-faint`（`faint` 仅装饰）。
- 状态：`bg-status-*-soft` / `text-status-*-fg` / `border-status-*-line`。
- 字号：只使用 Tailwind 标准阶梯（`text-xs/sm/base/lg/xl/2xl/3xl`）；管理端禁止 `text-2xs` 与任意 `text-[...]`。
- 圆角：控件 `rounded-control`、浮层 `rounded-surface`、卡片 `rounded-card`。
- 浮层阴影：`shadow-popover` / `shadow-modal`；卡片使用 `ring-1 ring-line`，不加投影。
- 行高：默认 44px，紧凑 40px；不再使用 36px 数据行。
- 页面级吸顶/吸底操作栏必须与主内容区同宽；桌面端吸顶偏移统一引用 `var(--admin-header-h)`（4rem），法务编辑器工具栏/侧栏另引用 `var(--legal-toolbar-h)` / `var(--legal-toolbar-gap)`，不要再套圆角卡片导致内缩。
- 焦点：`focus-visible:ring-3 ring-brand-primary/40 ring-offset-2`，鼠标点击不显示焦点环。共享组件通过 `--focus-ring-width` 变量控制，C 端保持 2px。
- 对比度：正文/说明 ≥ `/70`，辅助 ≥ `/65`；`/45` 以下只允许装饰图标。

## Toast

- admin 桌面：右上角、页头操作区下方（`top-24 right-6`），宽 360px，避免遮挡“刷新/新增/保存”。
- admin 移动/平板：sticky 顶栏下方、左右 16px、全宽；不允许右上角。
- 官网保持顶部居中；`ToastProvider` 用 pathname 区分，排除 `/admin-login`。
- 默认时长：success 3s、info 4s、warning 6s、error 8s 或常驻；hover/focus 暂停。
- 相同 `type + message` 2 秒去重；最多同时 3 条；错误必须可手动关闭。
- 管理端视觉（`.admin-theme`）对齐 shadcn：白底 + 细边 + 彩色类型图标；C 端保留类型色背景，位置与交互不变。
- 反馈优先级：页面加载/筛选失败用内联错误；表单字段校验用字段错误；Toast 只报异步操作结果。
- 长任务使用 `loading` → `update`，不要只靠按钮 spinner。

## 自动化守卫

CI 会执行：

```bash
npm run typecheck
npm run lint
npm run format:check:admin
npm run check:admin-tokens -- --strict
npm run check:c-end-isolation
npm test
npm run check:audit-coverage
npm run build
```

`check:admin-tokens` 已覆盖：原生色板、任意字号、低对比度、状态提示条、手写卡片（页面级）、手写表格、原生 checkbox、手写状态胶囊、手动图标间距、12px 标题、`focus:ring-1`、`shadow-sm/lg/2xl`、`z-50`、`rounded-lg/xl`、`text-brand-charcoal`、`animate-pulse`、`bg-white/xx` 等。新增例外必须写进脚本 allowlist 并注明原因，不允许无理由整文件跳过。

## 交互与测试基线

- 离开页面 / 丢弃草稿 / 撤回类操作统一使用全局 `ConfirmProvider`（`useConfirmDialog`），禁止再用 `window.confirm`；`useUnsavedChanges` 已提供 `guard` / `confirmClose` / `guardClose` 三种形态，分别用于导航动作、异步流程与 Modal 的 `closeGuard`。
- 高风险页面（含写操作或敏感数据）必须有页面级测试：正常加载、权限门禁、主操作 API、空态/错误态；复用 `src/app/(admin)/admin/__tests__/test-helpers.tsx` 的 `renderAdminPage`（已内置 Toast/Confirm Provider）。

## 子站概览页（测肤 / BA）

- 页头只保留一个主操作「打开子站工作台」，其余入口收敛到底部「子站快捷入口」；不要与分析卡片重复放置转化漏斗/报告质量/AI 成本等链接。
- 概览与分析摘要独立取数、并行加载、各自展示错误与重试；任一接口失败不能隐藏另一块正常数据。
- 概览自动轮询、分析摘要按需刷新；页头「刷新全部」同时刷新两块，分析摘要区块另提供独立刷新。刷新失败或上游降级时保留上次快照，并在页内提示数据更新时间，恢复后自动清除。
- 分析摘要支持 7/30/90 天周期、上一同长度周期环比与 CSV 导出；环比仅展示 ±1% 及以上的显著变化；周期写入 URL `?days=`，便于分享和刷新保持。
- AI 健康正常时折叠为一行摘要（预算比例 + 熔断状态）；预算达到后端下发阈值、异常、预算耗尽或熔断时自动展开预算与熔断明细，徽标与明细口径一致。
- 概览自动刷新开关、倒计时与最近成功/失败时间放在「运行概览」卡操作区；不要额外占用页头主操作区。
- 测肤子站健康/预算/兜底/成功率告警由主站 cron 统一发送，阈值由子站下发；页面只展示，不重复实现告警规则；发送记录可在 `/admin/alerts` 告警历史查看。
- 最近兜底报告以分析摘要操作区的「最近兜底 N 条」计数入口折叠展示，展开后下钻完整报告，不额外占用一屏高度；仅对 `users:read + advisor:report:read` 展示，报告页保持 `advisor_report_view` 审计留痕。
- 「分布与趋势」详情使用 `xl` 弹窗；肤质图例按数量降序单列展示，右侧补近 7 日累计开始/完成/完成率，避免窄容器内图例被压缩成两列。

## 验证

```bash
npx tsc --noEmit
npx eslint <changed-files>
npm test
npm run build
```

仪表盘数据链路（需要已应用 migrations 的数据库，只读）：

```bash
npm run smoke:admin-dashboard
```

手动检查宽度：375 / 768 / 1024 / 1440；重点验证键盘 Tab、Esc、焦点还原、安全区和嵌套弹窗。

## 仪表盘数据分区与真库冒烟

- 仪表盘统计拆为 base / insights / activity 三个权限裁剪缓存；页面按「页头 → KPI/待办 → 分布图 → 活动日历 → 治理/底部」独立 Suspense 流式加载，单区失败不影响其他区域。
- 不要在页面层重新组合成一个阻塞式快照；兼容入口 `getAdminStats` 仅用于冒烟或旧调用。
- CI 的 `db-smoke` job 会启动 PostgreSQL 18、执行 `prisma migrate deploy` 和 `npm run smoke:admin-dashboard`，确保 raw SQL、迁移与权限裁剪不回归。
