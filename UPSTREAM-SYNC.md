# Reader custom 分支维护与上游同步

## 目标与分支约定

这是基于 [hectorqin/reader](https://github.com/hectorqin/reader) 长期维护的个人定制版。定制保留在 `custom`，周期性合并原作者更新。定制分支领先主线是正常状态；主要控制同一功能的重复实现与冲突范围。

| 名称 | 用途 | 规则 |
| --- | --- | --- |
| `upstream` | 原作者仓库，只获取更新 | 本机设置了无效 push URL 防止误推；不修改原作者分支 |
| `origin` | [wuxf1992/reader](https://github.com/wuxf1992/reader) | 已接入并核对远端；custom/main 和回退/发布标签已完整备份 |
| `main` | 纯上游镜像，跟踪 `upstream/main` | 只做 fast-forward，不放个人修改 |
| `custom` | 日常开发和验证后的定制版本 | 功能分别提交，长期采用 merge，不重写已共享历史 |
| `sync/upstream-YYYYMMDD` | 一次同步的临时整合分支 | 独立 worktree 解决冲突、验证后 fast-forward 回 custom |

主工作区：`/home/ubuntu/codex/reader-main-merged-20261023`。旧 `reader-main-sync` 已归档；目录名不代表分支或上游版本。

网络小说插件在独立仓库 `../reader-novel-web-js`，GitHub 为 `wuxf1992/reader-novel-web`。插件有自己的版本、提交和安装包；Reader 的 `deploy/all-in-one/prepare.mjs` 复用插件部署文件，不复制维护第二份。

本机已启用 `rerere.enabled=true`，记住人工冲突解法；每次仍须审阅 diff 和验证行为。

## 每次同步的差异预审与定制退场

主题与桌面体验的新增约束见 [主题与桌面评估](docs/theme-desktop-assessment-20261029.md)：增强功能必须保留既有桌面/手机任务，外观验收包含跨入口状态一致与常见笔记本高度下的高频控件。截图无溢出、局部测试通过不能单独作为发布体验结论。主题状态与入口的收敛已实施，详见 [统一主题与合并验收规则](docs/reader-theme-presets.md)；后续继续扩展主题/工具前必须检查这些任务。

2026-10-29 的固定版本审计、优化排序及主线重叠判断见 [custom 与主线审计](docs/custom-upstream-audit-20261029.md)。审计基线 `d0452f2` 已包含上游 `6c274a7` 的全部提交；32 个本地独有提交不表示仍落后主线。

获取更新后、进入独立 worktree 前增加以下预审；变量每次按实际输出固定，不复用过期目标：

```sh
reader_target=$(git rev-parse upstream/main)
reader_base=$(git merge-base custom "$reader_target")
git diff --name-only "$reader_base" "$reader_target"
git diff --name-only "$reader_base" custom
git cherry -v "$reader_target" custom
git merge-tree --write-tree custom "$reader_target"
```

前两份清单的交集是重点审阅范围；merge-base 若与上次记录不符，先核对上游历史和同步点。`merge-tree` 返回 0 表示文本合并成功、1 表示冲突；它不改工作区/索引，但写入 Git 对象。不要将其返回 0 当作回归通过。

每项定制记录保留理由、验证入口与退场条件：主线已有等价行为时，优先转用主线并删除旧实现。patch-id/`git cherry` 仅识别补丁等价，不能据此自动判断功能等价。2026-10-29 已收敛书源详情封面和 React 书籍查询失效，拆分繁简选项与字典并清除旧设置读写；后续对照审计报告的实施状态和对应回归，避免再次添加相同路径。

发布继续记录源码标签、实际构建摘要和插件版本。紧急回移分支只保存发布点，后续功能仍进 custom；完成完整验证后将线上与 custom 的发布点收敛，避免同时维护两个开发版本。个人 origin 备份未接入时持续保留已验证的本地 bundle，并明确它仍是本机备份。

## 每次合并前评估定制模块（2026-12-16 起）

目标是让同一条业务规则只改一次。先找上游实现和现有共享模块，再决定保留、抽离或退场。上游改了某个页面时，先逐项比较行为，不把整个页面复制到 custom 目录，也不靠 Git 自动偏向某一侧来消除冲突。

### 预审和验收

1. 上面的两份文件清单取交集，连同 `git merge-tree` 的冲突清单一起保存。对交集中的生产代码查调用方、数据归属、写入点和测试。能自动合并的路由、类型、样式和缓存逻辑也要审阅。
2. 对每个重复改动点记录「上游已覆盖什么、个人版还差什么、由谁持有状态、验证入口、退场条件」。同一业务规则出现在多个调用方，或上游反复修改同一段代码且定制有独立边界时，优先提取到就近的函数、Hook 或组件。页面负责布局、路由和交互，服务负责权限和事务，模块只接管那条定制规则。
3. 保留上游能独立演进的主体。单次调用、逻辑很短且依赖所在生命周期的改动可原地保留。不要为减少行数拆事务、另建状态仓库或复制上游整段逻辑。把新测例放在对应模块或现有场景测试中，既验证调用方，也验证跨入口实际结果。
4. 在整合分支用 `git diff --stat "$reader_target" HEAD -- <相关路径>` 看仍改动了哪些上游文件，并与 `git diff --stat "$reader_base" custom -- <相关路径>` 对照。提交前可用 `git diff --cached "$reader_target" -- <相关路径>`。记录仍需人工适配的部分。行数、文件数只用于定位，下一次同步再实测冲突变化。
5. 上游等价后先让现有回归跑在上游路径上，确认兼容性后删除旧模块、调用点和过期字段。保留跨入口测试，写清已删除的重复实现和仍保留的例外。对旧 PWA 仍依赖的字段，先验证新旧客户端交叉使用。

### 当前维护入口与退场条件

| 规则 | 模块与接入边界 | 下次验证及退场条件 |
| --- | --- | --- |
| 新章节数字角标 | `server/src/services/custom-shelf-badges.ts` 集中章节归属联表和未读数量表达式。书架、单本、批量续读及按来源已获取列表由 `shelf.ts` 复用。可见性和分页留在服务中。 | 用不同的旧累计数和待阅 ID 数验证四条查询，检查跨账号、读完、换源及隐藏后重新加入。上游也按当前用户的待阅 ID 计数且兼容旧列后退场。见 `chapter-publications-api.test.ts`、`sources-api.test.ts`。 |
| 来源书架操作 | `web/src/features/sources/hooks/useSourceShelf.ts` 供搜书、单源目录、浏览和首页跨源搜索共用。后端 `SourceHost.enrichEntries` 按账号查验，旧详情字段 `shelfBookId` 由核验后的 `metadata.publicationId` 派生。首页保留按条目的并行反馈，各页自行决定跳转。 | 验证空目录、同名不同来源、并行加入、切源、账号切换、拒绝跨账号删除与移出后重新加入。上游覆盖并发、离线与账号隔离后改用其共享入口。见 `source-explore`、`source-search`、`source-search-bridge`、`sources-flow` 测试。 |
| 缓存失效 | `web/src/api/custom-navigation.ts` 只补书库浏览、筛选和订阅的失效条件。通用入架、移出和删除由上游 `api/query.ts` 负责。书籍阅读状态需要精确匹配 ID，仍在原分支处理。React 查询刷新由 `invalidateSourceShelf` 处理，不能另建一份书架缓存。 | 对照 `web/test/api-query.test.ts` 检查各排序、分页、续读、订阅、详情和无关书籍的请求次数。上游每覆盖一条就删去对应补充规则。 |
| 详情和目录 | 共用上游详情操作区，`SourceBookDetails.tsx` 负责本地封面、简介和按需目录，`ui/source-results.ts` 负责分组、排序及章节数。保留 `SourceExplore` 的浏览层级与翻页逻辑。 | 在手机及桌面检查目录缓存、封面延迟、返回时保留父弹层和阅读入口。上游等价后先移除重复展示逻辑。见 `web/tools/ui-review/source-discovery.mjs`。 |

### 来源数据的三类操作

- 从书架拿掉只隐藏书，不走删除副本接口。清理本机列表和续读摘要仍要保留未同步的进度。用 `offline-reading-cache.test.ts` 验证重开后的待同步队列。
- 清理设备下载只影响本机缓存，沿用原下载管理入口。
- 永久删除来源副本必须明确提示最后一份副本涉及的进度、笔记、书签和追更记录，单独确认。有本机待同步进度或笔记时先阻止操作。验证其他账号仍引用的文件、本地书库原件和仍在架的条目都保留。所有删除用例仅使用隔离数据。

下次优先检查 `SourceExplore.tsx` 的翻页和 `SourcesPage.tsx` 的搜索会话是否又与上游重复。只有出现重复实现或可单测的独立状态时再拆。此次保留上游的已获取列表、权限核对和删除事务，避免把上游新增功能整体搬走。阅读器、TV 继续沿用文末列出的已有模块和回归约定。

### 界面语言与双语阅读（2026-12-23 起）

本次预审以投屏版 `09786ce` 为准。四个来源入口共用的 `useSourceShelf`、导航失效规则 `custom-navigation`、新章节角标 `custom-shelf-badges`、章节预热 `custom-chapter-warmer` 和翻页动画 `custom-page-motion` 均无文本冲突。来源页面仍有 43 处冲突块，主要涉及界面文案和操作区。上游没有提供完整等价的搜索会话及逐层翻页生命周期，本次继续保留。下次先对照取消、切源和返回父层的实际行为，再决定是否合并入口。

| 维护范围 | 模块、状态归属与退场条件 | 验收 |
| --- | --- | --- |
| 定制文案 | 使用上游语言存储、翻译函数和英文延迟加载。两个语言目录各增加 `customApp`、`customReader`、`customSources`、`customMedia`，共 613 对词条（含 TV 导航）。相同语义和参数优先复用上游键。后续上游补齐对应功能时迁回通用词条并删除两套词典中的旧键。 | 执行 `i18n.test.ts` 的键、占位符、非空和源码扫描，不能为整个定制目录豁免。再用英文布局脚本检查手机和桌面。 |
| 设备播放 | `features/video/tv-output.ts` 解析插件的稳定输出名，`use-playback-message.ts` 复用上游可随语言变化的提示。播放器仍控制授权、字幕、进度和全屏。上游具有等价的独立播放入口、插件输出标识与投屏能力后再收敛。 | `custom-video-i18n`、`custom-source-locale` 覆盖切换语言时的协议兼容。用 `react-app.mjs` 核实播放授权、实际播放、两种宽度全屏和回到详情，继续检查直播、字幕与投屏。 |
| 双语阅读 | 翻译分段沿用上游 `ui/bilingual.ts`。译文插入或删除时取消拖动，清空分页缓存。TXT 和在线章节按行重算，EPUB 按列恢复。视图负责定位，阅读会话负责账号、书籍和中止请求。上游兼容逐行分页后再删除对应适配。 | `reader-view.test.ts` 检查三类正文、朗读、移除和迟到译文。另验离线、快速反向翻页、进度与选区。 |
| AI 摘要 | `custom-ai-digest.ts` 中的 `digestKeys` 在原文版本前缀上应用上游 `localizedHash`。中文保留原有 raw 键，英文单独区分。精确查找与范围查询必须共用同一前缀。只有上游同时校验版本、语言、章节归属及原文隔离后才退场。 | `ai-locale.test.ts`、`ai-companion.test.ts` 和全文索引测试，覆盖切换语言、命中旧缓存和个人纠错隔离。 |

合并验收补充如下。

- 合并前后分别记录 `git merge-tree` 结果和自动合并文件的行为差异。本次只回退双语阅读提交的预演仍有 43 个冲突文件，文本冲突块从 138 减到 134。拆分时看功能边界，不能仅凭提交数量判断风险。
- 继续使用共享 `shared/theme`，不恢复已删除的影音独立主题页。语言和外观都有“跟随系统”按钮，浏览器测试须限定查询区域。切换语言后检查现有面板、通知、来源导航标题和主题名称是否更新。
- 用生产配置验收时，在导航前限制测试地址并显式选择本机测试服务。上游新引入的登录脚本应先检查默认服务地址。执行 `node --check` 检查变更的 mjs，生产构建完成后再启动依赖 dist 的验收。真实迁移测试需同步 TV 运行时资源。

### 定制模块与上游接入点（2026-12-24）

后续合并先检查下表中的调用点。上游若有等价实现，先跑对应回归，再删除重复的本地实现。不要整体覆盖主线页面，也不要为减少文件数而复制上游控件。表中文件名相对于 `web/src`，服务端另注。

| 主线调用点 | 定制代码与保留理由 | 合并时的验证 |
| --- | --- | --- |
| `ui/reader-chrome.tsx` | 主界面将现有控件传给 `custom-reader-settings.tsx`，设置只导入主界面的类型。换源列表、主备源和质量信息归 `custom-source-switch.tsx`，章节筛选归 `custom-alternative-sheet.tsx`。 | 上游改控件参数时核对 `SettingsControls`。运行 `reader-chrome`，用中英文检查设置返回按钮和换源按钮的点击范围。 |
| `ui/reader-view.ts` | `custom-page-drag.ts` 管理页面快照、拖动帧和动画取消。`custom-text-pagination.ts` 管理 TXT、在线正文的行测量、末页补白与字符定位。视图保留 EPUB 分栏、模式选择和跨布局的锚点。 | 正文变动、翻译开关、字体和窗口尺寸改变时先停止旧动画并让测量缓存失效。跑 `reader-view`、`reader-page-reflow` 和 `reader-touch.mjs`。 |
| `ui/reader-screen.tsx` | `custom-page-turn.ts` 串行处理翻页，取消后新书无需等待旧请求。页面负责章节边界、进度落盘和销毁。`custom-reader-offline.ts` 统一正文、预热和检索的缓存读取顺序，MOBI 优先使用离线资源。 | 跑 `custom-page-turn`、`chapter-reader`、`reader-preload-pwa`。验证快速翻页、跨章、取消和切书后迟到的响应。 |
| `features/sources/pages` | `SourceSubscriptionList` 处理检查间隔、启停与刷新，页签徽标仍使用页面查询。`SourceResultGroupSheet` 复用当前书架操作。`ExtensionSelection` 展示链接和批量操作，跨页选择、确认、请求和搜索会话仍由页面持有。 | 跑 `sources-flow`、`source-search-bridge` 和 `source-search`，核对切源、续搜、跨页选择、加入及移出书架。 |
| TV 页面与直播抽屉 | `features/video/live-page-cache.ts` 限制各自的内存缓存为 12 组，复用淘汰规则，缓存数据保持隔离。抽屉不将收藏列表写成普通频道组。 | 跑 `tv-page`、`live-player-view`，核对写入第 13 组、切换来源、收藏与直播播放。 |
| 样式与词典 | `styles/shelf-custom.css` 放书架网格、筛选与卡片样式。`reader-custom.css` 放状态、通知、封面定位与换源按钮样式。TV 导航使用 `custom.tvTitle`，随两套 `customApp.ts` 加载。 | 保持主样式在前。验证手机和桌面、独立播放器、语言切换，避免用翻译后的标签作为样式选择器。 |
| 服务端 `server/src/services/ai-companion.ts` | `custom-ai-digest.ts` 的 `digestKeys` 使用相同的版本及语言前缀生成精确键和查询模式。伴读服务仍校验章节 href、提取版本和可见进度范围。 | 跑 `ai-locale`、`ai-companion`、`book-search`。上游合并不得用个人纠错写入共享摘要。 |

#### 本轮差异与合并预演

使用 `git diff --shortstat --diff-filter=MD 6933d78 <版本> -- web/src server/src` 只统计改动或删除的上游生产源码。新增模块、第三方运行库和测试不计入。重构不改变数据库结构或依赖。

| 相对上游 6933d78 | 重构前 6b28731 | 重构后 83b4e70 |
| --- | ---: | ---: |
| 已有主线源码文件 | 117 | 112 |
| 已有主线源码新增 / 删除行 | 5898 / 3757 | 5323 / 3906 |
| 阅读器 screen、view、chrome 合计增删行 | 3146 | 2879 |
| 书源目录已有文件合计增删行 | 1508 | 1488 |

恢复为上游原样的文件为 `app/app.css`、`features/home/styles/home.css`、`styles/notifications.css` 和两种语言的 `nav.ts`。主线增删行总数下降约 4.4%。分离组件会增加上游原文件的删除行，后续遇到上游修改旧位置，须把相关修复带到独立模块。

最近六次实际合并以各自两个父提交运行 `git merge-tree --write-tree --name-only`，由旧到新为 5、0、5、8、10、43 个冲突文件。最近一次有 138 个文本冲突块。重构建立在合并后的双语版本之上，无法原样应用到旧投屏版。为比较相同变动的重叠范围，另用 `git merge-tree --write-tree --name-only --merge-base=6933d78 <版本> b2b7330` 模拟逆向变更，按结果树中冲突文件的起始标记计数。重构前后从 59 个文件、145 块降到 57 个文件、139 块。此项只衡量上次变更反向应用的重叠，不能用于预测下一次正向合并。

本地验收使用 Node 22.23.1。前后端类型检查和生产构建通过，服务端伴读、语言和检索 12 项、Web Node 23 项通过。Web 全量 Vitest 运行 1924 项，1923 项首轮通过。图片点击用例首轮失败，单独连续三轮均为 8/8，未修改手势阈值或断言。导航词条调整后复跑语言和媒体导航 42 项通过。最终构建通过触控翻页、中英文界面（中文 68 张截图、英文 73 个页面）、直播抽屉及缓存续读浏览器验收。未跑服务端全量或实体设备投屏。本记录仅对应本地重构。

### 第二轮定制模块拆分（2026-12-24）

第一轮 `761fc76` 已推送并上线，标签为 `custom-release-refactor-20261224`。镜像 `reader-github:refactor-20261224-761fc76`，冷备 `/opt/reader/backups/refactor-20261224-761fc76-20261224-081009`。备份数据库校验通过，业务表计数与切换前一致，公网入口、客户端脚本、播放器、伴读模块和健康检查通过。

第二轮只涉及 Web。相对同一主线 `6933d78`，已有生产源码的差异从 112 个文件、9229 行降到 110 个文件、8487 行（4596 行新增，3891 行删除）。两轮合计减少 1168 行，约 12.1%。相同的逆向预演从 57 个文件、139 块变为 56 个文件、138 块，减少的一处在 `app/router/lazy-pages.tsx`。新增模块仍须维护，不能把此数字当作净删代码量或包体积降幅。

| 合并时的入口 | 模块与核对项目 |
| --- | --- |
| `app/router/routes.tsx` | TV、账户、媒体页面由 `custom-lazy-pages.tsx` 按需加载，保留具名组件和本地化加载提示。上游若采用相同加载方式，优先删除已重复的封装。上游 `lazy-pages.tsx` 已恢复原样。 |
| `core/pwa.ts`、`ui/sheet.tsx` | `custom-pwa-update.ts` 统一手动检查、保存当前进度、等待切换与超时清理。`custom-sheet-interaction.ts` 负责嵌套弹窗返回、关闭动画和滚动边界。检查多标签页升级、断网启动和弹窗写入期间的关闭保护。 |
| `features/shelf`、`api/client.ts` | `custom-offline-shelf.ts` 处理离线回退和占位数据，`use-shelf-motion.ts` 管理书架位置快照和动画，`custom-cover-cache.ts` 管理封面字节与 ETag。切换服务、账号或页码时不得复用不匹配的占位数据。 |
| `ui/reader-screen.tsx`、`store/settings.ts` | `custom-reader-offline.ts` 的 ChapterPrefetch 负责去重、暂停与取消。请求完成时只清除运行状态，换章或离开时仍要取消旧信号。`custom-reader-preferences.ts` 负责偏好校验、页边距和昼夜主题记忆。 |
| 书源、媒体 | `custom-source-results.ts` 保留分页合并、检索排序与章节计数，原分组入口仍用上游逻辑。`VideoCastSection.tsx` 桥接播放器和投屏控件。插件页样式已恢复上游原样，播放和批量操作样式随各自组件加载。 |

第二轮发布提交 `58d6c9b`，标签 `custom-release-modules-20261224`。Web 类型检查、生产构建和 23 项 Node 测试通过。Vitest 全量首轮 1923/1924，离开章节时旧预加载信号未取消，修复后章节和预加载复测 111/111。最终构建通过 PWA 升级、断网启动、封面缓存、小说续读、触屏翻页、中文应用和英文布局七组浏览器验收。未做实体设备投屏测试。

沿用第一轮镜像和网页挂载目录 `/opt/reader/web-refactor-20261224-761fc76`，该目录已在线更新至第二轮。前端回滚使用 `/opt/reader/backups/web-modules-20261224-58d6c9b-20261224-083031` 中的 web 和 player 两个目录。保留老资源，按资源、入口、服务工作线程的顺序替换，未重启后端。源站 336 个文件逐一比对通过，独立播放器 HTTP 入口与公网 HTTPS 三个入口及两个 JS 入口一致。健康检查正常，业务表计数一致。index.html、sw.js、device-player.html 的 SHA-256 前 12 位依次为 `ef4966e6340a`、`9dc6a974aa71`、`895af3bc8d22`。

### 第三轮定制模块拆分（2026-12-24）

本轮仅涉及 Web。相对主线 `6933d78`，已有生产源码差异从 110 个文件、8487 行降至 107 个文件、8395 行（4509 行新增、3886 行删除）。三轮累计减少 1260 行，约 13.1%。以同一基线逆向预演 `b2b7330`，仍为 56 个文件、138 个冲突块。曾尝试在上游 `core/pwa.ts` 增加样式导入，预演多出 1 块，改从定制模块加载后消除，构建产物逐文件相同。

合并时可直接采用上游的 `styles/pwa.css`、`styles/sheet.css`、`styles/theme-tokens.css`，并核对下列入口及行为。

| 定制入口（相对 web/src） | 合并后验证 |
| --- | --- |
| `ui/custom-reader-viewport.ts` | 阅读页提供状态判断和重新定位，恢复进度后重置基准高度，销毁时取消计时器和监听。检查旋转、地址栏收起、捏合缩放、页面回退与导航期间的定位。 |
| `ui/sheet.tsx` 在上游样式后加载 `styles/sheet-custom.css` | 复核移动端上滑、桌面侧滑、安全区、紧凑弹窗锚点、拖拽、关闭遮罩及减少动态效果设置。 |
| `core/custom-pwa-update.ts` 加载 `styles/pwa-custom.css` | 独立模式防止页面过度滚动，复核根路径及子路径安装、离线启动、多标签更新。 |
| `features/video/video-player.css` 引入同目录 `theme-tokens.css` | 播放器专用的 13 个颜色与阴影变量由视频模块维护，主站和独立播放器均需加载。 |

2026-12-25 上线提交 `f14673c`，标签 `custom-release-viewport-20261224`。类型检查、生产构建、389 项相关测试及导入调整后复测的 37 项 PWA 相关测试通过。Chromium 和 WebKit 共 48 组样式对比一致，PWA 升级、触屏阅读、应用页面（68 张截图）验收通过。本轮未重跑全量测试或实机投屏。

线上沿用第一轮挂载目录，回滚使用 `/opt/reader/backups/web-modules-20261224-f14673c-20261225-032453` 下的 web 和 player。源站 336 个文件与构建产物逐一一致，独立播放器入口、公网入口、服务工作线程、两个脚本和样式已核验，后端健康且未重启。

### Web 返回路径与离线更新（2026-12-25）

修复提交 `df6e76a`，沿用上游 `6933d78`。只修改 Web，服务端、数据和插件不变。上一个正式版本为 `custom-release-viewport-20261224`。

- `shared/ui/custom-page-back.tsx` 统一书源、文件管理、搜索、影音详情和媒体库表单的返回。路由根挂载一次 PageBackScope，最多记住 100 个历史索引对应的路径，不持久化搜索词和表单。页面箭头跳过本次会话已知的同路径筛选项，浏览器前后退保留单步行为。显式父页只在上一页路径匹配时退栈，否则替换当前条目。刷新后无法推断此前各筛选项的路径。旧页面保存结束时核对路由键，避免带走新页面。
- `LayerBackBoundary` 仍负责弹窗逐层返回。删除书源完成后先卸载确认框。媒体库新建后进入任务页替换创建表单。核对书架 → 搜索 → 详情、我的 → 设置、书源、目录、媒体库取消与保存、深链及浏览器前进后退。上游若提供统一返回组件，先在上游实现上跑 `custom-page-back`、`back-layers`、`media-list-return` 和 `media-tasks-route` 再退场。
- `custom-pwa-update.ts` 允许另一标签已经激活新版时离线保存并刷新。手动和横幅入口都在保存未超时时才提示启用，回归在 `pwa.test.ts`。移除播放器五个未引用变量。
- 对比上轮，已有上游生产文件差异从 107 个、8395 行变为 110 个、8444 行。新增三个上游接入点是 LibraryPage、MediaLibrariesPage 和 MediaLibraryEditorPages。同基线逆向预演由 56 个文件 138 块变为 59 个文件 143 块，增量在 LibraryPage、MediaPageFrame、MediaPlayerPage、SearchPage。合并时保留上游文案和页面结构，核对上述返回入口。该历史预演不预测下次冲突数。

类型检查、生产构建、26 个文件共 230 项相关测试、Chromium 与 WebKit 手机和桌面返回路径、根路径和子路径 PWA 离线更新、应用界面 68 张截图检查通过。未运行全量测试、真机投屏和 Android APK 测试。

已推送并发布 `custom-release-back-20261225`。保留旧资源，源站 336 个文件逐一核对通过，公网三个入口、两份脚本和样式一致。后端健康且未重启。前端回滚使用 `/opt/reader/backups/web-back-20261225-df6e76a-20261225-033906` 下的 web 和 player。

### 阅读器、TV 与播放器返回路径（2026-12-25）

整合分支提交 `abb39ad`、`dbf6d6c`，基于 `9906d9a`，上游基线仍为 `6933d78`。服务端、数据和插件不变。

- 阅读器正常关闭和开书失败都用 `usePageBack('/shelf')`，进度刷新仍由 ReaderPage 卸载处理。播放器歌词、队列和章节复用 `registerBackLayer`，先退到当前曲目或章节的主播放器，再退出。验证 `reader-page-leave`、`custom-page-back`、`custom-player-back`、`back-layers`。
- TV 选集页的按钮和浏览器后退共享关闭逻辑。关闭时递增现有请求序号，忽略迟到的播放地址。重复点当前标签不压入历史。媒体服务在保存和取播放授权之后都核对发起页面地址。MediaFoldersPage 只为音频打开内嵌播放器，视频直接交给独立播放器。验证 `tv-page`、`media-player`、`media-folders`。
- 独立播放器不挂主站路由。同源跳转用一次性随机标记关联当前标签页，sessionStorage 只保存标记。也可通过浏览器提供的上一条 Reader 地址确认来源。无法确认时按原有媒体库、TV 点播或直播地址返回。跨站 HTTP 播放器不附加标记。验证 `video-player-client` 与真实浏览器的书源 → 播放器 → 原书源。
- 上游若已支持相同的页面返回、面板退层或异步取消，先跑上述回归，通过后删除对应定制。唯一新增的上游生产文件接入点是 MediaFoldersPage。已有文件差异从 110 个、8444 行增至 111 个、8491 行。历史逆向预演仍为 59 个文件、143 块，不推断未来冲突数量。

本地验证通过。Web 类型检查、生产构建、21 个测试文件共 186 项、Chromium 与 WebKit 的开书返回和同站书源返回、应用回归 68 张截图。未重跑全量测试，未验证真机投屏、Android APK 或真实跨站 HTTP 播放。随后随投屏修复一起上线，见下节。

### 投屏与播放器返回修复发布（2026-12-25）

本轮包含上节的阅读器、TV 和播放器返回修复。投屏修复 `16ba8d0`，标签 `custom-release-player-cast-20261225`。只发布前端，后端、数据库和插件不变。

- `SourceCastControls` 统一管理设备选择和加载回调。换源或关闭面板时使旧请求失效，重新打开时核对接收端当前播放地址，停止前再核对会话和媒体。上游有等价支持后先跑 `source-cast`、`live-player-view`、`vod-player-view`、`media-video-states` 和服务端 `media-cast` 再移除重复逻辑。
- 投屏布局留在 `features/video/video-player.css`。Chromium 和 WebKit 各验证点播、直播在 320、390、1120 像素宽的布局，按钮高 44 像素，未发现水平溢出。历史逆向预演与 `9906d9a` 一样为 59 个文件、143 块。
- 类型检查和生产构建通过。浏览器应用回归 68 张截图通过，服务端流媒体票据、字幕和跨域响应验证通过。设备连接使用模拟会话，未做实体电视投屏、Android APK 或全量测试。

最终前端回归 25 个文件 209 项通过。GitHub 分支和标签核验通过，源站 336 个文件逐一相同，公网入口、服务工作线程、脚本与样式一致。后端健康，重启计数为 0。回滚使用 `/opt/reader/backups/web-player-back-20261225-16ba8d0-20261225-040216` 下的 web 和 player 两个目录。

### 手机端书架、书源和搜索（2026-12-25）

- 书架复用 `useShelfMotion` 已有的视图比较结果。再次选择当前筛选项或提交相同关键词时，不新增历史记录，也不跳过滚动位置恢复。删空输入框后仍可清除已生效的筛选。
- 书源页在当前历史记录保存书源和已提交的关键词，保留返回来源。切换标签不重复查询，移除关键词时取消未完成请求并清理结果。指定书源失效时，不向默认书源发送该搜索词。链接只恢复书源和关键词，不保存高级筛选或翻页位置。
- 搜索页在输入法组词期间暂停自动查询，清除后焦点留在输入框。保留手动搜索在线来源的规则。窄屏标签布局放在 `reader-custom.css`，复用现有图标按钮和翻译。
- 上游若提供等价行为，先跑 `shelf-reading-state`、`sources-flow` 和 `source-search-bridge`，再删除相应定制。以 `6933d78` 为基准，已有生产文件差异仍为 111 个，增删合计从 8491 行变为 8586 行。

以 `6933d78` 为合并基准，向 `b2b7330` 逆向预演。与 `b007e7e` 相比，冲突文件仍为 59 个，冲突块从 143 增至 145。新增两处紧邻历史翻译改动。合并 `ShelfPage` 时保留已应用查询也能清除的条件和上游翻译键，合并 `SourcesPage` 时确认输入框仍有可访问名称，避免标题与标签重复显示。此预演不预测未来冲突数。

本地提交 `ea0f0a6`、`ef7b2f9`、`27469ed`。Web 类型检查、生产构建和 15 个测试文件共 132 项通过。Chromium 与 WebKit 在 320 像素宽验证了书架历史记录、书源标签和清除搜索。应用回归有一次等待播放器退出全屏按钮超时，同一构建复跑通过，共 68 张截图。未做真机或全量测试，未发布。

## 必须保留或验证的定制

| 定制 | 维护入口与验证重点 |
| --- | --- |
| 封面本地优先 | `ui/use-cover.ts` 共享入口，账号/服务隔离；持久缓存先显示、联网后台 ETag 验证；304 不闪，断网可用，重连更新，403 不保留旧图；组件释放 Blob URL |
| 离线阅读与更新 | 离线登录、书架、缓存章节、恢复进度；网络挂起有时间预算；PWA 更新先保存本地进度，禁止清缓存来解决升级问题 |
| 小说缓存开书与位置确认 | 目录及落点正文均已缓存时直接打开本机内容，后台校验不替换当前正文；服务端位置更新且不同须询问，继续当前阅读会保存本次选择；关闭书籍、换源、账号切换后丢弃迟到响应，明确拒绝访问时停止展示 |
| 手动下载跨页继续 | AppRuntime 管理任务，面板只订阅；收起工具/回书架继续、重开附着同一任务；取消/清理无迟到写入，账号/服务隔离、同账号令牌更新保留；中断范围恢复且复用已缓存章节。详见 [后台下载契约](docs/reader-background-downloads.md) |
| 首屏与共享入口 | 繁简选项不静态加载转换字典；恢复账号先显示页面、后台校验且撤销时退出；React 书籍列表刷新穿过 API 缓存；详情封面复用 useCover，远端目录请求优先。主线等价覆盖后再退掉对应补丁 |
| 手机阅读 | 默认沉浸、中间显隐工具栏、正文操作继续阅读；对话框阻断背景操作；取消/双指/失焦不翻页；连点跨章有序、拖动不提前提交进度 |
| 小说/TXT 与 EPUB 排版 | 小说逐行分页及短末页、EPUB 列分页、字体/视口变化保持位置；繁简转换、正文设置、高亮与朗读位置 |
| 外观与书架 | 个人阅读主题、纸纹、亮度和玻璃选项；紧凑书架、分组、排序、位置动画与离线移除 |
| 书源 | 主力/备用搜书与换源、目录与正文获取、插件运行环境；API 参数校验和账号隔离保留 |

上游如果已经完整覆盖某项定制，先用对应回归证明，再删除重复代码。不要用整份旧文件覆盖新版；对不再适用的上游实现，记录原因并保留相应测试。

## 同步前：保存和固定版本

每周检查一次更新，按变化量安排同步；重大修复可提前。没有配置自动合并或自动部署任务。

1. 确认工作区、分支、远端正确；未提交工作先按功能提交，私有环境、数据库和运行数据不得入库。
2. 确认当前发布点与插件版本，保存本地回退副本；有 origin 时推送已验证提交和回退标签。
3. 获取主线，更新纯镜像分支，并固定本次整合的上游 SHA：

```sh
cd /home/ubuntu/codex/reader-main-merged-20261023
git switch custom
git status --short --branch
# 下面应无输出；有输出时先整理并提交，不能继续直接 merge。
git status --porcelain
git fetch --no-tags upstream main
git switch main
git merge --ff-only upstream/main
git switch custom
git rev-list --left-right --count custom...upstream/main
git log --oneline custom..upstream/main
git rev-parse upstream/main
```

回退标签采用唯一名称，例如 `custom-before-upstream-20261028`；不得覆盖已有同名标签。

## 在独立 worktree 合并

以下日期、路径、上游 SHA 每次替换成实际值。上游 SHA 用上一步的完整输出固定，避免验证中途目标改变。

```sh
git tag custom-before-upstream-YYYYMMDD custom
git worktree add -b sync/upstream-YYYYMMDD ../reader-sync-YYYYMMDD custom
cd ../reader-sync-YYYYMMDD
git merge --no-ff --no-commit <固定的上游SHA>
git diff --name-only --diff-filter=U
```

冲突处理顺序：接口和权限 → 缓存/账号边界 → 阅读/进度 → 书架与样式 → 测试/文档。语法合并成功不代表行为正确；重点检查同一功能是否变成两套缓存、两个事件处理或两条保存路径。

逐文件解决并 `git add <文件>`；删除临时 `.rej`，检查没有残留冲突标记。需要放弃这次整合时，只在整合工作树运行 `git merge --abort`；主 custom 分支和线上仍保持原版本。

## 验证门槛

建议使用 Node 24（与主线 CI 一致）、锁文件和独立测试数据；不连接正式数据库。新 worktree 首次安装：

```sh
npm ci --prefix server
npm ci --prefix web
npm run typecheck --prefix server
npm test --prefix server
npm run build --prefix server
npm run typecheck --prefix web
npm test --prefix web
npm run build --prefix web
sh android/scripts/check-shell.sh
```

需要真实媒体文件的测试若跳过，单独记录原因；测试超时先判断是资源争用还是行为问题，不通过放宽断言掩盖失败。

网页/阅读变更另跑以下本地 fixture，禁止用测试账号请求正式服务：

```sh
node web/tools/ui-review/reader-touch.mjs
node web/tools/ui-review/book-cover-cache.mjs
node web/tools/ui-review/novel-cache-open.mjs
node web/tools/ui-review/manual-background-download.mjs
node web/tools/pwa/smoke.mjs
node web/tools/pwa/startup.mjs
node web/tools/ui-review/react-app.mjs
node web/tools/ui-review/source-discovery.mjs
npm run ui:sources --prefix web
```

检查手机/桌面截图、页面错误和横向溢出；覆盖 Chromium/WebKit、小说和 EPUB、翻页取消、封面缓存、离线重开、账号切换、进度及 PWA 更新。涉及安全区/旋转时另做对应检查。浏览器模拟结果须注明；iPhone 真机与完整 Android APK 未测时不可写“全部平台通过”。

## 完成同步、备份和发布

1. 在整合分支完成 merge commit，消息包含上游 SHA 和保留的主要定制。确认没有未解决冲突、工作区干净。
2. 在本文追加本次同步记录：上游版本、回退点、冲突及决策、测试结果/跳过项、插件版本、发布状态和下一次流程改进。
3. 回主工作区，只 fast-forward 到已验证整合分支：

```sh
cd /home/ubuntu/codex/reader-main-merged-20261023
git switch custom
git merge --ff-only sync/upstream-YYYYMMDD
git merge-base --is-ancestor upstream/main custom
git rev-list --left-right --count custom...upstream/main
# 最后一项为 0，表示本次已没有未吸收的上游提交。
```

4. origin 接入后执行 `git push -u origin custom`、`git push origin main` 和 `git push origin <本次回退标签>`；失败时保留本地提交，不强制覆盖远端。只有确认 origin 属于自己，才设置 `custom` 跟踪 `origin/custom`；不要跟踪 `upstream/main` 来代替个人备份。
5. GitHub 上游 Release 工作流默认目标为 `hectorqin/reader-pro`，个人 fork 未配置自己的镜像目标与凭据前，不触发镜像发布；例行同步只推送 custom/main 和非 `v*` 的回退标签。
6. 同步提交和线上部署分别记录。部署前核对本机 `web/.env.production`、当前线上版本、数据/插件兼容性并备份；包含拆包或新资源时发布完整构建，不能只替换入口 JS。验证 HTTP 健康和构建一致后再记录发布完成。
7. 线上回滚使用对应发布备份，源码共享后的撤销使用新提交（必要时 `git revert -m 1 <mergeSHA>`），不重写远端历史，不覆盖当前账号、书架或进度。
8. 整合记录和本地证据保存后，可移除干净 worktree 和已合入的临时分支。回退标签按实际保留策略处理，不在例行同步时批量删备份。

## 插件更新：2026-10-29（1.6.5）

- Reader前端及容器未改，网络小说插件已于北京时间21:57:59通过官方接口从1.6.4升级1.6.5。主力绑定已审核规则指纹；未知、规则变更或已知残章/串文来源不能靠旧开关和读取检查进入主力。正式七个主力全部保留。
- 近一周68份Hermes归档复核；四成功候选经真实插件归档回放，当前只有飞卢公开免费样书及qbtr末三章可读，两项新增仅作备用。思路客、必读403验证阻碍不新增为可用；iinbqg继续备用。qbtr修正日期当章节及作者前缀。
- 新锁定安装后154测试通过、无跳过，npm audit告警0。隔离Reader官方回退/升级、偏好与业务保留、空主力不扩池、备用搜索/入架/目录/末三章实读通过。正式账号、书架、笔记、绑定、源实例及进度、插件偏好哈希一致，文件与安装包匹配，健康ok。
- 安装包SHA256 `da9e04628f79023318c1e7f63c22c899a6745de7584bd913da16cbb8800687be`；回退备份 `/opt/reader/backups/plugin-hermes-quality-20261029-135751`。插件本机标签v1.6.5指向2480917，GitHub源码通过连接器保存并逐文件核对；Github标签/Release附件未上传。插件及此Reader记录的源码提交分开保存，不能把Reader前端发布点误记为本次插件包。
- 证据、包和完整回执：`../booksource-research/2026-10-29/`；Hermes库内追加 `codex-review/2026-10-29/REVIEW.md`，未改任务状态/原始证据/模型/调度/通知。单样书不保证全站、VIP或更新时效；没有重新抓取全部主力书站。

## 质量优化与发布：2026-10-29

- 已按“高内聚、低耦合、简单、健壮”复查 custom `0e5dbeb` 相对主线 `8ec588b` 的核心定制。问题、来源和处理依据见 [质量复查](docs/custom-quality-20261029.md)，未把过往已修复问题重复列为待办。
- 修复阅读链接迟到响应写入已切换账号的离线缓存；书源后台刷新保留编辑草稿；删除失败保留确认与重试，忙碌时阻止重复确认；暂停/设默认失败提示并可重试。新增 5 个用户行为回归，修复前均复现失败（包括未处理 Promise），修复后相关 40 项通过。
- 将纯结果合并移到已有 source-results，两页面共享使用；来源/类型读取统一使用 sourceQueries；删除无调用的旧详情 Sheet 及无消费者的目录状态/回调。运行源码净减 22 行，新增依赖 0，未引入新的架构层。
- 发布源码 `76e0b09abe4ed68bee06c0056c09bab4274d168a`，标签 `custom-release-quality-20261029`；上线前 custom 为 `0e5dbeb`，回退标签 `custom-before-quality-20261029`。后续本记录仅变更文档。main 未动，仍是纯上游 `8ec588b`。
- 最终前端类型检查及生产构建通过；完整 133 文件、1270 项 Vitest 和 29 项 Node 测试通过。使用 Node 22.23.1 和原锁定依赖，未运行 Node 24/远端 CI。
- 11 套实际浏览器验收全部通过：host-source-flow、source-discovery、host-extension-page、book-cover-cache、novel-cache-open、reader-touch、reader-text-fidelity、offline-sync、react-app、pwa-smoke、pwa-startup。真实本地 HTTP/SQLite/stdio 插件安装配置、目录/换源、手机/桌面 Chromium/WebKit 缓存/翻页/正文实体、离线提示/恢复及 PWA 进程重启均通过；整站 40 张截图、页面错误/溢出检查通过，人工复核手机配置和桌面搜书截图。
- Android 桥接 shell 检查通过；iPhone 真机和完整 APK 未测。此次未重跑未变更服务端的全套测试（上次发布 483 通过、7 缺媒体输入跳过），也未逐行审查全部影音/原生实现。主题/系统栏运行源码未变，未重复运行上轮已通过的专门矩阵。
- 北京时间 2026-10-29 20:59:12 完整发布前端 57 文件，保留旧哈希资源。入口 `assets/client-W2BSit1K.js`，样式 `assets/index-qIPFf6_R.css`；全部文件 SHA-256 与 HTTP origin 一致，HTML/SW/入口/CSS/manifest 与本机 HTTPS `/reader/` 一致，健康状态 ok。本机 HTTPS 采用回环解析且未校验证书，不代表公网 TLS/CDN 测试。
- 完整回退备份：`/opt/reader/backups/web-custom-quality-20261029-125912/web`；并发变更/构建摘要保护及失败自动回滚均启用，本次未触发回滚。服务端、Android 源码、容器、正式账号/书架/进度和插件均未变，reader-novel-web 仍为 1.6.4。
- 源码、回退和发布标签保存到个人 `wuxf1992/reader`，upstream 继续禁止推送。证据、构建、日志/截图、Git bundle 与部署回执位于工作区外 `../reader-assessment-20261029/quality-optimization/`。

## 同步与发布记录：2026-10-29（上游 8ec588b）

- 状态：已完成合并和上线；北京时间 2026-10-29 18:31:35 发布至 https://wuxf.top/reader/ 。
- 合并前 custom：`01a4caa23d413e9544a2fd081775cfa7d915439e`；回退标签：`custom-before-upstream-20261029-8ec588b`。此前个人 fork 接入和同步记录是历史状态，以本节为本次最终结果。
- 固定上游：`8ec588b7742ad77f8143f690ea392775c7c9c776`，相对共同祖先 `6c274a7` 吸收 12 个提交（含 merge）；合并提交 `13c3380`。独立 worktree 验收后 fast-forward 回 custom，custom 相对本次上游遗漏 0 个提交；main 保持纯上游。
- 上游变化涉及书源配置/日志/筛选、通用菜单和 Sheet、媒体管理界面、文本清理。25 个上游变更文件中 10 个与定制重叠，实际冲突为 SourceCatalogPage、SourcesPage、reader.css 三处。保留目录结果元数据合并与排序，接入主线错误去重；使用主线共享 ActionMenu，删除旧菜单状态及失效调用；合并菜单定位和滚动区域。Sheet 紧凑高度使用主线规则，删除重复定制。
- 保留封面缓存、小说离线开书与位置确认、手机翻页及进度、主题、换源和离线同步提示去重；不增加另一套正文/缓存/保存路径。
- 回归发现并修复：HTML 实体经重复清理后丢失字面标签，改为在排版入口清理一次，流式未完成段落重新转义，离线原文和富文本图片/表格保持完整；书源保存失败保留草稿并提示；源类型选项在安装/更新/启停/卸载后立即刷新；书源页标签补齐方向键/Home/End 和窄屏选中项可见性。
- 浏览器工具适配当前独立源编辑页、安装 Sheet、操作提示、筛选菜单及 SSE 换源协议；真实 HTTP/SQLite/stdio 插件检查只使用本地独立数据，明确阻断正式站点请求，保留失败换源原正文和成功换源章节落点的断言。
- 环境：Node 22.23.1，server/web 分别新装锁定依赖；未运行 Node 24 或远端 CI。server 类型检查、构建通过；490 项中 483 通过、7 项缺少真实音视频/封面/字幕等媒体输入而跳过。web 类型检查、生产构建通过；完整 133 个文件的 1265 项 Vitest 和 29 项 Node 测试通过。
- 浏览器：12 套发布检查全部通过：reader-touch、book-cover-cache、novel-cache-open、host-source-flow、source-discovery、host-extension-page、reader-unified-themes、reader-status-tint、offline-sync、react-app、pwa-smoke、pwa-startup。覆盖 Chromium/WebKit 手机/桌面、正文与富文本、缓存重开、失败/成功换源、插件真实安装和配置、离线重试与恢复、PWA 多标签更新/挂起接口/离线进程重启。主题 120 次选择、系统栏 96 项及整站 40 张截图通过；人工查看手机/桌面设置、书库和插件配置截图。最终构建另跑 reader-text-fidelity 四组通过。
- Android 桥接 shell 检查通过；iPhone 真机和完整 APK 未测。服务端及 Android 源码未变，未重启容器、改正式数据或升级插件；reader-novel-web 仍为 1.6.4。
- 部署源码：`48397f17a9d9113a082b688fa1c48fb286d3eb0e`，发布标签 `custom-release-upstream-20261029`。后续维护记录提交只变文档；实际构建依据该标签。
- 发布完整 57 个文件，保留旧哈希资源；全部文件经 HTTP origin SHA-256 核对，HTML/SW/入口/CSS/manifest 经本机 HTTPS `/reader/` 核对，健康状态 ok。入口 `assets/client-CcBwNjrf.js`，样式 `assets/index-qIPFf6_R.css`。HTTPS 使用回环解析并忽略本机证书校验，因此不代表公网 TLS/CDN 验证。
- 上线前完整备份：`/opt/reader/backups/web-custom-upstream-merge-20261029-103135/web`。发布脚本包含并发修改保护、构建摘要保护和失败自动回滚；当前未触发回滚。回滚只恢复前端，不覆盖账号/书架/进度。
- custom/main 及本次回退标签已普通原子推送到个人 `wuxf1992/reader`；发布标签随本节维护记录推送。原作者 upstream 保持禁止推送，未创建上游 PR 或触发镜像发布。
- 预审及完整验收/构建/发布回执保存于工作区外 `../reader-assessment-20261029/merge-feasibility/` 和 `../reader-assessment-20261029/upstream-merge-release/`。下次沿用固定上游、独立 worktree 和实际浏览器任务验证；合并后优先检查文本清理次数、插件缓存失效以及已迁移组件的旧调用。

## 个人 fork 接入：2026-10-29

- 用户已创建 [wuxf1992/reader](https://github.com/wuxf1992/reader)，GitHub 连接器确认当前账号具备 push/admin 权限。
- `origin` 读取地址为 `https://github.com/wuxf1992/reader.git`，推送地址为 `git@github.com:wuxf1992/reader.git`；原作者 `upstream` 的禁止推送设置保持不变。
- 已读取 origin/main（`8ec588b7742ad77f8143f690ea392775c7c9c776`），纯主线 `main` 从 `6c274a7` 快进到该点。custom 暂未合并本次新增的 12 个主线提交；本次仅接入个人备份，不改变线上源码。
- HTTPS 推送预检因缺少 Git 认证失败；连接器权限不能自动提供给本机命令行。已生成本仓库专用 SSH 密钥，私钥在仓库之外的受限目录，未纳入 Git；仓库本地 core.sshCommand 只选用该身份，并使用已核对官方指纹的 GitHub 主机公钥。
- 用户已添加仓库专用部署公钥并允许写入，SSH 推送验证通过。北京时间 17:05 使用原子 push 上传 custom 完整历史及 5 个 custom 回退/发布标签；main 与 origin/main 保持一致，未强制覆盖远端。全部 7 个引用 SHA 已逐一核对；custom 已跟踪 origin/custom。
- 定制代码及原始提交历史已保存到 GitHub，不再只有本机备份；维护记录更新也推送至 origin/custom。今后功能提交留在 custom，验证后普通推送；main 保持纯上游，发布标签只指向实际部署源码。远端引用核验回执保存于 `../reader-assessment-20261029/origin-backup/`。

## 同步记录：2026-10-28

- 同步前 HEAD：`03111b7`；新增 5 个检查点提交，保存换源、离线、手机交互、封面及已有维护记录。合并前检查点：`5930855`。
- 回退标签：`custom-before-upstream-20261028`；源码/历史备份位于工作区外 `../reader-assessment-20261028/custom-sync/`，不纳入远端源码。
- 整合 merge commit：`74f0ab708661cbe8fd12fcba14549051b5cba102`。
- 本次固定主线：`6c274a75e2375a1e079cda2d320cf1277cf6515c`，吸收 34 个上游独有提交（含 merge）。
- 10 个冲突文件。保留账号隔离的共享封面缓存，采用主线封面占位色和加载骨架；保留定制逐行分页、快照拖动和翻页队列，适配主线列对齐/高亮重绘；保留书架布局和动画，接入主线滑动状态切换；采用主线拆包、PWA/Sheet 及样式令牌改进。
- 兼容修复：旧构建为固定 JS 入口附加查询参数，与主线懒加载导入的无参数入口形成两个模块实例。JS 入口和 CSS 均改为 Vite 哈希文件名，HTML、懒加载与离线 precache 使用同一 URL；删除旧查询参数改写，恢复上游标准 PWA 构建插件，并同步 Android 资源检查与相关工具。增加构建/列边界回归，避免双 React 实例及离线漏缓存。
- 校验环境：本机 Node 22.23.1，主线 GitHub CI 配置为 Node 24；本次未运行远端 CI 或完整 APK 构建。
- 网页：标准完整测试 127 个文件、1225 项 Vitest 与 29 项 Node 测试通过；随后新增列边界回归并适配缓存构建，连同相关测试 77 项通过。最终类型检查和生产构建通过。
- 服务端：类型检查、构建通过；490 项中 483 通过、7 项真实媒体文件测试因缺少输入跳过，无失败。
- 浏览器：Chromium/WebKit 手机和桌面小说/TXT、EPUB 跟手翻页、取消、原生滚动、连续翻页及 8 组工具栏切换通过；封面在 1500ms 校验响应前显示本地缓存，更新时无占位帧；整站 40 张截图检查通过，无页面错误/横向溢出。iPhone 真机未测。
- PWA：根路径及嵌套路径安装/多标签更新/离线 API 隔离通过；Chromium/WebKit 的挂起书架/元数据/全部 API、离线事件、过期令牌/502、浏览器进程重启后恢复书架/章节/本地进度均通过，最终完整流程退出码 0。
- Android：桥接 shell 与实际哈希入口资源装载检查通过，未构建完整 APK。
- 样式：主线令牌测试通过；缺陷扫描的两条侧边框提示属于既有批注/校对定位标记，保留其语义。
- 插件配套版本：`reader-novel-web` 1.6.4，源码已推送到 `wuxf1992/reader-novel-web` 的 `3b7adc4`；145 项测试通过。本地 `.tgz` 已核验，版本标签仅在本地，GitHub Release 附件未上传。后续步骤见插件 `RELEASING.md`。
- 发布状态：本次进行源码同步与维护流程落地；线上仍为本次同步前已发布的封面缓存版本，未改正式数据。
- 下次改进：沿用功能提交；每次记录新增或删除的定制。定制代码遵循主线现有令牌和组件，减少样式冲突；共享修复在验证等价后逐项移除重复实现。

## 定制记录：2026-10-29 小说缓存开书与位置确认

- 网络小说已有目录和落点章节缓存时，直接显示本机正文与位置；目录、内容整理规则、服务端进度在后台并行校验。后台下载好新版落点正文后再保存新目录，失败保留可读缓存；不替换当前正文。
- 服务端记录更新且位置不同，复用 `ConfirmSheet` 展示本机与同步位置，确认后跳转；继续阅读、关闭或 Escape 保留当前位置并记录本次选择。不能用阅读百分比大小判断新旧，另一设备回看前文也可能是最新记录。
- 关闭书籍、换源、刷新和切换账号后中止或丢弃迟到响应；服务端明确返回访问拒绝时停止展示缓存正文。未缓存的落点仍走原有获取流程，本次不扩展其他格式的缓存开书策略。
- 修正 compact 确认面板的正文高度及手机阅读面板尺寸覆盖；弹窗出现前清除本次恢复提示，避免遮挡位置说明和选择按钮。
- 验证：相关 192 项回归通过；提示清理后再次运行章节阅读和阅读控件 104 项通过，类型检查和生产构建通过。Chromium/WebKit × 390/1120 宽度均在挂起元数据响应时约 194–384ms 显示缓存正文；继续本机、确认跳转、完整位置说明、按钮可见及面板尺寸断言通过，无页面错误。PWA 根路径/嵌套路径更新检查、Chromium/WebKit 离线启动完整流程通过。iPhone 真机未测。
- 发布策略：从当前线上对应的 `5930855` 建立 `hotfix/novel-cache-20261029`，只带入本次修复；原始基线重建产物与线上逐文件一致。完整上游整合继续留在 custom，发布结果与回退备份另行记录。
- 已于北京时间 2026-10-29 09:06 发布：custom 功能提交 `5ec0238c5b3ac94a97e475866ff3b4089706b99e`，线上对应回移提交 `28e6d4ea714c23f12218d3b30f56c74e4cdb4bd4`，回退标签 `custom-release-novel-cache-20261029`。旧基线 compact 面板已有正确尺寸，回移不引入主线专用样式修复。
- 线上版本另验：65 项章节回归、生产类型检查/构建通过；Chromium/WebKit 手机及桌面缓存开书约 102–410ms，位置确认、面板可见性通过；适配旧资源文件名的 PWA 根路径/嵌套路径安装、即时更新、离线重开检查通过。
- 仅替换 `assets/client.js`、`index.html`、`sw.js`；完整前端备份为 `/opt/reader/backups/web-novel-cache-20261029-010626/web`。HTTP 与本机 HTTPS `/reader/` 的文件摘要均匹配构建，健康接口正常；未重启容器、未改正式账号/书籍数据。本机源站 HTTPS 检查不代表公网 CDN 或证书链验证。
- 本次证据与完整 Git bundle 保存在 `../reader-assessment-20261029/novel-cache/`；个人 Reader fork/远端 Git 推送仍待接入，已有插件仓库不受本次修复影响。

## 发布记录：2026-10-29 完整 custom 前端与审计优化

- 发布源码：`1719ab1d48eb0466907a2dc152697f3015d098ee`；标签 `custom-release-optimized-20261029`。北京时间 09:56 上线，前端现对应 custom 的完整发布点；`hotfix/novel-cache-20261029` 仅作历史记录，后续功能不在其上继续开发。
- 五项优化及独立提交见 [审计实施结果](docs/custom-upstream-audit-20261029.md#实施结果2026-10-29)。相对审计基线运行源码新增 64 行、删除 137 行，净减少 73 行，没有新增依赖。
- 当前入口 `assets/client-24UfHSVb.js`，806,461 B，Vite 报告 gzip 约 241 KB；字典留在阅读 chunk。完整网页 1242 项与 29 项 Node 测试通过，最后鉴权存储边界调整后相关 37 项和 29 项 Node 契约复核通过，最终类型/构建正常。
- Chromium/WebKit 手机/桌面小说缓存与位置确认、详情封面/目录、繁简/朗读/重开通过；96 项系统栏取色、40 张整站截图、PWA 更新及完整离线启动恢复通过；Android shell 契约通过。旧工具已适配默认沉浸、面板退出动画和局部主题。WebKit 重载时的两条同步请求中止警告单列在繁简检查结果，持久化与恢复通过。
- 完整旧前端备份：`/opt/reader/backups/web-custom-optimized-20261029-015655/web`。发布校验 57 个构建文件，替换/新增 50 个文件，保留旧入口与 CSS 供尚未更新的页面使用；HTTP 全量及本机 HTTPS 关键资源摘要匹配、健康接口正常，失败路径支持恢复备份。
- 服务端源码与上一前端发布点相同，本次没有部署后端、重启容器或修改正式账号/书籍/插件数据。插件源码维持 1.6.4。完整证据与 Git bundle 位于 `../reader-assessment-20261029/optimized-custom/`。
- 未测 iPhone 真机、完整 APK、远端 CI 与公网 CDN/证书链；Reader 个人 origin 仍未接入，本地 bundle 不等同于异机备份。

## 发布记录：2026-10-29 全局与阅读主题统一

- 发布源码：`83af5d4e08157934058ebd3ca19b27c41690f37b`；标签 `custom-release-unified-themes-20261029`。北京时间 10:53 发布完整前端。
- 保留 21 套自定义配色、5 种纸色和 4 套基础主题，统一放入共享目录；全局设置和阅读页共用状态、配色选择器及日间/夜间/跟随系统。旧设备阅读主题与日夜记忆一次迁移，新选择不再被旧字段覆盖。
- 主题设置移入 `shared/theme`，移除原媒体模块里的重复组件及无用卡片样式。颜色变化不重新分页；阅读外观首屏先显示字号、行距、亮度，主题目录默认折叠。字号、行距、亮度、位置和纸张纹理保留。
- 最终完整测试：129 个文件、1,241 项 Vitest 与 29 项 Node 检查通过，类型检查及构建通过。Chromium/WebKit 在 390×844 与 1440×768 下共 120 次主题选择通过，跨入口、重载、跟随系统、正文/弹窗/全局颜色一致；最终报告无页面异常、无导航取消警告。
- 96 项系统栏取色和渲染像素检查、40 张整站手机/桌面布局检查、PWA 根路径/子路径安装更新与离线检查通过。小说缓存优先开书及最新位置两种选择通过；挂起登录/目录/修订接口、离线进程重启及本地进度恢复通过；Android shell 契约通过。
- 旧前端备份：`/opt/reader/backups/web-custom-unified-themes-20261029-025332/web`。完整构建 `57` 个文件逐一匹配 HTTP，HTML/SW/入口/CSS/manifest 的本机 HTTPS `/reader/` 摘要匹配，健康接口正常。保留旧静态资源供已有页面更新；未重启容器，未修改后端、正式账号、书籍和插件数据。
- 入口：`assets/client-BVbdWtOY.js`；样式：`assets/index-CrBVdzV1.css`。源码、产物、截图、摘要与发布回执保存于 `../reader-assessment-20261029/unified-themes/`；迁移和下次合并的验收契约见 [统一主题说明](docs/reader-theme-presets.md)。
- 未验证真实 iPhone Safari/系统合成层、完整 APK、外网 CDN 与公开证书链；HTTPS 校验使用本机回环。个人 Reader fork 远端仍待接入，当前保留本机 Git 与 bundle 备份；插件维持已发布的 1.6.4。

## 发布记录：2026-10-29 离线同步提示去重

- 发布源码：`561d996ffe10d10f7c1a4241f4fad98b5afab2cd`；标签 `custom-release-offline-feedback-20261029`。北京时间 16:51 发布完整前端。
- 阅读页在同一次断网或相同同步错误期间只提示一次；提示自动消失或手动关闭后，后台重试及新增本地进度不再重开提示。成功同步后重新允许报告下一次故障；不同错误及登录失效仍按原流程处理。
- 同步前先检查系统连接状态，已知离线时保持 offline，不再切换为 syncing；进度继续持久保存在本机，联网事件触发自动补传，保留后台重试、拒绝计数与账号隔离。
- 52 项同步/阅读提示/通知回归通过，类型检查与生产构建通过；Chromium/WebKit × 390/1120 宽度验证提示过期、手动关闭、重复重试、离线进度保留与恢复补传、新一轮断网提醒，均无页面异常。PWA 根路径/子路径安装、离线重开、多标签即时更新与缓存清理检查通过。
- 旧前端完整备份：`/opt/reader/backups/web-custom-offline-feedback-20261029-085104/web`。57 个构建文件逐一匹配 HTTP 源站，HTML/SW/入口/CSS/manifest 的本机 HTTPS `/reader/` 摘要匹配，健康接口正常。发布失败路径自动恢复备份；保留旧资源供已有页面更新。
- 入口：`assets/client-DCuTYYCW.js`。证据、发布回执与源码备份位于 `../reader-assessment-20261029/offline-feedback/`。本次只发布前端，未重启容器或修改正式账号、书籍、插件数据。
- 未测 iPhone 真机、完整 APK、公网 CDN 与公开证书链；HTTPS 校验使用本机回环。

## 发布记录：2026-10-29 手动下载跨页面继续

- 发布源码：`3b7ac55af4943934c31a3ed0d950e30607a5ec5e`，标签 `custom-release-background-download-20261029`；北京时间 22:42 发布前端。开发回退点 `custom-before-background-download-20261029` 为 `4c5629a`，保留已同步主线 `8ec588b` 与插件 1.6.5。
- OfflineDownloads 由 AppRuntime 统一持有；收起阅读工具、返回书架或进入其他页面后任务继续，重开面板订阅同一任务和进度。任务仍按账号/服务隔离；切换账号或退出取消，同账号令牌更新保留。暂停、取消、清理与目录修订均等待或丢弃迟到响应，清理后不补回缓存。
- 重载或系统中断后保留章节范围，点“下载 / 继续”复用已缓存资源。WebKit 重载有时先记录网络中断错误，仍可按原范围续传；已完成任务不会因退出而变成暂停。工具文案明确浏览器锁屏/后台限制，维护与合并契约见 [后台下载说明](docs/reader-background-downloads.md)。
- 完整前端测试：135 个文件、1,285 项 Vitest 与 29 项 Node 检查通过；类型检查、生产构建及 Android shell 契约通过。新增失败→通过回归证明关闭工具不再中止下载；覆盖运行中重取、范围恢复、资源复用、账号/服务切换、取消/清理/目录修订及已完成状态保留。
- 9 组浏览器验收通过：手动后台下载、自动预缓存、翻页/取消、封面缓存、小说缓存开书和位置确认、离线同步提示、PWA 根路径/子路径更新、离线浏览器进程重启、整站 40 张截图。覆盖 Chromium/WebKit 手机及相关桌面流程；旧脚本适配默认沉浸操作，并在上下文关闭后释放迟到 fixture 响应。
- 旧前端备份：`/opt/reader/backups/web-custom-background-download-20261029-144223/web`。57 个构建文件逐一匹配 HTTP 源站，HTML/SW/入口/CSS/manifest 的本机 HTTPS `/reader/` 摘要匹配，健康接口正常；发布异常路径自动恢复。保留旧静态资源供已有页面更新。
- 入口 `assets/client-CfgJPzCn.js`；样式 `assets/index-qIPFf6_R.css`。证据、源码/产物摘要、截图、发布回执和发布源码归档位于 `../reader-assessment-20261029/background-download/`。仅替换前端，未重启容器、未修改正式账号、书籍、插件或媒体数据。
- 未做 iPhone 真机锁屏、完整 Android APK 或公网 CDN/证书链检查；HTTPS 校验使用本机回环。系统挂起网页后不能承诺继续执行，原生持续后台下载不在本次范围；服务端没有改动，未重复执行完整服务端测试。

## 历史：2026-10-09 同步记录

以下是当时从 `5c59cae0` 合并到 `875fec84` 的交付记录，不表示当前分支或当前依赖状态。

## 本次兼容处理

- 将阅读组件及本地交互测试接入 React，保留文字分页、翻页队列及恢复定位。
- 保留八种主题、主题分组及原有日夜配对、去边框切换按钮和设置面板样式。
- 保留自动预缓存、缓存数量配置、目录“已缓存”标记及工具面板外部点击关闭。
- 新书架页面保存离线镜像；离线时按本账户缓存展示书架，直接书籍链接也能恢复。
- 书源获取成功后清除新的 React 书架查询缓存。
- 登录先加载对应账户的离线数据，再进入阅读页面；保持当前链接及默认书架入口。
- 服务端无数据库结构、依赖锁文件和容器运行环境变更；新镜像基于现有运行镜像替换本次编译产物。

上线前备份：`/home/ubuntu/codex/reader-ui-backups/main-sync-20261009`。包含旧网页、源码包、Compose 配置及一致性 SQLite 备份；备份仅保留在本机。

## 验证结果

网页：110 个测试文件、888 项 Vitest 测试及 29 项 Node 测试通过。服务端：474 项通过，0 失败；7 项真实媒体文件测试在宿主机因未配置测试环境变量跳过，随后在实际运行镜像中设置 FFmpeg 测试环境，补跑 8 项（含其中 1 项已有测试），全部通过。

Chromium / WebKit 的手机与桌面预缓存、目录回归通过。真机 iPhone 尚未验证。上游生产依赖审计仍报告 4 个高危及 1 个严重项目，本次保留上游锁文件，未做跨主要版本的依赖升级。

主题浏览器检查：Chromium / WebKit 共 24 组场景通过（4 个新增主题 × 3 个屏幕宽度 × 2 个引擎），原生四主题一排及日夜配对均检查。WebKit 有 1 次已知 ResizeObserver 循环警告，无其他页面异常；面板动画结束后再测量标题位置。

React 全流程浏览器回归已通过，40 张手机 / 桌面截图，无页面异常；覆盖书架、书库、书源、阅读、影音浏览、收藏分页、实际视频播放、迷你播放器返回、媒体库创建编辑、成员权限和浏览器前进后退。

线上 JS、CSS、Service Worker 与本次构建字节一致，HTML 资源版本一致，API 健康正常；账号、书籍、插件和媒体索引数量与一致性备份核对无减少。

## 发布记录：2026-11-03 书架手机点击被操作菜单拦截

- 发布源码 `2e7e5718832607618d84a47419c81f02dcc93cff`，标签 `custom-release-shelf-tap-20261103`。手机粗指针样式的 book-more::before 以整张卡片为定位容器，覆盖封面与标题；书架按钮已有 44px 点击区域，取消该多余透明层，保留操作菜单。
- 按要求简单验证：修复前实际手机命中测试失败；修复后 8 项相关书架测试、类型检查/生产构建、Chromium/WebKit 手机和桌面共 4 组封面/标题命中、直接阅读和标记菜单检查通过。未重复运行全量测试，未做真机验证。
- 已发布前端，57 个文件匹配 HTTP 源站，本机 HTTPS 关键资源摘要与健康检查通过。旧前端备份 `/opt/reader/backups/web-custom-shelf-tap-20261103-125335/web`；回退标签 `custom-before-shelf-tap-20261103`。证据 `../reader-assessment-20261103/shelf-open/`。

## 整合与验收：2026-11-05 上游及手机阅读设置

- 固定上游 `dc6cbf5b2adbb5114fd2fa2fe434bb213408738e`，相对上次 `8ec588b` 有 67 个提交，306 个变动文件；与定制交集 64 个文件。独立 worktree 合并，保留 custom 长期历史，main 为纯上游镜像。回退标签 `custom-before-upstream-20261105-dc6cbf5`，原始 Git bundle 在 `../reader-assessment-20261105/before-merge.bundle`。
- 阅读底栏与设置收拢，手机常用亮度、字号、配色首屏可达；四个详细入口固定底部。共享 Sheet 的标题/抓手下拉关闭，保留短拖/取消、输入/滚动、忙碌和嵌套面板保护。详情及下次合并契约见 [阅读设置](docs/reader-settings.md)。
- 上游离线时长队列补充账号/服务器作用域和迟到上报保护；保留阅读位置、封面缓存、小说缓存开书、手动后台下载、统一主题、紧凑书架和书源草稿。移除已无调用的旧 text renderer、CSS 生成器及多余入口/选择器，无新增依赖。完整审查见 [Ponytail review](docs/custom-upstream-review-20261105.md)。
- 完整前端 144 文件/1,376 项 Vitest、18 项 Node 契约通过；服务端 501 项中 494 通过、7 项缺少媒体输入跳过，随后 8 项真实 FFmpeg 补测全部通过。前后端类型检查、构建、Android shell 契约通过。
- Chromium/WebKit 设置小屏/手机/桌面、实际下拉、30 项配色和 120 次跨入口选择通过；96 项取色、正文保真、翻页、封面/小说缓存、离线同步、跨页下载及中断续传、真实后端插件书源流程、整站与 PWA 更新/离线重启通过。下载夹具在主动重载和断网时有两条 WebKit 时长请求中止，单列诊断，恢复检查通过。
- Node 24 候选容器鉴权和统计接口验收通过；正式数据库的私有一致性副本运行两次迁移，29 张既有表内容不变，新增时长/历史两表；旧镜像可打开迁移后结构。保留现有网络小说插件 1.6.6，正式上传策略维持仅管理员。
- 未验证 iPhone 真机/锁屏、完整 APK、远端 CI，未重新进行依赖漏洞审计；Vite 原有大 chunk 警告保留。正式发布的源码、镜像、备份与摘要以紧随其后的发布记录和 `../reader-assessment-20261105/publication.json` 为准。

## 发布记录：2026-11-05 上游与紧凑阅读设置已上线

- 发布源码 `23ee384aeb48ad4a0dce549f4fce0b8b9b976229`，标签 `custom-release-upstream-settings-20261105`；镜像 `reader-github:upstream-settings-20261105-23ee384`。个人 GitHub 的 custom/main 与回退、发布标签已推送。前端入口 `assets/client-BR59YRxQ.js`，样式 `assets/index-C8ZHLX1x.css`。
- 北京时间 2026-11-05 17:48 完成服务端和完整前端发布。完整停服备份 `/opt/reader/backups/upstream-settings-20261105-094650`，含 Compose、原书目录、旧前端和官方校验通过的成对数据库/签名密钥/插件/缓存；36,200 个数据文件、851,917,000 字节。第一次只读挂载备份失败，自动恢复旧服务；改用 Reader 用户及允许 SQLite 临时日志的挂载后重新完整备份、验证及发布。
- 60 个构建文件逐一匹配 HTTP 源站；公网 HTTPS 证书校验正常，HTML/SW/入口/CSS/manifest 摘要一致。保留 70 个旧资源供尚未更新的页面使用。服务健康、阅读及媒体数据库完整性/外键通过，既有账号/书籍/笔记/书源/插件身份均保留，已启用插件仍为 1.6.6。上传策略维持仅管理员。
- 发布脚本在失败时恢复旧镜像及前端，保留最新数据库，禁止用旧进度覆盖新进度。旧镜像已验证能打开新增表结构。清理本次临时运行容器和私有迁移副本；保留正式备份、Git bundle 和测试证据 `../reader-assessment-20261105/`。

## 布局修复与验收：2026-11-05

- 首页收回为最近一本续读，即使接口返回多本也只呈现第一本；媒体续播和书架保持原行为。阅读底栏和常用配色按实际按钮数量等分可用宽度，详细入口按容器宽度自动排列，不再留下被删除按钮的空位。
- 阅读设置的滑块采用标签/弹性滑块/右对齐数值，开关采用弹性说明/右侧开关，分段选项使用完整一行和至少 44px 点击高度；返回位于标题左侧。手机面板按内容自然增高并受动态视口及安全区约束，内部滚动，桌面保持抽屉。依据及维护契约见 [阅读设置](docs/reader-settings.md#自适应布局与续读验收)。
- 首页回归先证实旧实现失败；修复后 87 项首页/阅读设置/拖动/主题/朗读/样式引用测试、类型检查和构建通过。Chromium/WebKit × 320/390/768/1440 共 8 组覆盖一本续读、底栏位置等分、全部详细设置无横向溢出、触控尺寸、数值生效/重载保留及下拉关闭；PWA 根路径和子路径更新/离线检查通过。
- 本次仅更新网页。未重复运行服务端或全量网页测试，未测真机；自动布局扫描器启动时权限不足，改用浏览器几何断言和手机/桌面截图核对。证据位于 `../reader-assessment-20261105/layout-fix/`，发布回执另记实际源码与备份。

### 布局修复发布回执

- 发布源码 `c725023a37edbf4b315412ac122d7479bd86d289`，标签 `custom-release-reader-layout-20261105`；回退标签 `custom-before-reader-layout-20261105`，均已推送个人 origin。北京时间 2026-11-05 18:10 发布完整前端。
- 旧网页完整备份 `/opt/reader/backups/web-reader-layout-20261105-101040`。60 个构建文件逐一匹配 HTTP 源站，HTML/SW/入口/CSS/manifest 匹配公网 HTTPS 并校验证书；健康正常，保留旧资源供已打开页面继续使用。入口 `assets/client-CguISffI.js`，样式 `assets/index-CEMFLGL7.css`。
- 仅更新前端，未重启服务或更改数据库、账号、书籍和插件；后端镜像仍为此前验证的 `reader-github:upstream-settings-20261105-23ee384`。回执与最终截图位于 `../reader-assessment-20261105/layout-fix/`。

## iPhone PWA 面板与底栏修复：2026-11-05

- 用户真机截图暴露此前未覆盖的独立应用模式：PWA 旧规则 `inset: 20vh 0 0` 将阅读设置的顶部和底部同时固定，自动高度仍被拉长。阅读设置明确仅固定底部，内容不再撑满空闲空间，保留长内容内部滚动。
- 底栏顺序改为目录、朗读、日间/夜间、设置。两行内容自然确定高度，页码跟随真实高度；通过 `ResizeObserver` 观察包含内边距的 border-box，安全区改变时也能更新。底部间距取普通留白与系统安全区的较大值，不再相加；不删除 Home 手势安全区，不修改正文留白偏好。
- 先复现旧版失败：390×844 模拟 PWA 有 156.52px 面板多余空白、13.6px 底栏空闲高度，并额外叠加 6.4px 普通底边距。修复后面板/底栏空闲高度约为 0，PWA 底部保留 34px 安全区；动态变为 50px 后恢复，页码与底栏保持贴合。
- 144 项阅读设置/拖动/朗读/配色/阅读布局/样式引用测试通过，类型检查与构建通过。Chromium/WebKit × 普通模式及模拟 PWA 共 12 组布局/持久化/30 项配色/真实指针或触摸拖动通过；96 项系统取色（含渲染像素）、小说/EPUB 翻页与取消、PWA 根路径/子路径更新及离线通过。
- 网络依据及下一次合并约束见 [iPhone PWA 与底部安全区](docs/reader-settings.md#iphone-pwa-与底部安全区)。本次仅前端修复；未重复服务端或全量网页测试，模拟独立模式不是 iPhone 真机复验。证据 `../reader-assessment-20261105/iphone-fix/`。

### iPhone 修复发布回执

- 发布源码 `c48edb57a3c2b1a44685e48fcc75f8817c65a5db`，标签 `custom-release-reader-iphone-20261105`，回退标签 `custom-before-reader-iphone-20261105`；个人 origin 的 custom 及两标签已推送。北京时间 2026-11-05 21:20 发布前端。
- 旧网页完整备份 `/opt/reader/backups/web-reader-iphone-20261105-132046`。60 个构建文件逐一匹配 HTTP 源站，HTML/SW/入口/CSS/manifest 匹配公网 HTTPS 且证书验证正常，健康接口通过。入口 `assets/client-DdlLtYWb.js`，样式 `assets/index-Ca9wb6BO.css`；保留旧资源供现有页面更新。
- 仅更新网页，服务未重启；数据库、账号、阅读进度与插件保持原样。发布失败路径可恢复完整旧前端。完整回执、修复前后截图及检查记录在 `../reader-assessment-20261105/iphone-fix/`；尚未由真实 iPhone 复验。

## 临时技能检查与数字字号：2026-11-05

- 临时加载 Impeccable audit、官方 Playwright CLI、Webapp Testing 服务器辅助脚本和 Ponytail Review；引擎/CLI 缓存均在 `/tmp`，未安装或升级全局技能。报告见 [临时技能检查](docs/reader-skill-audit-20261105.md)。
- 用户追加要求：字号改为整数档位，默认 20，16–44，每次加减一档；快捷入口与详细滑块一致。沿用原 fontScale 存储，原字号不突变，EPUB 版式层级保留。
- 检查复现并修复四项：横屏抽屉未避开侧面安全区；悬停文字对比度仅 1.66:1；设置图标按钮 40px 小于本项目 44px 目标；32px 根字号下滑条挤窄。分别复用安全区、语义文字令牌、最小触控尺寸与容器查询修正，没有新产品依赖。
- 150 项相关单元/组件/设计契约检查、类型检查与构建通过。临时 CLI 8 条命令成功；技能流程 12 组场景与既有设置 12 组回归均通过；另以 Chromium 合成触摸及 WebKit 指针验证放大界面下的原生滑条实际生效。键盘焦点、Escape、短视口输入、PWA 根/子路径安装更新与离线均通过。
- Impeccable 仅有两条引用文字侧线告警，经上下文核对为语义标记而非卡片装饰，保留。真实 iPhone、软件键盘切换、OS 动态字号、完整无障碍审计与低端机性能仍未覆盖；缩小视口不能等同于真键盘。
- 本次为前端发布；证据与前后截图保存于 `../reader-assessment-20261105/skill-fontsize/`，实际发布源码与备份见后续回执。

### 数字字号与技能检查发布回执

- 发布源码 `fb668c4c02675e8a5923afe408caef80d36e5545`，标签 `custom-release-reader-fontsize-20261105`，回退标签 `custom-before-reader-fontsize-20261105`；个人 origin 已备份。北京时间 2026-11-05 21:56 发布完整前端。
- 旧网页完整备份 `/opt/reader/backups/web-reader-fontsize-skill-20261105-135641`。60 个构建文件逐一匹配 HTTP 源站，HTML/SW/入口/CSS/manifest 匹配公网 HTTPS 并校验证书，健康正常。入口 `assets/client-8-Wn2G9s.js`，样式 `assets/index-CJDxszAT.css`；保留旧资源供已有页面继续使用。
- 仅更新网页，未重启服务或更改账号、书籍、进度与插件数据；失败路径可恢复旧前端。临时工具和 npm 缓存已清理，全局技能未安装或升级；审计报告与证据保留。

## 朗读遮挡与正文点击修复：2026-11-05

- 发布源码 `ee5073fd1488d8d9587a42cf67e62dd8f3b6bea2`，标签 `custom-release-reader-speech-tap-20261105`；回退标签 `custom-before-reader-speech-tap-20261105`。北京时间22:21发布前端。
- 朗读栏恢复纵向两行并拉伸到可用宽度，避免播放按钮挤压到进度行。控制栏显示时，正文单击只收起并返回；隐藏后下一次单击才按点击分区翻页/跳章，保留设置/目录阻断、滑动与硬件按键导航。
- 两项修复前回归均先失败：手机朗读控制挤在进度行同一高度；右侧点击收起后仍执行next。修复后149项相关测试、类型检查/构建通过；Chromium/WebKit手机模拟PWA与桌面共4组验证朗读开始/暂停/继续/停止、按钮几何与首次收起后不翻页。既有小说/EPUB真实触摸或指针跟手、取消、对话框阻断及PWA根/子路径更新与离线检查通过。
- 旧前端备份 `/opt/reader/backups/web-reader-speech-tap-20261105-142103/web`；60个产物匹配HTTP源站，HTML/SW/入口/CSS/manifest匹配公网HTTPS并校验证书，健康正常。入口 `assets/client-D2b2Uxiu.js`，样式 `assets/index-C8KYplhA.css`。保留旧静态资源供已有页面升级；仅前端，未重启服务或修改账号/书籍/进度/插件数据。
- 证据 `../reader-assessment-20261105/speech-tap/`；语音使用浏览器测试替身，未测真实iPhone或系统/HTTP/Android音频引擎，未重跑全量网页或服务端测试。

## 设置滚动穿透修复：2026-11-05

- 发布源码 `7831e5cecd297a80efd535e3811875e1ec7371ed`，标签 `custom-release-reader-sheet-scroll-20261105`；北京时间22:52上线。共享Sheet拦截无可滚动内容或已到边界的纵向触摸/滚轮；保留内部/嵌套滚动、水平滑块、轻微抖动点击及缩放。正文拉章同时检查模态状态，已开始手势也不能在面板后触发翻章。
- 按要求简单测试：133项相关测试、字体/朗读设置的Chromium/WebKit手机/桌面共8场景、PWA根/子路径更新与离线通过。Chromium手机使用原生触摸，其他环境补事件或桌面滚轮；WebKit调整字号时既有ResizeObserver通知单列处理，其他页面错误仍失败。未做真机或全量测试。
- 60个构建文件匹配HTTP源站，关键资源匹配公网HTTPS且证书/健康正常；旧前端备份 `/opt/reader/backups/web-reader-sheet-scroll-20261105-145235/web`，回退标签 `custom-before-reader-sheet-scroll-20261105`。仅前端，未重启服务或修改正式数据。证据 `../reader-assessment-20261105/sheet-scroll/`。

## 源码同步与验收：2026-11-11（上游 67c4fbb）

- 本次范围为源码合并及个人 GitHub 备份，**未部署线上**。固定上游 `67c4fbb2abe2a71fc70d9361d69608b8b1dd42b8`，合并提交 `a748fd808ae7e784524e86d2e5d9140e1af3e761`；共同祖先 `dc6cbf5`，吸收 17 个上游提交、168 个变动文件，与定制交集 37 个文件，解决 21 个冲突文件。独立 worktree 整合并保留双方历史，main 保持纯上游镜像。
- 合并前 custom 为 `727c3864e0e14ea518d8c942f459b32d67c58746`；回退标签 `custom-before-upstream-20261111-67c4fbb`。已验证 Git bundle、差异预审、构建摘要、完整日志及浏览器回执位于 `../reader-assessment-20261111/`，整合候选在 `../reader-sync-20261111/`。
- 按用户要求以上游为基础，重叠处在共享实现上补回定制：接入扫描流式读取、PDF.js/Range、资源令牌、同步分页、媒体开关、全局搜索、错误提示、懒加载和滚动记忆；不恢复两套主题、设置、缓存或账号发布路径。
- CORS 同时保留封面 ETag/If-None-Match 与 PDF HEAD/Range/字节范围头；认证使用上游能力刷新和播放器按需初始化，补回缓存启动、3 秒验证预算、账号/服务边界和卸载取消。离线作用域仍只由登录路径选择；同步分页保留本地重读进度及待发送更新保护。
- 保留小说缓存优先开书和远端位置确认、迟到响应保护、手动下载跨路由继续、封面本地优先、统一主题/纸纹/亮度、整数 16–44 字号、紧凑设置与详细子页、PWA 安全区、下拉关闭、朗读两行和正文首次点击收起控制栏、书架分组/排序动画与离线镜像、主力/备用书源及草稿保护。额外的配色、预缓存数量和排序下拉框改用上游 Select；上游旧设置屏的折叠区由定制子页承担，不恢复旧面板。无调用的 SourceBookDetailSheet 继续删除。
- 浏览器验收发现并修复：登录验证后清理查询缓存会取消刚挂载页面的首批请求，改为显示新账号前清理，新增回归先复现失败再通过；定制 EPUB 列分页误用于固定布局 PDF，增加格式保护及 PDF paged 回归；旧原生排序样式叠加到 Select 外壳使手机书架过高，转用上游控件样式并保留首屏封面高度断言。
- server 类型检查、构建通过；538 项中 531 通过，7 项缺少真实媒体输入跳过，随后真实 FFmpeg 补跑 8 项全部通过，覆盖这些跳过项。web 类型检查、生产构建通过；完整 155 文件、1,450 项 Vitest 和 22 项 Node 检查全部通过。Android shell 契约通过。
- 最终 19 套浏览器验收均有正常退出回执：reader-touch、book-cover-cache、novel-cache-open、manual-background-download、reader-settings、reader-sheet-scroll、reader-speech-tap、reader-unified-themes、reader-status-tint、pwa-smoke、pwa-startup、react-app、pdf-layout、media-features、offline-sync、reader-text-fidelity、host-source-flow、host-extension-page、source-discovery。覆盖 Chromium/WebKit 手机/桌面、12 组设置与模拟 PWA、120 次统一配色选择、96 项系统取色、真实 HTTP/SQLite/stdio 插件流程；整站 60 张截图，无页面错误或横向溢出，并人工查看手机/桌面书架及手机 PWA 设置截图。
- PDF 首屏读取 66,729 / 8,389,801 字节；12 种布局、文本、跳页、离线字节、取消和生产 Worker 释放通过。310 个完整网页构建文件及 276 个服务端文件均记录 SHA-256，尚未发布到源站。
- 并行负载下曾触发 WebKit 缓存时间断言及一次离线导航等待失败；固定构建串行复验封面 189/455ms、缓存小说 124–486ms，原有 1 秒阈值未放宽，PWA 挂起请求/离线进程重启/刷新令牌异常/进度恢复通过。夹具适配上游 Select；主题导航等待请求稳定，设置夹具复用既有的“主动重载时、指定统计接口、WebKit”中止诊断规则，其他错误仍判失败。完整最终回执为 `final-verification.json`，初轮失败证据保留。
- 使用 Node 22.23.1 与锁定依赖；仅引入上游 pdfjs-dist 及传递依赖，保留 opencc-js。独立网络小说插件仍为 1.6.8（`69183cb`），未改容器、正式账号、书架、进度或插件数据。
- 限制：未验证真实 iPhone/锁屏、完整 Android APK、Node 24 或远端 CI；保留 Vite 大 chunk 警告。`npm audit --omit=dev` 仍报告 Web 6 项（5 high、1 critical）、server 6 项（1 high、4 moderate、1 low），涉及版本全部与合并前相同，本次未额外升级或判断实际可利用性。依赖审计与基线比对在验收目录保存。
- 个人 origin 备份范围为 custom/main 和本次非 `v*` 回退标签，不触发镜像发布。后续部署需另按本文核对生产配置、备份与数据库/插件兼容性，并发布包含 PDF.js 资源的完整构建。


## Ponytail 审查与正式发布：2026-11-11

- 用户授权在 Ponytail code review 通过后上线并上传 GitHub；继续以上游 `67c4fbb` 为基础保留个人定制。完整审查见 [Ponytail review](docs/custom-upstream-review-20261111.md)，结论 **Ship**。审查范围为 `727c386..a748fd8` 及发布修复，按现有个人实例、多账号/多标签及 SQLite/影音工作进程评估。
- 修复提交 `59f8d4d1cea94ab6f41530a851b100e2438fe026`：后台 flush 保存服务端返回的远端记录，只有记录持久化成功后才推进增量游标；发送确认保留旧下载游标，响应落盘失败后仍可重拉。另修复可选用户资料缓存写满时误退出有效账号，保留凭据并应用当前权限。共新增三个能在修复前复现失败的测试；未新增依赖。媒体浏览器 fixture 明确选择本地服务并阻断生产域名。
- 修复后网页全量 155 个测试文件、1,453 项 Vitest 测试和 22 项 Node 检查通过；关联 5 个文件 86 项回归、typecheck、生产配置 build 通过。修复未改变后端源码，沿用本次合并已通过的后端 typecheck/build、531 项默认测试及补齐七个依赖样本跳过项的八项真实 FFmpeg 检查；Android shell 检查通过。
- 当前发布包九项浏览器验收全部通过：offline-sync、media-features、react-app、manual-background-download、reader-touch、pwa/smoke、book-cover-cache、novel-cache-open、pwa/startup。Chromium/WebKit 均通过离线重启、挂起网络时开书和本地位置保留；未放宽原断言。早先合并的其余浏览器/排版验收记录仍有效。
- 实际候选镜像 Node v24.21.0 完成隔离注册/鉴权、资源令牌及 Range、旧客户端时钟下的增量同步、影音权限/独立工作进程、8 MiB 请求限制验收；Reader 业务进程 uid 100、有效 capabilities 为零。验收初次只读 books fixture 被既有入口脚本的 chown 拒绝；改为与生产一致的可写 fixture 后通过，生产挂载未改。
- 对正式数据的私有 SQLite 副本两次迁移通过，原有 reader 31 表及 media 32 表旧列记录哈希一致；旧镜像能读写迁移后的副本，两库 integrity/FK 通过。副本已清理，恢复备份另按正式停服流程创建。
- 第一次发布于北京时间 20:15 自动回退：严格设置全等校验发现上游 BusinessSettings 在启动时新增 `modules` 默认行（mediaEnabled/newUserMediaEnabled 均 true、revision 1）。核对后确认原有十组设置未改；保护条件仅允许该已知新增默认行，仍拒绝任何原有设置变化。保留旧应用恢复记录及首份已验证备份 `/opt/reader/backups/upstream-20261111-20261111-121520`，回退未覆盖最新数据库/阅读进度。
- 第二次发布于北京时间 **2026-11-11 20:17:05** 完成。实际源码 `59f8d4d`，镜像 `reader-github:upstream-20261111-59f8d4d`，镜像 ID `sha256:8cf437b101380db9b063176a86b82508459f434ef79cc4ab273cbc3375579180`。仅更新编译后的后端和完整网页，复用已核对依赖的既有运行镜像，未调整 entrypoint、Chromium 校准、Compose 端口/挂载或私有环境。
- 发布前停服备份并用官方维护工具 verify：`/opt/reader/backups/upstream-20261111-20261111-121644`，包含旧 Compose/完整网页、原书及完整 DATA_DIR（6,752 文件、258,098,400 字节）。旧镜像 `reader-github:upstream-settings-20261105-23ee384` 保留；应用回退使用旧 Compose/网页并保留最新数据库，禁止覆盖之后的阅读进度。停服至新健康约 16 秒。
- 本地 HTTP 对完整 310 个构建文件逐项 SHA-256 校验，公网 HTTPS 对 index、sw、入口 JS、CSS、manifest、PDF worker、WASM 七项逐项匹配；旧哈希资源额外保留 153 个，便于已有页面继续使用。两库完整性/外键、全部既有主键、进度不回退、业务设置/插件及签名密钥保留检查通过；现有管理员只读 API 认证、书籍列表、插件 1.6.8 enabled、mediaState ready 均正常。未创建正式测试账号或刷新令牌，其他容器未重启。
- GitHub：`59f8d4d` 和源码回退标签 `custom-before-release-20261111`（`75fb5b0`）已先行推送个人 origin；正式发布标签 `custom-release-upstream-20261111` 固定实际上线源码 `59f8d4d`。本文和审查报告的最终发布记录单独提交并推送 custom，main 仍为纯上游 `67c4fbb`；不推上游，不触发 `v*` 镜像工作流。
- 构建、测试、迁移、首次回退和正式发布回执：`../reader-release-20261111/`，含 build-manifest.json、migration-verification.json、runtime-verification.json、browser-release-*.json、first-attempt-rollback.json、publication.json、live-verification.json。构建环境文件保持 ignored，不上传运行数据或凭据。
- 未验证：iPhone 真机/锁屏、完整 Android APK、远端 CI、全部外部书站。既有 npm audit 告警（web 六项、server 六项）版本与本次合并前一致；未做无关依赖升级或强制 audit fix。Vite 大包提示仍在。后续发布预检应包含 BusinessSettings 启动初始化，而非只跑 Db 迁移，避免把合法新增设置误判为数据改写。

## 自动采用追更新目录：2026-11-12

- 用户反馈定时追更正常、开书仍需手动刷新目录。确认不是任务丢失：正式九条订阅仍启用，当前每小时检查；但 `revalidateCachedNovel` 把后台取得的新 manifest 只落入本机缓存，没有采用到当前页面，导致目录与章数停留在开书时的快照。定时检查间隔内书站刚发布的章节仍要等下一次成功检查，此次修复不把定时任务改成即时推送。
- 修复源码 `c2ca052a411916f539c8e64064f235e273637aed`：在落盘成功及账号/服务/开书令牌仍匹配后，更新 manifest、目录、章数和阅读视图的章节映射；保留当前章节对象及其正文、选区、滚动位置。目录中间插章时按稳定 href 重新定位章节索引；正在加载的跳章在返回后重新按 href 定位，避免把旧索引当成新位置。手动刷新/换源/关闭及权限拒绝原有取消逻辑保留。
- 修复前新增回归复现失败：后台已返回第三章，当前目录仍只有两章。修复后关联四个文件 171 项测试通过，覆盖直接采用目录、新增章节进入、中间插章后的下一章、并发加载时的插章、分页/重排、账号与关闭后的迟到响应、离线和鉴权失败；生产 build（含 typecheck）通过。主工作区首次构建发现依赖目录旧于当前锁文件、缺少 pdfjs-dist，按原锁 `npm ci --ignore-scripts` 补齐后通过，未改依赖声明或锁文件。
- 最终生产包浏览器验收：novel-cache-open、reader-touch、pwa/smoke 均 exit 0。Chromium/WebKit 手机及相关桌面用例通过缓存先开书、位置两种选择、翻页取消与跨章、PWA 根/子路径更新和离线检查；原断言未放宽。未重复后端/FFmpeg 全量及真机检查，后端源码没有变化。
- 北京时间 **2026-11-12 18:52:33** 发布完整 310 个网页文件，入口 `assets/client-DRQzlsyM.js`，样式 `assets/index-DpTbR8pc.css`。逐项本机 HTTP SHA-256 及公网 HTTPS index/SW/入口/CSS/manifest 匹配，健康正常。完整旧网页备份 `/opt/reader/backups/web-reader-toc-sync-20261112-105233/web`；保留旧哈希资源，发布脚本校验失败自动恢复旧网页。本次只替换网页，Reader 容器 ID/StartedAt 相同，后端仍为 `reader-github:upstream-20261111-59f8d4d`，未执行数据库/插件变更。
- 已先推送修复和 `custom-before-toc-sync-20261112`（`23ede21`）；实际网页发布标签 `custom-release-toc-sync-20261112` 指向 `c2ca052`。本文及调研方案单独提交，继续只推个人 origin，不推 upstream 或 `v*` 标签。
- 新章节角标尚未实施。用户同时要求联网调研实现方式，建议、现状和参考来源见 [新章节标识方案](docs/reader-update-indicator-proposal-20261112.md)。现有 `new_chapters` 是累计检测数，不能直接写成未读章数；消除时机需区分看过目录与读到新增部分，不用无条件 acknowledge 清掉并发新增。
- 证据目录 `../reader-toc-fix-20261112/`：before.log、after.log、connected.log、build-final.log、browser-final.json、build-manifest.json、live-before.json、publication.json。构建包和线上数据/私有环境不入库；依赖告警及 Vite 大包提示沿用既有版本，未做无关升级。


## 主题数字新章节角标：2026-11-12

- 用户确认封面只显示阿拉伯数字、跟随主题颜色，授权完成后上线和上传 GitHub。实际发布源码 `32def9d71e6a64091fd8bdb729e304f37ce1eafc`（含 `3dca085` 主实现、`a77012e` 单条进度兼容修复、`32def9d` 首页独立续读入口补齐）；[完整 Ponytail 审查](docs/reader-chapter-badges-review-20261112.md) 结论 Ship。[功能规则](docs/reader-update-indicator-proposal-20261112.md) 已更新为实现状态。
- 书架、首页书架区及独立续读封面仅显示数字，零时隐藏；复用 `--color-brand` / `--color-on-brand`，无写死色值。屏幕阅读器从链接名称获知新章数量。字体/圆角用现有设计令牌。前台回到页面、联网恢复及可见页面每分钟查询 Reader；不增加对外部书站的前台抓取。
- 章节刷新事务按稳定 ID 维护新列 `chapter_subscriptions.pending_chapter_ids`，当前目录是启用基线；旧 `new_chapters` 累计字段保留用于旧版本兼容，不把已读过的历史几十章误标成新提醒。单本、书架和续读 DTO 返回 `newChapters`，按账号投影。定时订阅的启用状态与间隔保留，正式九条订阅仍为每小时检查。
- 阅读按当前位置消除之前的新增章节；当前章末页可见时，持久化进度携带可选布尔 `chapterComplete`，涵盖一页短章而不改写 locator。批量 POST 和单条 PUT 均验证并传递该信号；旧客户端依然可用结尾 locator 确认。跳到后面会把前面的新增部分视为读过，回看不重新加回。只是开书、读取目录和缓存正文不清除；离线保留已知数，完成信号随原有 outbox 同步。追加新章、旧进度和账号隔离回归通过。
- 验证覆盖：后端合计 540 项（全量及环境修正/最终定向复验，533 通过、7 项媒体样本跳过）；最终 Node 24 章节/HTTP/同步 26 项通过。网页合计 1,468 项 Vitest 加 22 项 Node 检查；全量两项 CSS 契约失败改用既有令牌后定向复验通过，最终阅读/同步/卡片 145 项、首页/卡片/设计 29 项均通过。两端类型检查和构建通过。首次 Node 24 全量使用镜像默认 WEB_DIR 与只读编译目录造成两项环境失败；修正为不存在的测试 WEB_DIR、独立可写 dist、非 root 后 51 项相关测试全部通过，含权限检查。
- 浏览器：Chromium/WebKit × 手机/桌面共 120 次主题选择通过，最小数字对比度 5.44:1；数字正数/零转换、离线保留、恢复联网、首页续读封面及溢出检查通过。人工检查日夜与桌面截图；缓存开书、offline-sync、PWA 回归通过，正式最终 bundle 另跑 PWA smoke 通过。实际候选容器 HTTP 计数与两类进度消除、媒体权限及进程低权限检查通过。
- 生产数据私有副本两次迁移幂等，reader/media 各 32 表所有既有列记录哈希保留；旧镜像读写探针在事务内回滚，避免无意义更新触发同步游标。副本已清理。无新运行依赖；没有变更 upstream、锁文件、入口脚本、Chromium 校准、私有环境或 Compose 的端口/挂载。
- 北京时间 **2026-11-12 22:43:16** 正式发布完成。镜像 `reader-github:chapter-badges-20261112-32def9d`，ID `sha256:0ad5ce95ee24409cb68a801e506b2c08485701e30da0b029f9d72394dc5b4cf6`；入口 `assets/client-BQ1Ha9eZ.js`，样式 `assets/index-BqS_HE-H.css`。完整 310 文件本地 HTTP SHA-256 校验及公网 HTTPS 七项（index/SW/入口/CSS/manifest/PDF worker/WASM）匹配；额外保留 210 个旧哈希资源。
- 停服备份 `/opt/reader/backups/chapter-badges-20261112-20261112-144249`，包含旧 Compose/网页、原书及 DATA_DIR；官方 backup/verify 校验 6,752 文件、260,190,402 字节通过。停服到新健康约 23 秒；旧应用镜像保留。失败回退只还原应用与网页，保留最新数据库和进度。发布后两库完整性/外键、全部原主键、进度不回退、设置/插件/签名密钥保留检查通过，其他容器未重启。现有管理员只读 API、书籍、真实新章字段、插件 1.6.8 和 mediaState ready 检查通过，未创建正式测试账号或刷新令牌。
- GitHub：代码与源码回退标签 `custom-before-chapter-badges-20261112`（`48f127d`）已上传；正式发布标签 `custom-release-chapter-badges-20261112` 固定实际发布源码 `32def9d`。本记录、API 文档和审查报告单独提交上传 custom；不使用 v* 标签，不推 upstream。
- 证据目录 `../reader-update-badge-release-20261112/`：完整/定向测试日志、120 主题检查与截图、build-manifest.json、migration-verification.json、runtime-verification.json、publication.json、live-verification.json。未做 iPhone 真机/完整 Android APK/远端 CI/全部书站复验；继承的 npm 告警和 Vite 大包提示保留，未做无关强制升级。


## 发布后清理：2026-11-12

- 按用户要求清理垃圾，沿用完整部署、网页、插件各保留最近一份备份的规则。已验证并保留 `/opt/reader/backups/chapter-badges-20261112-20261112-144249`、`web-reader-toc-sync-20261112-105233`、`plugin-shuqi-20261106-060905`；此前记录中的其他七份历史备份已删除，历史发布记录仍保留用于追溯。
- 当前镜像 `reader-github:chapter-badges-20261112-32def9d` 与最近回退镜像 `reader-github:upstream-20261111-59f8d4d` 保留；删除四个闲置 Reader 镜像及闲置构建缓存。删除五个已合入 custom 的临时工作树/本地分支及八处生成副本，实际回收 3.27 GiB。保留主源码、插件源码、效果图和测试/发布回执。
- 工作树的非构建类 ignored 文件先逐文件校验归档，私有清理凭据与恢复索引见 `../reader-cleanup-20261112/`，不上传环境文件或数据。旧发布脚本引用的临时工作树已移除，复用时改用当前源码与私有配置；Git 历史和发布标签不变。
- 清理期间五个生产容器的 ID、镜像、启动时间、重启次数、挂载未变；数据库、书籍、Docker 卷未清理，Compose/签名密钥/当前网页入口哈希不变。完整备份官方 verify、网页清单及插件包/数据库校验通过；清理后现有账号只读 API、书籍新章字段、插件 1.6.8、mediaState ready 和健康复验通过。本提交仅更新文档，不重新部署。


## 我的页面固定更新入口：2026-11-13

- 按用户最终位置要求，独立「立即更新」卡片放在「账号」区域正下方，与账号在同一列，按正常页面顺序滚动；手机使用现有分组排序，桌面跟随账号列。没有新增悬浮或吸底控件，原有自动更新浮层按用户要求保留。管理员和成员均可操作；主题、焦点和 54px 行高复用现有样式。
- 源码 `e475d635511a386b620824524c58a785d4b7c21e`（`42bd8a9` 功能与 `e475d63` 最终位置），[Ponytail 审查](docs/reader-manual-update-review-20261113.md) 结论 Ship。手动和自动入口共用保存/激活流程；先检查及下载，再保存本地阅读/播放进度，成功后启用并刷新。已是最新版、离线、环境不支持或未准备好均在卡片提示；失败保留页面并允许重试。检查/下载各 60 秒预算，激活沿用 15 秒预算；不清除书籍缓存、登录信息或数据库。
- 61 项更新、Mine、保存钩子、账号隔离及设置测试通过，类型检查和生产构建通过。最终 Chromium/WebKit × 手机/桌面四组验证账号下方的正常排布、最新/离线提示、保存失败重试、先保存后激活、多窗口逐个确认、登录保留及点击区域；PWA 根与子路径离线升级回归通过，日夜截图检查和界面检测通过。
- 同时修复自托管 CDN 对固定 `sw.js` 的数小时缓存：nginx 单独返回 `private, no-store, no-cache, must-revalidate`。公网脚本和源站哈希匹配，Cloudflare BYPASS；nginx 检查配置后平滑重载，私有原配置在证据目录。此发现不能证明是用户设备未见按钮的唯一原因。
- 北京时间 **2026-11-13 07:17:18** 发布完整 310 个网页文件，入口 `assets/client-CntFGcNC.js`，样式 `assets/index-9BqJTB8q.css`。全部文件本机 HTTP 哈希匹配，公网 index/SW/入口/CSS/manifest 匹配，健康及现有账号只读书籍/新章计数/插件 1.6.8/mediaState ready 复验通过。五个生产容器的 ID、镜像、启动时间、重启次数和挂载不变；后端仍为 `reader-github:chapter-badges-20261112-32def9d`。未更改数据库、书籍、插件、Compose 或签名密钥。
- 发布前完整网页备份 `/opt/reader/backups/web-reader-mine-update-20261112-231715/web` 逐文件校验通过，失败路径只恢复网页；保留 239 个旧静态文件供已有页面继续加载。按原清理规则移除过期网页备份 `web-reader-toc-sync-20261112-105233` 与任务临时脚本，最新完整部署、网页、插件备份各一份保留，两份应用镜像保留。测试、截图、配置回退和发布凭据在 `../reader-pwa-diagnosis-20261113/`，不上传私有环境与数据。
- 源码及回退标签 `custom-before-mine-update-20261113`（`4848128`）已推个人 origin；正式发布标签 `custom-release-mine-update-20261113` 固定 `e475d63`，发布记录另提交 custom，不推 upstream 或 v* 标签。首次使用新卡片须让旧页面更新一次；可先用原自动更新提示，或关闭 Reader 页面和独立窗口后重新打开，不需要清站点数据。未做 iPhone 真机、Android APK、远端 CI 或无关后端全量测试；既有 Vite 大包提示保留。


## 首页新章书可见性修复：2026-11-13

- 用户确认在首页看不到数字提醒。只读任务状态确认已有待提醒章节，但对应书排第九，首页只取最近八本；并非该数字没有生成。修复源码 `551ed1bbb4c8b5ac195f252081962d231483c6f7`：在首页已取回的书架数据中将待提醒书稳定排在前面，再取八本；同组原顺序保留，不修改共享查询数组。归零后回到原最近阅读顺序，「继续阅读」仍是最近那本，完整书架排序保持原规则。首页沿用原有首批 60 本数据范围。
- 新增第九本新章书的回归在修复前失败，修复后首页/书架/PWA/Mine 共 52 项通过；覆盖数字、归零回序、继续阅读与缓存数组不变。类型检查及构建通过。最终 Chromium/WebKit × 手机/桌面四组验证数字直接可见、归零恢复顺序、离线保留数字及续读不变；PWA 根/子路径回归和界面检测通过。[Ponytail 审查](docs/reader-home-updates-review-20261113.md) 结论 Ship。没有新接口、依赖、样式或后台抓取。
- 北京时间 **2026-11-13 14:49:41** 发布完整 310 个网页文件，入口 `assets/client-CDOfDStC.js`，样式 `assets/index-9BqJTB8q.css`。全部本机 HTTP 哈希、公网 index/SW/入口/CSS/manifest 匹配；公网真实浏览器安装新版离线资源通过，健康正常。五个生产容器及 Compose/签名密钥不变，后端仍为 `reader-github:chapter-badges-20261112-32def9d`，没有写入正式账号、阅读进度或书籍数据。
- 网页回退备份 `/opt/reader/backups/web-reader-home-updates-20261113-064938/web` 已逐文件验证；保留 267 个旧静态文件供已有页面加载。按原保留规则删除被替代的 `web-reader-mine-update-20261112-231715`，完整部署/网页/插件备份各最近一份及当前/最近应用回退镜像保留。证据 `../reader-chapter-badge-diagnosis-20261113/` 含修复前失败、测试、浏览器截图、构建/发布/清理凭据，不上传正式私有数据。
- 源码及回退标签 `custom-before-home-updates-20261113`（`c6396c5`）已推个人 origin；发布标签 `custom-release-home-updates-20261113` 固定 `551ed1b`，本记录另提交 custom，不推 upstream 或 v* 标签。未做 iPhone 真机、远端 CI、无关后端全量或所有书源修复；诊断时七条订阅最近检查失败，会影响后续发现新章，本次不伪造数字或回填旧累计数。


## 主线整合：2026-11-17（上游 cc8973f，源码完成、未部署）

- 固定 custom 起点 dd32f150f3eeb2169de5b40da4ad2d6fa5991531，上游 cc8973f1436de7e2fdfc9756609daf5cd4b9eeb9，merge-base 67c4fbb；37 个上游提交、106 个变更文件、48 个交集、18 个文本冲突。独立整合分支 sync/upstream-20261117，合并提交 b9a07ac68b054d6a3df2f2b3bf5a96927352e528。main 仅 fast-forward；不重写共享历史。
- 按用户决定：插件统一 coverRef，最近阅读复用主线 updated 排序并兼容旧 recent 请求；有工具栏时正文图片点击先收起；可收敛部分主线优先。删除旧书库浏览/发现状态与重复封面实现，保留缓存优先、账号边界、统一主题、新章角标、下载和分页。完整决策与问题修复见 [本轮审查](docs/custom-upstream-review-20261117.md)。
- 补回专注模式即时刷新；修复长按原生看图弹窗接走 pointerup 后的首击丢失，新回归修复前失败、修复后及真实浏览器通过。封面保存保留超时/取消/绑定检查和孤立文件清理，竞态回归通过。迁移同时保留新章计数和新增笔记字段。
- Node 24.22.3。server 完整 569 项 562 通过/7 媒体默认跳过，另 8 项真实 FFmpeg 通过；新增竞态后相关 API 12 项通过。web 完整 162 文件 1553 Vitest +22 Node 检查通过，最终手势修复后 117 定向复验及最终构建的看图/Chromium-WebKit 手机桌面触摸通过。类型检查、双端构建、Android shell 通过。
- 18 套浏览器/PWA 场景通过；统一主题、系统栏、正文保真、缓存小说/封面、后台下载、真实 HTTP/SQLite/stdio 插件及全站路由通过。冷重开所有 API 挂起时缓存首页 Chromium 266ms/WebKit 343ms；双引擎无缓存错误/重试通过。截图与浏览器模拟不代表真机。
- 插件 1.6.11 完整 170 项通过，增强封面 RPC 后 30 项定向复验通过。实际包经官方安装器、stdio 和重启隔离验证；本地 9f24273 / GitHub main 8a200c2912789ef6d54ae2346ee9f473d7f66afb 整树一致。SHA256 5e1ebb7e207be3ace7697d40f0634b8d88600b8015b7b3ba3b10c228ff91ce4c。
- 合成旧数据库经真实合并 Db 连续升级与旧 schema 读写，账号/书架/进度/笔记保持，完整性与外键通过；未用生产数据或旧 Docker 二进制代替检查。后续发布仍须做正式副本迁移和实际回退验证。
- 回退标签 custom-before-upstream-20261117 已备份；源码标签 custom-merged-upstream-20261117 指向本次 merge。证据 ../reader-assessment-20261117/ 含回退/完成 bundle、构建清单、插件包、日志和截图归档。原备份保留，本轮不清理生产镜像/备份。
- 发布状态：本轮只完成源码整合与仓库同步，不部署正式后端、网页或插件，不写正式账号、书籍、进度和配置。iPhone 真机、完整 Android APK、所有外部书站及远端 CI 完成状态未检查。


## 正式上线：2026-11-17

- 用户授权上线；北京时间 **2026-11-17 16:46:27** 发布完成。源码 `e7fdf8b7f988ff0a613bb00862a37ff1cbe6ac44`，上游 `cc8973f`；运行镜像 `reader-github:upstream-20261117-e7fdf8b`，插件 **1.6.11**。已按正式 ignored 环境重新构建完整网页，入口 `assets/client-fyJTT9JH.js`，样式 `assets/index-CfglLGuy.css`；私有配置未入库。
- 复用已核对锁文件未变的既有 Node 24.21.0 运行依赖；实际候选镜像隔离验收、正式 reader/media SQLite 副本连续迁移及旧镜像事务内读写回退均通过。最终生产构建另跑五套浏览器/PWA 验收通过，已有源码全量回归见本次审查记录。
- 停服完整备份 `/opt/reader/backups/upstream-20261117-20261117-084544`，官方维护工具 backup/verify 通过；含 DATA_DIR、原书、旧网页、Compose 和插件 1.6.10 回退包。旧镜像 `reader-github:chapter-badges-20261112-32def9d` 保留。首次上线因发布脚本误限定插件为 npm 目录而回退，实际官方上传使用 installed 目录；修正脚本后完成发布，未改应用源码。两次回退/发布均保留最新数据库，不覆盖阅读进度。
- 插件经正式上传接口替换，安装文件与实际 tgz 逐字节核对 1984 项；现有管理员只读书籍/manifest、主力/备用过滤、书源管理页、笔记 API 和 AI 默认关闭检查通过。维护会话已退出。
- 完整 328 个文件本地 HTTP SHA-256 与公网 HTTPS 七项关键资源匹配，保留 425 个旧哈希资源。两库完整性/外键、原主键、进度不回退、业务设置、插件身份/个人书源配置及签名密钥保留通过；其他容器未重启。
- 源码发布标签 `custom-release-upstream-20261117` 固定实际上线源码 `e7fdf8b`；发布记录另提交 custom，只推个人 origin，不使用 v* 标签。证据 `../reader-release-20261117/` 包含构建、迁移/旧镜像兼容、实际镜像、生产包浏览器、首次回退和正式发布回执。用户已有 PWA 可在“我的 → 立即更新”加载新版，保留本机缓存和未同步进度。
- 未验证：iPhone 真机、完整 Android APK、所有外部书站及远端 CI 完成状态；未做无关依赖升级。


## 主线整合与上线：2026-11-20（上游 4d827c2）

- 共同基线 `cc8973f`，合并前 custom `347c0f1`。上游 16 个提交、45 个文件，25 个与定制重叠，试合并 10 个冲突。源码合并 `2bcda28b3f38ca92c935b30a5268a948e50a5d28`，回退标签 `custom-before-upstream-20261120`。
- Kindle 的普通及离线正文用同一缓存的独立键，保留跨页下载、取消和账号隔离。旧 EPUB 有缓存时先显示，后台补取样式，下次打开使用更新正文。保留书籍详情的新章字段和共享书源详情。管理员扫描和编辑本地书，普通成员仍可修改自己书架的网络小说。
- 接入阅读日历及上拉展开。手机面板共用关闭流程，保留忙碌保护、取消、焦点和退出动画。Chromium 原生触摸捕获从把手移交面板时继续拖动，WebKit 模拟触摸复验通过。
- Node 24 服务端全量 575 项，568 通过，7 项默认跳过。另跑真实 FFmpeg 8 项全部通过。网页全量、定向离线及手势、server/web 类型检查与构建、Android 壳契约均通过。最终构建 11 项浏览器与 PWA 检查通过。iPhone 真机、完整 Android APK 和所有外部书源未复验。
- 北京时间 **2026-11-20 19:09:44** 发布完成。运行镜像 `reader-github:upstream-20261120-2bcda28`，发布标签 `custom-release-upstream-20261120`，网页入口 `assets/client-B7ya8rNN.js`。生产保留书源插件 1.6.11，使用实际安装包逐文件核对。停服备份 `/opt/reader/backups/upstream-20261120-20261120-110847` 已通过官方 verify，回退镜像为 `reader-github:upstream-20261117-e7fdf8b`。
- 生产库副本重复打开及旧镜像读写回退通过。上线后两库完整性和外键检查通过，已有主键、阅读进度、业务配置、插件配置与签名密钥保留，维护会话已退出。核对本机 HTTP 328 个文件、公网 HTTPS 7 个关键资源，其他容器未重启。回执见 `../reader-release-20261120/publication.json`。


## 主线整合与上线：2026-11-25（上游 f72fe42）

- 北京时间 **2026-11-25 16:40:04** 完成正式发布；实际源码 `7b4a6200a35c1e7356cd752245fbfdbd8127b78c`，镜像 `reader-github:upstream-20261125-7b4a620`，上游新增 35 提交。全仓格式化导致的 92 个冲突文件经临时归一化收敛为 20 个人工处理文件；正常 merge 保留共享历史。原未提交修复已保留并整合。
- 按用户要求只保留上游新液态玻璃，删除旧开关/状态/样式，融入原统一主题。保留离线、缓存、下载、账号与进度保护；新增 PDF 双模式、安全隔离和播放器改版，补修 PDF 生命周期和触摸设备 Space 问题。详见 [本轮审查](docs/custom-upstream-review-20261125.md)。
- Node24：server 598 项中 591 通过/7 默认跳过，真实媒体/字幕另 11 项通过；web 最终 170 文件、1646 Vitest +22 Node 全通过；双端类型检查/构建与 Android shell 通过。最终 15 套浏览器/PWA、统一主题 124 次选择、实际镜像、正式数据副本重复迁移/旧镜像读写回退通过。
- 完整备份 `/opt/reader/backups/upstream-20261125-20261125-083904` 已官方 verify；旧镜像保留，插件仍 1.6.11。HTTP 328 文件与公网 HTTPS 7 关键资源匹配，原主键/进度/设置/个人书源配置/密钥保持，其他容器未动，维护会话退出。回执 `../reader-release-20261125/publication.json`。
- 已有 PWA 用“我的 → 立即更新”。iPhone 真机、完整 APK、全部外部书站与远端 CI 未验证；未清理历史备份。


## 主线整合与上线：2026-11-27（上游 1e2bf3d）

- 北京时间 **2026-11-27 16:18:10** 完成发布，实际源码 `306948a2d8574103b3ddb53c2a8fbb7a03b234c3`，镜像 `reader-github:upstream-20261127-306948a`，插件保持 1.6.11。正常合并上游 12 个提交、手工处理 5 处冲突；DB schema 与依赖锁文件未变化。
- 接入重开页码、非安全 HTTP 搜书与剪贴板检查、OPDS/TXT 文件名和编码修复；保留文字锚点、逐行/EPUB 分页、显示文字复制、搜索取消/续搜、新液态玻璃与缓存/离线/下载/账号保护。详见 [本轮审查](docs/custom-upstream-review-20261127.md)。
- server 591 通过/7 默认跳过；web 171 文件、1663 Vitest +22 Node 全通过，双端类型检查/构建、变更文件格式、Android shell 通过。最终 11 套浏览器/PWA、实际镜像 OPDS/GBK/权限及生产数据副本重复打开/旧镜像回退通过。
- 完整备份 `/opt/reader/backups/upstream-20261127-20261127-081710` 已官方 verify；旧镜像保留。HTTP 327 文件和公网 HTTPS 7 项资源匹配，原主键/进度/设置/插件个人配置/密钥保持，其他容器未动，维护会话退出。回执 `../reader-release-20261127/publication.json`。
- 回退/发布标签分别为 `custom-before-upstream-20261127`、`custom-release-upstream-20261127`。已有 PWA 用“我的 → 立即更新”；未测真机、完整 APK、全部外部书源和远端 CI，历史备份未清理。

## 主线整合 2026-12-01

- 固定上游 `188a65448e07a73a19fd3ca9684dc01fd897f1d5`，吸收上次同步后的 13 个提交。回退标签 `custom-before-upstream-20261201` 指向 `e8df72c29dff8cd1490c575a681928e266258f94`，两父合并提交为 `2dbe239`。
- 合并保留封面条件请求头、移动端换源选章、账户页面按需加载、新章数字角标、小说逐行分页、EPUB 列分页及文字锚点。接入上游 AI 伴读、MCP、用量统计、朗读定位与高亮，以及首页和书架视觉更新。
- 共享全文索引和 AI 摘要只使用原文，旧缓存不再参与查询。AI 选区的伴读提示校验书籍访问权限。词典跟随当前章节，切章、换源或关书后忽略迟到结果。
- Node 24.22.3 下服务端 610 项，603 通过，7 项真实媒体默认跳过。网页 173 个文件、1699 项 Vitest 及 23 项 Node 检查通过。双端类型检查、生产构建、变更文件格式与 Android 壳契约均通过。
- 10 套浏览器与 PWA 验收通过，覆盖朗读、翻页、缓存、离线重开、后台下载、宿主搜书和整站交互。更新了旧浏览器用例里的来源管理和朗读控件选择器，并将播放器按键测试限定在短片的可播放区间。
- 候选宿主安装实际 1.8.9 包并通过规则筛选与原位保存验证。隔离的 `/reader/` 反代验证 MCP 只读凭据、撤销及 401。Chromium 320px 和 WebKit 390px 的真实宿主换源夹具均选中第 19 章并显示对应正文，章节触控行高 52px。
- 正式 SQLite 只读副本用候选服务端验证新增表及重复启动，用现有镜像 `reader-github:media-1.8.2-20261128` 验证读写回退。原 reader/media 共 68 张表内容、完整性及外键检查通过。
- 北京时间 **2026-12-02 22:15:06** 正式发布。实际构建源码为 `21013a393063837d3760b5d65e59ad5fb3ad05db`，标签 `custom-release-upstream-20261201`，运行镜像 `reader-github:upstream-20261201-21013a3`。MCP 在服务地址未配置时沿用客户端的 `/reader/` 前缀，真实媒体默认跳过的 7 项已另用 FFmpeg 补测通过。
- 完整停服备份 `/opt/reader/backups/upstream-20261201-20261202-140946Z` 已通过官方校验。上一版镜像与网页挂载保留供回退。首次切换时启动探针未等待短暂连接重置，已切回旧版并保持数据库，修正探针后重发成功。
- 核对 327 个本机网页文件、7 项公网资源、MCP 鉴权和插件 1.8.9 的 2,003 个文件。既有进度、数据主键、业务配置和规则保持，维护会话已退出。发布凭据位于 `../reader-release-20261201/upstream/publication.json`。iPhone 真机、完整 Android APK 和全部外部书站未复验。

## 在线源直连播放修复：2026-12-05

- 插件在线视频、音乐和有声播放向客户端提供经过校验的源站地址；移除 Reader 服务端媒体下载和 HLS 清单／分片重写。旧客户端的播放票据仅返回 307，保留权限、来源停用和有效期检查，不传输媒体正文。
- 客户端直接播放 MP4、原生 HLS 或 hls.js；缺失、不安全、Reader 同源地址及 HTTPS 页面中的 HTTP 媒体不发起内嵌播放。直连失败提供源地址入口，没有服务器转流回退。
- 21 项服务端书源／播放和 32 项前端相关回归通过；双端类型检查、生产构建与 Android 桥接契约通过。浏览器与候选镜像验证及正式发布回执见 `../reader-direct-playback-20261205/`。不改变书源规则、账号权限、书籍和阅读进度。
- 北京时间 **2026-12-05 12:18:57** 正式发布；源码 `f58db3b`，镜像 `reader-github:source-direct-20261205-f58db3b`，发布标签 `custom-release-source-direct-20261205`。完整备份 `/opt/reader/backups/source-direct-20261205-20261205-041542Z`（42,419 文件、1,013,884,432 字节）经官方 verify 通过；上一版镜像与网页保留。
- Chromium／WebKit 实际播放隔离 MP4 和 HLS，Reader 媒体代理请求为 0；另覆盖 Chromium 跨域失败、源站 403、HTTP 混合内容、失效地址及源地址入口。候选镜像在无外网容器中通过正式插件 1.8.9、GET／HEAD 零正文跳转和来源停用撤销检查。
- 正式 327 个网页文件、7 项公网关键资源及插件 2,003 文件核对通过；数据库完整性、主键、进度、设置、规则和签名密钥保持，维护会话已退出，其他容器未重启。已有 PWA 使用“我的 → 立即更新”；旧客户端入口仅跳转，重新选集即可停止使用原票据。未验证 iPhone／Android 真机或所有外部视频源。

## 2026-12-05 TV 视频接入、手机投屏与确认后转发

- 新增内置 `reader.tv / video-tv` 来源，移植比特与文采协议，提供搜索、分类、选集与地址解析。已启用影音的普通账号可使用，配置继续由管理员维护；文采设备标识按账号和实例隔离。
- 默认浏览器直连视频源，旧票据继续只返回 307。直连失败时明确提示服务器流量，只有本次手动确认后才签发独立的一小时转发票据；支持 MP4 Range 与 HLS 清单/分片，切集、退出播放器或恢复直连撤销票据，逐请求校验账号和来源状态。
- iPhone Safari 增加 AirPlay 入口；Chrome 按用户操作加载 Google Cast SDK，向电视发送原始媒体 URL。仅 DLNA 的电视仍需要本地原生应用。协议移植来源与许可证保存在 `docs/tv-sources.md` 和 `docs/licenses/`。
- 公开网络连接固定经过校验的 DNS 地址，拒绝私有地址和来源元数据接口的跨站重定向；不运行 JAR、DEX、SO 或远程脚本。文采使用常规 keep-alive 与压缩元数据以保持接口兼容；解压后的响应仍有大小限制。
- 验证：18 项协议/播放/扩展/日志测试、18 项完整来源 API 测试，以及播放、搜索桥接、手机投屏相关前端测试通过；双浏览器检查确认前零转发请求、确认后播放及恢复直连撤销。两源真实搜索、分类、目录与地址解析通过。真机电视连接及全片播放未测试。


### TV 接入发布回执（2026-12-05 16:58:43，北京时间）

- 实际部署源码 `a5aafee`，镜像 `reader-github:tv-web-20261205-a5aafee`，网页 `/opt/reader/web-tv-web-20261205-a5aafee`；发布与回退标签已推送。前端 175 文件 1712 项 + 23 项 Node 测试、服务端相关 36 项、Node 24 实际候选镜像及双浏览器转发确认流程通过。
- 官方备份并验证 `/opt/reader/backups/tv-web-20261205-20261205-085521Z`；327 网页文件、7 项公网关键资源、插件 2003 文件和原有业务数据校验通过，其他容器未重启。插件保持 1.8.9。
- 正式 API 新增共享来源 `tv-video`，入口 `https://wuxf.top/reader/#/sources/tv-video/tv`。已启用影音的普通账号可用；比特线上搜索、15 集目录与直连地址解析通过，Reader 媒体转发请求为零。文采本次返回来源访问失败，保留换源提示，不将规则生成成功视为持续可用。维护会话已注销。
- 默认直连；仅显式确认后转发。真实手机、电视投屏与全片播放未测试；转发票据限时一小时。证据目录 `reader-tv-integration-20261205/`。PWA 通过“我的 → 立即更新”加载新版。


## 独立 TV、直播与 TVBox 规则：2026-12-05

- TV 拆为独立 `/tv` 页面，点播、直播、来源分开；主导航和“我的”可进入，旧 TV 链接重定向，书源搜索不再混入 TV。搜索失败与无结果分别显示。
- 管理员可批量粘贴 TVBox 配置；支持 JSON/XML CMS、注释 JSON、图片包装、2423 包装、多仓和已移植的 FTY/WEX 规则。配置/JAR 只作为受限数据读取，不执行远程 JAR、DEX、SO 或任意远程 JS。固定运行时、许可证与哈希保存在 `server/src/tv/vendor/`，不增加运行时依赖。
- 两份配置去重 147 条，可生成 30 个适配候选；巴士、独播、魔都实际搜索、目录与播放地址解析通过。未移植、规则不兼容和源站失败分别展示；不是承诺全部来源可用。
- 直播解析 M3U/TXT，提供分组、搜索、分页和换台；优先 HTTPS。默认媒体直连，HTTP 或直连失败仍须用户确认服务器转发，支持公开 IP/端口和无扩展名 HLS，同时保留公开地址校验。
- 更新按钮立即转圈，显示连接、检查、下载、保存和启用状态，连接与保存增加超时；不清空阅读数据或缓存。
- 验证：Node24 相关服务端 40 项；网页全量 176 文件、1716 项及 23 项 Node 通过，新增批量导入测试另定向通过。Chromium/WebKit 在 390px 和 1280px 通过搜索、选集播放、直播列表、更新转圈及无横向溢出检查，默认 Reader 媒体请求为 0。CCTV9 在双浏览器实际直播通过，CCTV15 在 WebKit 通过，CCTV3 所测线路受限。
- 真机手机/电视投屏、全片播放与所有源站未验证。正式发布回执另记；运行时依赖锁、数据库结构、小说插件和原有阅读数据保持。


### TV 选集协议修正

- 正式宿主抽测确认搜索正常，但新规则的选集表单使用了不符合现有小写参数协议的 `episodePage`。统一改为 `episodepage`，保留原接口校验；补测 201 集分页、宿主表单校验及播放地址输出，相关服务端 41 项通过。
- 巴士、独播、魔都重新通过真实来源的搜索 → 目录 → 播放地址完整页面链路，并经过宿主 `extensionPage` 校验；不请求媒体正文。网页资产和运行时依赖未变化。


### 独立 TV 最终验收（2026-12-05）

- 独立 `/tv` 页面支持点播、直播和 TVBox 配置导入，主导航与账户页提供入口。已启用影音权限的账号共享使用，配置由管理员维护。
- 三份配置中共有 30 个适配候选，其余规则标明未适配原因。比特、巴士、独播、魔都已通过搜索；后三者另通过选集与播放地址解析。直播清单支持分组、搜索、分页和换台，部分频道已通过双浏览器实际播放；导入数量不等于可播数量。
- 默认直连源站，确认前不转发媒体。更新操作即时转圈，显示阶段并提供超时反馈。
- 最终相关服务端 41 项通过，包含选集参数、201 集分页和完整宿主校验；前端 176 文件、1716 项全量及23项 Node 检查通过，新增批量导入检查另通过。四套手机/桌面浏览器和隔离候选镜像验收通过。正式接口的三个新增来源均通过完整解析链路，未请求媒体正文。
- 第三方来源可能失效，安卓专用规则未全部移植，真实手机/电视投屏和全片播放未验证。完整运维与回退记录仅保存在本机。


## TV HTTP 直播格式兼容修复上线（2026-12-06 00:26:18，北京时间）

- 已部署源码 `aab20eae4bea510fb95e9a8c824f129b7233c2f8`，镜像 `reader-github:tv-http-hls-fix-20261206-aab20ea`；回退镜像 `reader-github:tv-drawer-relay-20261205-df56eeb`。本次仅更新服务端，网页仍挂载 `/opt/reader/web-tv-drawer-relay-20261205-df56eeb`。
- 连续 HTTP TS/FLV 直播转为 HLS 清单与分片，视频复制、音频转 AAC；修复 HLS 文件头跨网络块时的误判。保持手动确认才转发、公开地址校验和限时票据；撤销或闲置后关闭上游、终止 FFmpeg 并清理临时分片。
- 22 项服务端回归、类型检查/构建、Chromium/WebKit 的 TS/FLV 四个实际播放场景及 Node 24/FFmpeg 8.1.2 候选容器通过。正式 API 选取 HTTP CCTV1，公网 HTTPS 转发清单与视频分片通过 FFprobe 流信息检查，转发撤销与维护会话注销通过。
- 停服完整数据备份 `/opt/reader/backups/tv-http-hls-fix-20261206-20261205-162318Z/data` 经官方 backup/verify 校验。用户、书籍、进度、设置、书源规则、签名密钥和插件 1.8.9（2003 文件）校验保持；网页文件及挂载保持，其他容器未重启。证据 `reader-http-playback-fix-20261206/`。
- 本次无需更新 PWA；重新选择频道并确认服务器转发即可使用。未验证手机真机、全部外部频道或不兼容的视频编码；Yoursmile CCTV3 的一条 HTTP 线路在线抽检返回 502，综合直播 HTTP CCTV1 通过；失效源仍可能超时，需要换线路。

## TV HTTP 设备直连方案（2026-12-06）

- 根据用户要求，删除 TV 服务器视频转发和 FFmpeg 转流实现，旧转流入口返回 410。Reader 仅管理频道、解析地址及通过 HEAD 跟随公开地址重定向，不读取或返回视频正文；没有 GET 媒体回退。
- HTTPS Reader 的 HTTP 频道提供“设备直连播放”入口，独立 HTTP 播放页使用 URL fragment 接收源地址和限时元信息票据，不接收账户访问令牌，也不提供登录/API。主站仍使用 HTTPS。
- 独立入口通过构建变量 `VITE_TV_DEVICE_PLAYER_URL` 指定。HTTP 页须独立于启用 HSTS 的主域提供；本次使用现有 HTTP 80 的 IP 入口，无新增端口。网页和媒体由设备直接请求。
- 原生播放 MP4/HLS；固定 `mpegts.js@1.8.2` 在设备上把 TS/FLV 转封装为 fMP4，不在 Reader 服务器转码。支持字节探测无扩展名地址；保留本机播放器入口，失败不回退转流。iPhone 的设备转封装需要 iOS 17.1+；源站跨域与编码限制仍可能导致失败。
- 主站和独立播放页共享播放组件，保留画面比例、全屏及可用的投屏能力。TS/FLV 使用 ManagedMediaSource 时关闭远程播放，以满足 Safari 的启动条件。


## TV HTTP 设备直连正式上线（2026-12-06 01:31:11，北京时间）

- 部署源码 `dcf361e6c46ceb2125b5f4f899c8bb62583cc5da`，镜像 `reader-github:tv-device-direct-20261206-dcf361e`，镜像 ID `sha256:d2f8e089ea255c4d3f2a56de86c8aaedd15f89b1fb5c28deba5a0d2adb1da705`。主站网页 `/opt/reader/web-tv-device-direct-20261206-dcf361e`；独立静态页 `http://158.101.19.70/reader-player/device-player.html`，文件目录 `/opt/reader/device-player-dcf361e`。
- TV 视频只由设备直接读取源站，Reader 仅负责频道和小体积播放信息。解析接口只发送 HEAD，不读取媒体正文；原服务器转流 GET/POST 均返回 410，无自动回退转流。HTTP 静态入口不提供主站登录和 API，主站保持 HTTPS；源地址和限时元信息票据放在 fragment，独立页不接收账户令牌。
- 设备端使用原生 MP4/HLS、hls.js 或 mpegts.js 转封装 TS/FLV；保留本机播放器入口。没有部署设备端完整视频重编码；不兼容的编码或禁止跨域的源仍需换线或本机 App。
- 服务端相关 26 项、网页相关 33 项、正式构建双浏览器 20 场景、PWA 根路径/子路径缓存更新校验通过。公网 HTTPS 资源与构建哈希一致，公网 HTTP 页面及引用资源校验通过；真实 HTTP CCTV1 通过频道解析、带限时票据的 HEAD 元信息接口与 CORS 检查，关闭转流接口检查通过。公网设备页实测：chromium 成功解码, webkit源站播放未通过。
- 完整停服备份 `/opt/reader/backups/tv-device-direct-20261206-20261205-172503Z/data` 经官方 backup/verify 验证（42497 文件、1015154060 字节）。书架、账户、进度、设置、书源规则和签名密钥校验保留，小说插件 1.8.9 的 2003 文件及页面通过验证；其他容器未重启。nginx HTTP 配置备份在同目录 `nginx-default.conf`，原 HTTPS 配置未改。
- 发布中修正了派生镜像入口用户和插件按需启动的验收顺序；隔离候选以正式入口正常启动并通过 API 检查后再发布。失败尝试已自动恢复旧镜像，数据库未回退。
- 已安装 PWA 请使用“我的 → 立即更新”，重新选 HTTP 频道并点击“设备直连播放”。真实 iPhone、所有频道、长期连续播放和实际投屏未验证；源站 CORS/编码限制仍适用，iPhone TS/FLV 设备转封装需要 iOS 17.1+。证据与源码备份位于 `reader-phone-player-research-20261206/`。


## 统一视频播放器实现（2026-12-06）

- TV、来源视频和影音库网页视频统一进入 `device-player.html`，使用现有 ArtPlayer 及原生/HLS.js/mpegts.js 播放内核；音乐与听书保留专用音频界面。HTTP 视频自动进入独立 HTTP 静态入口，HTTPS 视频使用 Reader 下的同一播放页。
- 直播提供分组、搜索、收藏、换台、换线、回到直播和全屏频道抽屉；点播提供选集、上一集/下一集、自动连播、进度与续播、倍速、字幕和比例设置。手机支持网页全屏及可用的系统全屏，远程播放能力按设备和流格式显示。
- Source 播放票据增加仅限播放的元信息工作区，过滤管理操作、私密字段和输出，校验用户当前权限并拦截过期异步响应。播放队列与浏览目录独立，刷新后仍可续接当前剧集。影音库复用可撤销的限定播放列表授权，独立播放页不携带账户访问令牌。
- 外部视频由设备直连；影音库远程视频也不再自动回退服务器代理。Reader 仅处理频道、选集、地址、字幕和进度等信息，本地视频文件仍由 Reader 提供。旧 TV 转流入口持续返回 410；音频现有传输模式保持。
- 请求取消复用 Reader 兼容实现，避免依赖 Safari 17.4 才提供的 `AbortSignal.any`。设备转封装仍有源站跨域与编码限制，iPhone TS/FLV 要求 iOS 17.1+，没有加入设备端完整重编码。
- 网页全量 178 文件/1714 项、Node 23 项、服务端相关 41 项及最终服务端定向 23 项通过；正式发布回执另记。真实 iPhone、全部源站、长时间连续播放和实际投屏未验证。


## 统一视频播放器正式上线（2026-12-06 08:23:36，北京时间）

- 部署源码 `0bf7ec7e59b797144a2dd386d90771c66420b406`，镜像 `reader-github:unified-video-20261206-0bf7ec7`，镜像 ID `sha256:1a01c22d7e88ae6ad1230d7948b913c5b10eb94c8ead667bcd5bc816fea15f5a`；回退镜像 `reader-github:tv-device-direct-20261206-dcf361e`。主站网页 `/opt/reader/web-unified-video-20261206-0bf7ec7`，HTTP 独立静态目录 `/opt/reader/device-player-0bf7ec7`，入口 `http://158.101.19.70/reader-player/device-player.html`。
- 所有网页视频统一进入 ArtPlayer 播放页，提供直播/点播模式。直播具备频道分组、搜索、收藏、换台、换线、回到直播和全屏抽屉；点播具备选集、上下集、自动连播、进度续播、倍速、字幕及比例设置。手机网页全屏、可用的系统全屏、画中画与投屏按设备能力显示。音乐/听书保留专用音频界面。
- 外部视频由设备直连源站，Reader 仅处理小体积播放信息，影音库远程视频也不再自动回退代理；Reader 本地视频文件仍由 Reader 提供。独立页只使用限定权限的播放票据，不接收账户访问令牌，HTTP 入口不提供登录/API。旧 TV 转流入口保持 410；数据库结构、运行时依赖、主站 HTTPS 配置保持。
- 网页全量 178 文件/1714 项、Node 23 项、最终定向 87 项（含旧 Safari 请求取消兼容）通过；服务端相关 41 项及最终定向 23 项、前后端构建通过。最终 Chromium/WebKit 7 组真实解码和控制交互检查通过，涵盖 320/390/1280px、HTTP TS/FLV、换线、收藏、全屏、选集、倍速、字幕与进度，测试中 Reader 视频请求为 0。PWA 根路径和子路径的更新/缓存隔离检查通过。
- 公网 HTTPS 主站入口与资源哈希、HTTP 独立页及引用资产验证通过。真实 HTTP 频道的签名工作区、CORS、浏览/刷新后的队列保持、管理操作拒绝及 GET/POST 转流关闭验证通过。所测外部线路的 HEAD 地址探测返回 502，播放器保留原地址并由设备直连。公网浏览器结果：chromium完成页面与元信息检查，所测源未成功解码；webkit完成页面与元信息检查，所测源未成功解码。
- 完整停服备份 `/opt/reader/backups/unified-video-20261206-20261206-002104Z/data` 经官方 backup/verify 校验。账户、书架、进度、设置、书源规则、签名密钥保持，小说插件 1.8.9 的 2003 文件及页面校验通过；其他容器未重启。发布证据、回执和源码 bundle 位于 `reader-unified-player-20261206/`。
- 已安装 PWA 请使用“我的 → 立即更新”。真实 iPhone、实际投屏、所有外部源及长时间连续播放未验证；源站跨域和编码限制仍适用，iPhone TS/FLV 设备转封装需要 iOS 17.1+，没有加入完整视频重编码。

## TVBox 直播覆盖层（2026-12-06）

- 直播默认展开分组和频道，竖屏覆盖底部、横屏覆盖左侧；切台保留选台面板。移除菜单打开时上移视频的处理，视频始终使用原有完整播放区域。
- 参考 TVBox 的点击分区：左侧选台、中央频道信息、右侧设置。移除直播暂停按钮、双击暂停和空格暂停；浏览器阻止自动播放时仍保留一次性“点击播放”入口。隐藏覆盖层同时设为 inert，避免不可见控件参与键盘操作。
- 频道、线路和设置使用同一播放页面的覆盖层，取消重复的三个菜单分页；选台面板保留线路、设置和全屏入口。直播优先对整个播放器请求全屏，不使用会丢失覆盖层的 iPhone 原生视频全屏。点播继续使用独立常规播放器。
- 前端相关 34 项、PWA 25 项及生产类型检查/构建通过。Chromium/WebKit 各验证 320×568、390×844、844×390、1280×800 直播布局，以及独立点播的时间轴、倍速、比例和选集，共 10 组通过；PWA 根路径/子路径的离线重开和多标签更新检查通过。
- 本次仅发布静态前端，保留后端镜像、业务数据和插件；发布证据、网页回退备份位置及资源校验见工作区 `reader-tvbox-overlay-20261206/`。真实手机、全部外部频道和长期连续播放未验证。

## 直播半透明悬浮控制面板精简（2026-12-06）

- 进入直播直接全屏播放画面，不再默认展开选台抽屉遮挡视频；取消隐形左/中/右盲点区，单击画面任意处平滑呼出/隐藏极简半透明顶/底控制条。
- 频道、线路、设置改为 TVBox 风格半透明悬浮窗（含平滑滑入/缩放/淡入动画与微交互），去掉双玻璃岛、独立右侧锁钮、拖拽条及各处重复按钮与嵌套边框。
- 点选频道后保持选台浮窗展开方便连续切台，仅在点击视频空白处、关钮或 `Esc` 时收起；竖屏改为横向滑动分组条 + 整宽单列列表，搜索收进顶栏图标按需展开。
- 线路即使只有 1 条也始终显示（`线路 1/1`），分辨率即使只有 1 个也始终展示（顶栏标签 + 设置浮窗）；画面比例精简为适应/铺满/拉伸三档，仅在支持系统全屏的设备上显示全屏按钮。
- 完成 `ponytail-review` 审查与修复（消除顶栏分辨率重复展示、`Esc` 优先退出行内搜索、补齐空源外链保护及触控目标尺寸）；前端 8 套 44 项测试（含设计令牌、CSS 类名、图标）、类型检查、生产构建及 Chromium 390×844 / 844×390 / 1280×800 实拍验收通过。

## 同步与发布记录：2026-12-09（上游 855005d）

- 状态：已完成合并、`ponytail-review` 审查与正式上线（https://wuxf.top/reader/）。
- 合并前 custom：`8ef08b41d043a02b787b2c34a350bfbe5b69d7bc`；回退标签：`custom-before-upstream-20261209`；发布标签：`custom-release-upstream-20261209`（指向合并提交 `e46c5f66832503573d91aa3c447ca0993f10f621`）。
- 固定上游：`855005d16aec454455a4e93daf1db8ae7c021394`，相对上次基线 `188a654` 吸收 26 个提交（TXT 多编码检测、影音库删除/改路径、EPUB 跨文件章节 `#750` 与样式修复、Ruby 注音过滤及 FTS/AI 摘要版本校验）。`main` 已 fast-forward 至 `855005d`。
- 8 处冲突解决与审查要点：`ai-companion.ts` 与 `library-fts.ts` 保留共享缓存仅基于原始正文（不混入个人 `ReadingOverrideService` 纠错）的安全契约，同时接入 `text_version = 1` 与 `readableText(htmlSearchSource(raw))` 去 Ruby 注音；`reader-chrome.tsx` 保留定制设置首页并在 `SettingsBody` 补齐 9 种 TXT 编码选项；`reader-view.ts` / `reader-screen.tsx` 保留定制行分页、`usesColumns` / `cancelDrag`、`currentChapter`，整合上游 `chapter-span` 跨文件跳转、`pageCache` 与 `readingQuote`。
- 验证结果（Node 22.23.1）：`server` 类型检查、构建、674 项测试（667 通过、7 缺真实媒体跳过、0 失败）；`web` 类型检查、生产构建（含 `.env.production`）、182 文件 1778 项 Vitest + 23 项 Node 测试全部通过；`android/scripts/check-shell.sh` 通过。
- 正式部署：衍生镜像 `reader-github:upstream-20261209-e46c5f6`（基于 `reader-github:tv-ux-sources-20261206-b7ea5a1` 替换 `/app/dist`），静态前端 `/opt/reader/web-upstream-20261209-e46c5f6`（保留旧哈希资源供在线 PWA 平滑升级），HTTP 独立播放页 `/opt/reader/device-player-0bf7ec7` 未变。停服冷备：`/opt/reader/backups/upstream-20261209-e46c5f6-20261209-152921Z`。容器健康检查 `healthy`，`/api/v1/health` 返回 `ok`，`index.html` 与 `sw.js` 的磁盘/本机 HTTP/公网 HTTPS SHA-256 完全一致。

## 永久服务端回归清单（合并主线必查）

每次合并 `upstream/main` 后，必须核对以下三项后端核心定制契约未被主线覆盖：

1. **远程视频设备直连（`server/src/http/routes/media.ts`、`server/src/media/playback.ts`、`server/src/http/routes/source-playback.ts`）**：外部/远程视频强制走设备直连，不回退服务端流代理；旧 TV 转流入口持续返回 `410`。
2. **共享全文索引与 AI 伴读原文隔离（`server/src/services/ai-companion.ts`、`server/src/services/library-fts.ts`）**：共享缓存只基于原始正文（`raw:` 键隔离，绝不混入个人 `ReadingOverrideService` 纠错），且保留 `text_version = 1` 校验。
3. **新章节角标数据库列与向后兼容（`server/src/db/schema.ts`）**：保留 `chapter_subscriptions.pending_chapter_ids` 及平滑迁移，旧 `new_chapters` 累计列维持兼容。

## 2026-12-12 阅读缓存、翻页与 TV 回归约定

- 上次线上基线为 `bc33704`。聚合搜索先固定批次再按失败状态调整批内顺序，续搜时校验规则列表版本。验证 8 个规则中首个请求失败、第二批仍能完整覆盖其余来源，以及配置变化时提示重新搜索。
- TV 状态按服务、账号和来源隔离。旧版无归属的本地历史保留在浏览器中，不自动归入当前账号。独立播放器使用服务端下发的账号和来源摘要。持久化直播页每个作用域最多 6 条，内存最多 12 条。窄屏预热最多 2 组，其他屏幕最多 4 组，省流、2G 或后台时跳过。
- 小说续读的窗口提示只用于定位，仍需匹配目录版本、章节 href 和正文缓存。旧数据按 4 个窗口一批回退查找。目录打开后，新写入的章节增量标记，避免预缓存每写入一章就重新扫描。默认预缓存仍为 3 章。
- `custom-chapter-warmer.ts` 负责相邻章节调度、去重与取消，`custom-page-motion.ts` 负责翻页阈值、边缘阻尼和收尾时长。主阅读器仍负责视图生命周期。上游若改动窗口、翻页或手势，需覆盖跨窗口、快速反向滑动、离线回退及取消。
- 索引定位基准使用浏览器 IndexedDB、100 个窗口、每窗口 50 章，在第 81 个窗口恢复，预热两轮后交替测量各 20 次。与原版本相比，提示命中时读取窗口从 99 次降至 1 次。该计数不包含界面渲染和远程进度同步，不能直接换算为整本书的打开速度。

## 2026-12-16 主线合并与正式发布

- 从 `custom-before-upstream-20261216`（`f15189d`）合并上游 `855005d..b2b7330` 的两个提交。发布标签 `custom-release-upstream-20261216` 指向 `fc55c38ee222184896bea201a7718d0d22074aad`。本机另存合并前 bundle。
- 上游改动 24 个文件，17 个与定制重叠，10 个文件出现 19 处冲突。接入 #755 的目录可读性检查和 Docker 入口支持。生产衍生镜像保持原有 all-in-one 启动方式，未切换 PUID/PGID。接入 #756 按来源查看已获取书籍、同步书架和刷新缓存，保留目录预览、跨源搜索、角标和手动追更。无数据库迁移。
- 审查中补上来源身份核验、离线移出保留待同步进度和永久删除保护。四个来源入口复用 useSourceShelf，四条查询共用 custom-shelf-badges，额外的导航缓存规则归入 custom-navigation。相对各自上游，api/query.ts 的差异从 31 行降至 15 行。下次按本文模块表复查搜索会话与翻页，记录实际冲突变化。
- Node 22.23.1 下前后端类型检查和构建通过。服务端全量 691 通过，跳过的 7 项用系统 FFmpeg 补跑，媒体组 8/8 通过，重点回归 78/78。Web 1828 项 Vitest 和 23 项 Node 测试通过，负载下超时的同步组单跑 48/48 通过。Android Shell 检查通过，未做真机验收。
- Chromium 与 WebKit 来源发现、PWA 安装升级和离线启动通过。插件安装至章节阅读、触屏翻页、小说缓存、封面、后台下载、直播抽屉及主题检查通过。已知缺口是 react-app.mjs 仍等待旧的 POST /media/playback，超时后未跑完后续检查。合并未改动该脚本和播放器。用同一隔离库单独验证了 background-grants 授权、device-player.html 跳转和视频时间推进。后续应按独立播放器更新旧脚本。
- 生产镜像 `reader-github:upstream-20261216-fc55c38`，前端 `/opt/reader/web-upstream-20261216-fc55c38`。保留旧镜像及网页目录，冷备 `/opt/reader/backups/upstream-20261216-fc55c38-20261216-135114` 包含配置、播放器入口、data-main 和 books。SQLite quick_check 通过，发布前后账号、书籍、书架、进度、笔记、追更、获取和插件统计一致，插件仍为 1.8.10。
- 容器 healthy，公网 https://wuxf.top/reader/api/v1/health 正常。五个后端模块与构建文件一致，独立 HTTP 播放页校验通过。公网 HTTPS 的三个入口与本地逐字节一致。SHA-256 摘要为 index.html `b6cd83725a226f9339f355da0ff7d718f1dd241822284f848540182e46ad3f5f`，sw.js `259b535a0415ef0e71b2ff62bd09f1d9aa1b1dba2f85ffd50c15e9a9b7388239`。

## 2026-12-23 主线合并与正式发布

- 投屏版 `09786ce` 已先推送并标记 `custom-before-upstream-20261222`。合并 `b2b7330..6933d78` 的 39 个提交，发布标签 `custom-release-upstream-20261223` 对应 `529a4bbe8c2e2c5629dffdbf2f73731725910b1d`。预演涉及 43 个冲突文件、138 个文本冲突块，合并后再与目标执行 merge-tree 无冲突，结果与发布树一致。
- 保留独立投屏、字幕、来源导航、离线进度与主题。自动合并的阅读路径已补上译文变动时的分页失效和定位，TV 运行时资源随测试构建同步。下次先看本文“界面语言与双语阅读”一节的模块与退场条件。
- Node 22.23.1 前后端类型检查、生产构建、Android Shell 检查通过。服务端 705 项首轮通过 703 项，补齐媒体测试构建资源后启动隔离 2/2、语音 12/12 复测通过。Web 最终单次完整运行 202 个文件 1921/1921 通过（单项超时 15 秒），另有 Node 23/23 通过。
- 浏览器验收覆盖中英文布局、书源发现与插件安装、独立播放和全屏、直播、触控翻页、主题与状态栏、封面与小说缓存、后台下载、PWA 升级与离线启动。触控检查等待最后一帧，保留位移和页码断言。首次英文脚本误向线上发送一次测试登录，返回 401。已限制为本机服务并复测。未做实体设备投屏验收。
- 镜像 `reader-github:upstream-20261223-529a4bb`，网页 `/opt/reader/web-upstream-20261223-529a4bb`，旧版本及静态资源保留。冷备 `/opt/reader/backups/upstream-20261223-529a4bb-20261223-151558` 含配置、独立播放页、数据和书库。备份数据库 quick_check 通过，切换前后业务表计数一致，插件保持 1.8.10。
- 容器 healthy，重启 0 次。公网健康检查、独立 HTTP 播放入口、七个后端模块与公网 HTTPS 三个入口校验通过。index.html、sw.js、device-player.html 的 SHA-256 前 12 位依次为 `af2f500075c1`、`fbca108d6983`、`0194a7139fd7`。

## 2026-12-25 审计修复与上游 152bb76 合并

- 回退标签 `custom-before-20261225-release` 标记于 `b007e7e`。`main` 已 fast-forward 至 `upstream/main` `152bb76`（含 `3fe63c9` AI 思考参数与 `<think>` 剥离、`152bb76` 双语译文自定义 CSS）。
- `custom` 依次合入 `refactor/custom-boundaries-20261224`（`e23396a`，移动端书架/书源/搜索修复）、`fix/audit-optimizations-20261225`（`1f3d062` → `4b1fd13`，插件升级后清理旧 UUID 目录、视频深链返回循环修复、Cast 面板 `ready`/在途投屏与 `VideoCastSection` 订阅修复、TXT 惰性 `<template>` 解析与 `PageBackScope` LRU/回调保留）及 `upstream/main` `152bb76`（合并提交 `4f75ba3`）。
- 6 个冲突文件均保留双方能力：`ai-companion.ts` 保留 `custom-ai-digest` 原文隔离键并接入 `finalAiText`/`requestAiCompletion`；`settings.ts`、`reader-chrome.tsx` 与 `reader-screen.tsx` 保留 `autoCache`/主题记忆/本地设置模块并接入 `bilingualCss` 与 `BilingualCssEditor`；`reader-view.ts` 在 `reflowTranslations` 中保留 `cancelDrag()`、`pagination.invalidate()` 与 `usesTextPages()`/`usesColumns()` 分页恢复，同时支持 `setBilingualCss`；`reader-view.test.ts` 将 `setBilingualCss` 断言纳入 `epub`/`txt`/`chapters` 参数化分页用例。
- 验证结果（Node 22.23.1）：`server` 类型检查、构建、706 项测试（699 通过、7 缺真实媒体跳过、0 失败）；`web` 类型检查、生产构建、206 文件 1943 项 Vitest（并发全跑 205/206 通过，`image-viewer.test.tsx` 负载下超时项单独复测 8/8 通过）与 23 项 Node 测试全部通过。待复核、推送并执行生产发布。
