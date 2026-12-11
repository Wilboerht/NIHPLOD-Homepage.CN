# 品牌动态（Journal）内容系统

面向运营与研发的实现说明。内容策略与专题选题见 `docs/seo-content-plan.md`。

## 1. 路由

| 路由 | 说明 | 索引规则 |
|---|---|---|
| `/journal` | 品牌动态首页：精选专题 + 文章流 + 分页 | 有已发布文章时索引，否则 `noindex` |
| `/journal/topics/[slug]` | 专题落地页 | `indexable=true` 且已发布文章 ≥3 才索引 |
| `/journal/[slug]` | 文章详情 | 发布后始终索引（canonical 恒为当前文章 URL） |
| `/journal/feed.xml` | RSS 2.0（最新 50 篇） | 输出 `X-Robots-Tag: noindex` |

- 文章旧 slug：`ArticleSlugRedirect` 表记录，访问旧地址 308 到新地址（目标必须已发布）。
- 专题 slug：**创建后不可修改**（避免已收录链接失效）。
- 文章 slug 保留字：`topics`、`feed`、`feed.xml`、`rss`、`rss.xml`、`new`、`edit`。

## 2. 数据模型

- `Article`：标题、slug、摘要、正文（已消毒 HTML）、封面/alt、标签、作者、发布状态与时间、定时发布时间、精选、SEO 字段、回收站 `deletedAt`、搜索推送时间 `publishedNotifiedAt`。
- `ArticleRevision`：文章版本快照（标题/slug/发布状态/完整内容/专题与产品关系），每次保存、删除、恢复前写入，最多保留 50 个。
- `ArticleMediaAsset`：品牌动态媒体库资产（原图与派生对象、尺寸、上传人）。
- `ArticleMediaUsage`：文章 ↔ 媒体资产引用（cover/content），软删除保留、彻底删除后级联清理。
- `ArticleCollection`：专题 slug/标题/副标题/导语/封面、`featured`（首页精选）、`indexable`（索引开关）、排序。
- `ArticleCollectionItem`：文章 ↔ 专题（多对多，`order` 预留）。
- `ArticleProduct`：文章 ↔ 关联产品（多对多，`order` 控制展示顺序）。
- `ArticleSlugRedirect`：文章旧 slug 308 重定向。

公开查询统一条件：`published=true AND publishedAt <= now AND deletedAt IS NULL`。

媒体与索引迁移：
- `prisma/migrations/20261210120000_journal_scheduled_revisions_media` 创建上述字段/表与 B-tree 索引。
- 品牌动态搜索的 trigram GIN 索引同时登记在 `prisma/index-manifest.ts`，生产执行 `npm run db:indexes:apply` 补建（`pg_trgm` 不可用时自动跳过）。

## 3. 权限与后台

- 权限点：`articles:read` / `articles:write` / `articles:delete`（`admin`、`ops` 角色默认拥有）。
- 后台入口：
  - `/admin/articles` 文章管理（列表/新建/编辑/预览）
  - `/admin/topics` 专题管理（列表/新建/编辑）
- 文章操作：
  - 保存草稿不要求正文/专题；**发布时要求正文非空且至少归属 1 个专题**。
  - 编辑页「更多设置」可填写「定时发布时间」：未来时间会在到达后由定时任务自动推送并刷新缓存。
  - 删除默认移入回收站（需 TOTP），可在列表「回收站」筛选恢复为草稿或彻底删除；超过 30 天由定时任务自动彻底删除。
  - 列表内可直接发布/下架/取消定时；下架不删除旧 slug 重定向。
  - 编辑页「版本历史」可查看最近 50 个版本并恢复；恢复前会自动保存当前内容为一个新版本。
- 专题操作：
  - 开启索引必须填写 ≥50 字导语；精选专题必须有封面图。
  - 专题下仍有文章时删除返回 409，需先移除文章。
  - 移除已发布文章的最后一个专题会被拒绝（409），保证已发布文章始终有专题归属。
- 图片上传：统一 `POST /api/upload`，`folder=articles`，写入 `/uploads/articles/`（或自有 OSS）。
  - 封面与正文图片只允许站内文章目录、站点静态图片目录或自有 OSS；外链图片会被拒绝。
  - 上传后自动登记到「媒体库」，文章保存时同步引用关系；封面可从媒体库选择历史图片。
  - 未被任何文章引用且超过 7 天的媒体由定时任务自动清理；管理端媒体库可提前手动删除未使用文件。
- 审计：创建/更新/删除/恢复文章、删除媒体与专题变更均写审计日志（目标类型 `article` / `article_collection` / `article_media`）。

## 4. 发布检查清单

1. 标题、slug（英文小写短横线）、摘要（可一键从正文生成）。
2. 封面图 + alt（社交分享与首页精选使用）。
3. 正文：H2/H3 组织小节；图片填写 alt；至少 2-3 个站内链接（`/technology`、`/guide`、`/products/*`）。
4. 至少 1 个专题；如需进入专题页展示，专题内顺序按勾选先后。
5. SEO 标题（≤80 字）/SEO 描述（≤200 字），留空则使用标题/摘要。
6. 点击「预览」确认排版；再「保存并发布」。
7. 需要预约上线时，在「更多设置」填写未来的「定时发布时间」；到点后由定时任务推送并刷新缓存。
8. 发布后自动：失效缓存、刷新 sitemap、推送百度/IndexNow（仅公开可索引 URL）。

## 5. 缓存与失效

- 前台数据使用 `unstable_cache` + tag `journal`（`JOURNAL_TAG`）。
- 文章/专题/成员关系变更调用 `invalidateJournalCache`：
  - `revalidateTag("journal")`
  - `revalidatePath("/journal")`、文章路径（新旧 slug）、专题路径、`/sitemap.xml`
- sitemap 每 60s 重新生成；专题是否收录与 `canCollectionBeIndexed`（`indexable && 已发布文章≥3`）一致。
- 定时任务（`src/lib/cron-tasks.ts`）：
  - `Publish Due Scheduled Articles`：每分钟处理到点的定时文章（失效缓存、推送搜索引擎、记录通知时间）。
  - `Purge Article Recycle Bin`：每天彻底删除超过 30 天的回收站文章。
  - `Purge Orphan Article Media`：每 6 小时清理超过 7 天且无引用的媒体资产。

## 6. SEO

- 文章：canonical `/journal/[slug]`；`BlogPosting` JSON-LD（作者、发布时间、封面、所属 Blog）；OG `type=article`。
- 专题：canonical 自指；`CollectionPage` + `ItemList` JSON-LD；未达标时 `noindex`；专题分页（`?page=N`）自 canonical，第 2 页起 `noindex`。
- 首页：`Blog` JSON-LD；分页页自 canonical（`?page=N`）。
- RSS：`/journal/feed.xml`，仅摘要，不含全文，避免重复内容。
- 正文图片：在服务端渲染时自动补充 `srcset/sizes`（走 `/_next/image`），上传时仍只保存单张原图 URL。
- 定时发布：未到时间的文章对公开页面与 sitemap 不可见；到点后由定时任务主动失效缓存并推送。
- 主动推送：发布/更新已发布文章时推送 `/journal`、文章与达标专题；不推送未达标专题、草稿、回收站文章。

## 7. 已知限制（后续迭代）

- 专题内暂不支持拖拽排序（按勾选顺序落库；展示按 `order`，同序按发布时间）。
- 版本历史最多保留 50 个版本；回收站保留 30 天。
- 媒体库只管理 `folder=articles` 的上传资产；产品/其他模块媒体不在此处管理。
- 草稿预览读取的是已保存内容，不含编辑中尚未提交的修改。
- 可继续扩展：目录（TOC）、文章 FAQ 字段与 `FAQPage` schema、文章浏览量/热门排序。
