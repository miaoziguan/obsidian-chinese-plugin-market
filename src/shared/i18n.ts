/**
 * 界面文案（纯中文）
 *
 * 插件面向中文区 Obsidian 用户，界面只需中文。
 * - 文案集中在本文件的字典里，UI 代码调用 t(key)。
 * - 纯函数优先：t / pickLang 不依赖 Obsidian 运行时，可直接单测。
 */

/**
 * 文案字典：key → 中文文案。
 * 新增 UI 文案时在此登记，UI 处用 t("key") 取用。
 */
export const STRINGS = {
	// 通用
	"app.search": { zh: "插件搜索" },
	"app.loading": { zh: "加载中" },
	"stats.fetching": {
		zh: "正在拉取社区插件列表…",

	},
	"stats.plugins": { zh: "插件" },
	"stats.cache": { zh: "缓存" },

	// 搜索引导
	"guide.title": { zh: "搜索中文区插件" },
	"guide.hint": {
		zh: "在上方输入关键词，即可检索并展示社区插件卡片。支持 AI 语义、名称、作者等多种搜索方式。",

	},
	"guide.examples": { zh: "试试" },

	// 搜索模式
	"mode.keyword": { zh: "关键词" },
	"mode.local": { zh: "本地语义" },
	"mode.ai": { zh: "AI 语义" },
	// 搜索模式引导行（无查询时在搜索栏下方显示，帮助用户理解「何时用哪种模式」）
	"mode.guidance.keyword": { zh: "搜中文名、原名、作者；支持高级语法" },
	"mode.guidance.local": { zh: "本地向量语义召回，离线、免 API，按相关度排序" },
	"mode.guidance.ai": { zh: "用自然语言描述需求，AI 召回并排序" },
	"sort.popular.hint": {
		zh: "未安装插件置顶，已安装沉底，其余按下载量与更新时间排序——帮你聚焦尚未决策的插件。",

	},

	// 手动刷新（产品改进 #15）
	"action.refresh": { zh: "刷新列表" },
	"action.refresh.done": { zh: "已更新到最新插件列表" },
	// 一键检测已安装插件更新（产品改进）
	"action.checkUpdate": { zh: "检查更新" },
	"action.checkUpdate.upToDate": { zh: "已安装插件均已是最新" },
	"action.checkUpdate.available": { zh: "发现 {n} 个插件有更新" },
	"action.checkUpdate.failed": { zh: "检查更新失败，请稍后重试" },
	"action.checkUpdate.empty": { zh: "暂无可检测的已安装插件" },
	// 一键更新（桌面端：下载覆盖 + 重载；移动端不支持，引导回原生设置面板）
	"action.update": { zh: "更新" },
	"action.updateAll": { zh: "全部更新" },
	"action.update.done": { zh: "已更新 {name} 至 v{version}" },
	"action.update.failed": { zh: "更新失败：{msg}" },
	"action.update.noRepo": { zh: "无法获取插件仓库信息，请到设置面板更新" },
	"action.update.mobileBlocked": { zh: "移动端无法自动更新，请到设置面板更新" },
	"action.update.none": { zh: "没有可更新的插件" },
	"action.update.fetchFail": { zh: "{file} 下载失败 HTTP {code}" },
	"action.update.progress": { zh: "批量更新 {done}/{total}" },
	"action.update.current": { zh: "正在更新 {name}" },
	"action.update.summary": { zh: "批量更新完成：成功 {ok} / 失败 {fail}" },
	// 主视图页签：浏览 / 更新 / 直链
	"view.tab.browse": { zh: "浏览" },
	"view.tab.updates": { zh: "更新" },
	"view.tab.beta": { zh: "直链" },
	// 更新列表（主视图「更新」页签）
	"updates.empty": { zh: "暂无可用更新" },
	"updates.empty.hint": { zh: "点「检查更新」检测已安装插件是否有新版本" },
	"updates.selectAll": { zh: "全选" },
	"updates.deselectAll": { zh: "取消全选" },
	"updates.updateSelected": { zh: "更新所选 ({n})" },
	"updates.updateAll": { zh: "全部更新" },
	"updates.count": { zh: "已选 {n} / 共 {m}" },
	"updates.versionDiff": { zh: "{local} → {latest}" },
	"updates.summary": { zh: "更新完成：成功 {ok} / 失败 {fail}" },
	"updates.checking": { zh: "正在检测更新…" },
	// 视图切换：待更新（默认，只列有新版可更的）/ 全部已安装（含已是最新、已固定、已停用）
	"updates.view.pending": { zh: "待更新" },
	"updates.view.installed": { zh: "全部已安装" },
	// 全部已安装视图的状态分组
	"updates.group.outdated": { zh: "可更新" },
	"updates.group.latest": { zh: "已是最新" },
	"updates.group.disabled": { zh: "已停用" },
	"updates.tag.latest": { zh: "最新" },
	"updates.tag.disabled": { zh: "已停用" },
	"updates.installedNone": { zh: "未检测到已安装的社区插件" },
	"updates.installedNone.hint": { zh: "直链安装的插件与主题请看「直链」页签" },
	// 版本固定（BRAT 式）：为单个已安装插件锁定版本，或保持跟随最新
	"updates.pinned.title": { zh: "已固定版本" },
	"updates.pinned.hint": { zh: "以下插件已锁定在指定版本，不再参与自动更新检测" },
	"updates.pin": { zh: "选择版本" },
	"version.title": { zh: "选择版本 · {name}" },
	"version.latest": { zh: "保持最新（自动更新）" },
	"version.latest.hint": { zh: "跟随仓库最新版本，检测到新版本时提示更新" },
	"version.loading": { zh: "正在获取版本列表…" },
	"version.empty": { zh: "未获取到可用版本" },
	"version.empty.hint": { zh: "该仓库可能没有发布 Release 或 Tag" },
	"version.rateLimited": { zh: "GitHub 请求已限流，备用版本源也未能获取。请稍后刷新重试" },
	"version.networkError": { zh: "无法连接版本源，请检查网络或代理后刷新重试" },
	"version.fail": { zh: "获取版本列表失败：{msg}" },
	"version.pinned": { zh: "已固定 v{version}" },
	"version.unpin.failed": { zh: "取消固定失败：{msg}" },
	"version.current": { zh: "当前" },
	"version.pin.done": { zh: "已将 {name} 固定到 v{version}" },
	"version.unpin.done": { zh: "已将 {name} 改为保持最新" },
	"version.refresh": { zh: "刷新" },
	// 智能混合翻译（AI 优先，失败自动降级 B 站/Google/MyMemory 免费引擎）
	"action.aiTranslate": { zh: "智能混合翻译" },
	"action.aiTranslate.disabled": { zh: "智能混合翻译（未配置）" },
	// 翻译通道名（详情页 README 翻译按钮/标签）
	"channel.free": { zh: "免费翻译（B 站优先）" },
	"channel.tencent": { zh: "腾讯云翻译" },
	"channel.baidu": { zh: "百度机器翻译" },
	"channel.macos": { zh: "macOS 系统翻译" },
	"ai.translate.guide": { zh: "配置 AI 搜索 API Key 后优先用 AI 翻译，未配置则自动使用 B 站/Google/MyMemory 免费引擎混合翻译" },
	"ai.translate.progress": { zh: "混合翻译中 {done}/{total}" },
	"ai.translate.done": { zh: "已用混合翻译 {n} 个插件" },
	"ai.translate.running": { zh: "混合翻译进行中…" },
	"ai.translate.rerun": { zh: "正在「未翻译」筛选态，点击重新翻译" },
	"ai.translate.hint": { zh: "还有 {n} 个插件未翻译，点击智能混合翻译" },
	"ai.translate.free": { zh: "未配置 AI，将使用 B 站/Google/MyMemory 免费引擎混合翻译" },
	"ai.translate.none": { zh: "当前列表内所有插件均已翻译" },
	// 刷新后的「新增插件翻译增量」提示（本地集合 diff，无需网络）
	"refresh.newPlugins": { zh: "本次新增 {n} 个插件" },
	"refresh.newTranslated": { zh: "已自动翻译 {n} 个" },
	"refresh.newUntranslated": { zh: "未译 {n} 个" },
	"stats.updatedAt": { zh: "上次更新" },
	"time.minutesAgo": { zh: "{n} 分钟前" },
	"time.daysAgo": { zh: "{n} 天前" },
	"placeholder.keyword": {
		zh: "搜索插件名称或作者...",

	},
	"placeholder.local": {
		zh: "本地语义搜索，如「做思维导图的插件」...",

	},
	"placeholder.ai": {
		zh: "用自然语言描述需求，如「做思维导图的插件」...",

	},
	// AI 等待提示
	"ai.pending.title": { zh: "按 Enter 运行 AI 语义搜索" },
	"ai.pending.hint": {
		zh: "AI 模式会理解自然语言需求（如「做思维导图的插件」），按 Enter 后由 AI 召回并排序。",

	},

	// 加载失败
	"error.title": { zh: "加载失败" },
	"error.fetch": {
		zh: "无法获取社区插件列表：",

	},
	"error.retry": { zh: "重试" },
	"error.mirror": { zh: "重新探测数据源并重试" },
	"error.mirrorSettings": { zh: "数据源设置" },
	"error.activeSource": { zh: "（当前生效通道：{source}，可点「重新探测」）" },
	"error.guide": { zh: "返回搜索引导" },

	// 加载进度（UX: 分阶段提示，减少等待焦虑）
	"loading.translating": { zh: "正在合并离线翻译词典…" },
	"loading.stats": { zh: "正在加载插件统计数据…" },
	"loading.rendering": { zh: "正在渲染插件列表…" },
	"loading.tm.resolving": { zh: "正在准备翻译记忆库索引…" },
	"loading.tm.scanning": { zh: "正在扫描翻译记忆库… {current}/{total}" },
	"loading.tm.indexing": { zh: "正在索引已采纳译名… {current}/{total}" },
	"loading.tm.merging": { zh: "正在合并离线翻译词典… {current}/{total}" },
	"loading.tm.done": { zh: "已加载 {total} 条翻译记忆，正在合并…" },

	// 空状态
	"empty.noData": { zh: "暂无数据" },
	"empty.noData.filter": {
		zh: "当前筛选条件下没有插件。切换上方筛选胶囊试试。",

	},
	"empty.noMatch": { zh: "未找到匹配的插件" },
	"empty.clearFilter": {
		zh: "试试更换关键词，或清除来源筛选查看全部结果。",

	},
	"empty.clearAction": { zh: "清除筛选查看全部" },
	"empty.tryAI": { zh: "试试 AI 语义搜索" },
	"empty.tryKeyword": { zh: "试试关键词搜索" },
	"empty.ai.hint": {
		zh: "用自然语言描述你的需求，如「做思维导图的插件」，按 Enter 触发 AI 召回+排序。",

	},
	"empty.local.pending": { zh: "按 Enter 运行本地语义搜索" },
	"empty.local.hint": {
		zh: "本地语义模式用向量召回相关插件（离线、免 API）。按 Enter 触发。",

	},

	// 来源标签
	"source.custom": { zh: "自定义" },
	"source.bulk": { zh: "批量词典" },
	"source.online": { zh: "在线翻译" },
	"source.ai": { zh: "AI翻译" },
	"source.original": { zh: "未翻译" },

	// 官方推荐（羽鳞君策划，随包发布的 plugin-recommend.json）
	"recommend.badge": { zh: "推荐" },
	"yulin.badge": { zh: "羽鳞精选" },
	// 悬停 / 点击「羽鳞精选」徽标时展示的入选标准
	"yulin.badge.criteria": {
		zh: "羽鳞精选v1.0标准公示\n1. 官方正式上线插件\n2. Health 评级 4 格全绿\n3. Review 评级 4 格全绿\n4. 插件支持中文语言体系\n5. 插件得到羽鳞君认可",
	},
	"recommend.filter": { zh: "推荐" },
	"recommend.title": { zh: "官方推荐" },
	"recommend.section.collapse": { zh: "收起" },
	"recommend.section.expand": { zh: "展开" },

	// 卡片操作
	"card.detail": { zh: "详情" },
	"card.copy": { zh: "复制 ID" },
	"card.copy.done": { zh: "已复制 ✓" },
	"card.copy.fail": { zh: "复制失败" },
	"card.repo": { zh: "打开仓库" },
	"card.market": { zh: "社区市场" },
	"card.install": { zh: "安装" },
	"card.installing": { zh: "安装中…" },
	"card.enable": { zh: "启用插件" },
	"card.disable": { zh: "禁用插件" },
	"card.favorite": { zh: "收藏" },
	"card.insight": { zh: "了解功能" },
	"card.sysTranslate": { zh: "系统翻译" },
	"card.sysTranslate.done": { zh: "已用系统翻译补全" },
	"card.sysTranslate.partial": { zh: "系统翻译完成，其中 {n} 段失败已保留原文（可稍后重试）" },
	"card.sysTranslate.fail": { zh: "系统翻译失败（请确认「快捷指令」App 中有名为「CPM 系统翻译」的指令，且为：接收输入 → 翻译文本到中文 → 停止并输出）" },
	"card.desc.expand": { zh: "展开" },
	"card.desc.collapse": { zh: "收起" },
	"card.original.hint": { zh: "未翻译 · 在线翻译未命中，可手动补译" },
	"card.name.toggleOriginal": { zh: "点击显示英文原名" },
	"card.name.toggleBack": { zh: "点击返回中文译名" },
	"card.installed.on": { zh: "已启用" },
	"card.author.tip": { zh: "作者：{author}（点击只看该作者的插件）" },
	"card.matchSignal.title": { zh: "该结果因「{sig}」命中而被召回" },
	"card.installed.off": { zh: "已安装" },
	"card.uninstall": { zh: "卸载插件" },
	"confirm.uninstall.title": { zh: "卸载「{name}」？" },
	"confirm.uninstall.message": {
		zh: "将删除该插件的整个目录（含其自身的配置数据）。此操作不可撤销、无回收站。",
	},
	"card.uninstalling": { zh: "卸载中…" },
	"card.uninstall.confirm": { zh: "确定卸载「{name}」？插件文件将从磁盘删除，此操作不可撤销。" },
	"card.uninstall.done": { zh: "已卸载 {name}" },
	"card.uninstall.fail": { zh: "卸载 {name} 失败：{reason}" },
	"card.openSettings": { zh: "打开插件设置" },
	"favorite.added": { zh: "已收藏" },
	"favorite.removed": { zh: "已取消收藏" },

	// 详情弹窗
	"detail.back": { zh: "← 返回" },
	"detail.drawer.close": { zh: "关闭" },
	"detail.drawer.title": { zh: "插件详情" },
	"detail.author": { zh: "作者" },
	"detail.id": { zh: "ID" },
	"detail.downloads": { zh: "下载量" },
	"detail.updated": { zh: "最近更新" },
	"detail.readme": { zh: "README" },
	"detail.readme.loading": { zh: "正在加载 README…" },
	"detail.readme.empty": { zh: "README 内容为空。" },
	"detail.readme.noRepo": {
		zh: "该插件未提供仓库信息，无法加载 README。",

	},
	"detail.readme.noUrl": { zh: "无法构造 README 地址。" },
	"detail.readme.backOriginal": { zh: "返回原文" },
	"detail.readme.translate": { zh: "翻译 README" },
	"detail.readme.translatingN": { zh: "翻译中 {n}/{m}…" },
	"detail.readme.noChannel": { zh: "无可用翻译通道" },
	"detail.readme.changeChannel": { zh: "切换翻译通道" },
	"detail.readme.showOriginal": { zh: "查看原文" },
	"detail.readme.translateFailed": { zh: "翻译失败，请重试。" },
	"detail.readme.noContent": { zh: "请先加载 README。" },
	"detail.readme.copy": { zh: "复制 README" },
	"detail.readme.copy.done": { zh: "已复制" },
	"detail.readme.noTranslator": {
		zh: "请先在设置中配置 LLM（AI 搜索）或腾讯翻译 API。",
	},

	// 评测台账（P3）：详情抽屉内「我的评测」编辑区
	"journal.title": { zh: "我的评测" },
	"journal.status": { zh: "状态" },
	"journal.rating": { zh: "评分" },
	"journal.verdict": { zh: "弃用原因" },
	"journal.notePlaceholder": { zh: "记下踩过的坑、为什么留 / 走、替代方案…" },
	"journal.autoFacts": { zh: "自动记录" },
	"journal.uninstalledAt": { zh: "卸载于" },
	"journal.installCount": { zh: "安装次数" },
	"card.tried": { zh: "装过" },
	"card.review": { zh: "评测" },
	"settings.review.folder": { zh: "评测台账笔记目录" },
	// 评测台账（阶段5）：独立标签页「我的插件足迹」视图
	"journal.footprint": { zh: "我的插件足迹" },
	"journal.footprint.count": { zh: "共 {total} 条评测 · {unread} 条未读" },
	"journal.openCmd": { zh: "打开我的插件足迹" },
	"journal.empty": { zh: "还没有评测记录。打开任意插件详情，点头部的「评测」按钮写下你的使用体验，它就会出现在足迹里。" },
	"journal.emptyHintTitle": { zh: "还没有评测记录" },
	"journal.guideInstalled": { zh: "你已安装 / 装过的插件，其安装历史会被自动记录——写完评测后会一起出现在足迹里。" },
	"journal.col.name": { zh: "插件" },
	"journal.col.status": { zh: "状态" },
	"journal.col.rating": { zh: "评分" },
	"journal.col.verdict": { zh: "原因" },
	"journal.col.first": { zh: "首次安装" },
	"journal.col.active": { zh: "最近动态" },
	"journal.col.uninstalled": { zh: "最后卸载" },
	"journal.col.note": { zh: "备注" },
	"journal.estimated": { zh: "估算值：该插件在足迹开始记录之前就已安装，时间取自插件目录的文件时间" },
	// 插件依赖提示与关联（dep）
	"dep.section": { zh: "依赖" },
	"dep.required": { zh: "必需" },
	"dep.optional": { zh: "可选" },
	"dep.minVersion": { zh: "需 ≥ {v}" },
	"dep.maybe": { zh: "可能" },
	"dep.status.ok": { zh: "已就绪" },
	"dep.status.missing": { zh: "未安装" },
	"dep.status.disabled": { zh: "已安装未启用" },
	"dep.status.outdated": { zh: "版本过低" },
	"dep.status.unknown": { zh: "非官方渠道" },
	"dep.action.install": { zh: "安装" },
	"dep.action.enable": { zh: "启用" },
	"dep.action.update": { zh: "更新" },
	"dep.dependents": { zh: "被依赖（{n}）" },
	"dep.dependents.hint": { zh: "以下插件依赖它，改动前留意影响面" },
	"dep.modal.title": { zh: "{name} 还缺依赖" },
	"dep.modal.desc": { zh: "这些插件不装上（或没启用），{name} 无法正常工作：" },
	"dep.modal.dismiss": { zh: "知道了" },
	"card.depBadge": { zh: "需 {name}" },
	"card.depBadge.more": { zh: "需 {name} +{n}" },
	"journal.search": { zh: "搜索" },
	"journal.filterAll": { zh: "全部" },
	"journal.filterTried": { zh: "仅装过" },
	"journal.verdictAll": { zh: "全部原因" },
	"journal.copy": { zh: "复制为 Markdown" },
	"journal.copyDone": { zh: "已复制" },
	"journal.copyFail": { zh: "复制失败" },
	"journal.emptyFilter": { zh: "没有匹配的插件" },
	"journal.status.using": { zh: "在用" },
	"journal.status.abandoned": { zh: "弃用" },
	"journal.status.watching": { zh: "观望" },
	"journal.status.tried": { zh: "装过" },
	"journal.openFail": { zh: "找不到主视图" },
	"settings.review.folder.desc": { zh: "留空 = 默认藏进 Obsidian 私有配置目录；填 vault 相对路径可让笔记出现在文件树" },

	// 一键了解功能（基于仓库 manifest 元数据，不读 README）
	"detail.insight": { zh: "了解功能" },
	"insight.descHint": { zh: "综合 manifest、main.js 实际命令与 README 由 AI 生成（缓存 24 项以内，旧版自动重算）" },
	"insight.noContent": { zh: "暂无可用信息。" },
	"insight.noAI": { zh: "未配置 AI，已显示官方描述。" },
	"insight.loading": { zh: "正在了解插件功能…" },
	"insight.failed": { zh: "了解功能失败" },
	// 相似推荐面板
	"detail.similar": { zh: "相似推荐" },
	"detail.similar.none": { zh: "暂无相似推荐" },
	"detail.similar.hint": { zh: "基于同分类和功能标签推荐" },
	"detail.similar.more": { zh: "查看更多" },
	"detail.similar.installed": { zh: "已安装" },

	// 设置面板
	"settings.title": { zh: "插件搜索设置" },
	"settings.engineAndAi": { zh: "翻译引擎" },
	"settings.engineAndAi.desc": { zh: "翻译引擎配置（批量词典、MyMemory、腾讯 API）。" },
	"settings.dataSource": { zh: "数据源" },
	"settings.dataSource.desc": { zh: "插件列表 / 统计 / README / 安装与更新统一走自适应数据源：默认直连 GitHub，受限时自动降级到加速通道。" },
	"settings.cacheQuality": { zh: "缓存与质量" },
	// AI 能力
	"settings.ai.title": { zh: "AI 能力" },
	"settings.ai.title.desc": { zh: "配置 AI 语义搜索、排序理由和深度对比功能所需的接口参数" },
	// 自托管翻译源（DeepLX / LibreTranslate）
	"settings.selfHosted.title": { zh: "自托管翻译源（可选）" },
	"settings.selfHosted.desc": {
		zh: "填你本机运行的 DeepLX / LibreTranslate 地址（如 http://localhost:1188），质量优先且零成本、数据不出本机。留空则不启用，不影响现有免费翻译。DeepLX 质量优于 LibreTranslate，多源按质量序自动排序。",
	},
	"settings.selfHosted.empty": { zh: "尚未配置自托管翻译源，使用默认免费翻译（Google / MyMemory）。" },
	"settings.selfHosted.add": { zh: "添加翻译源" },
	"settings.selfHosted.addBtn": { zh: "+ 添加" },
	"settings.selfHosted.type.deeplx": { zh: "DeepLX" },
	"settings.selfHosted.type.libretranslate": { zh: "LibreTranslate" },
	"settings.ai.enable": { zh: "启用 AI 能力" },
	"settings.ai.enable.desc": {
		zh: "开启后一键翻译与语义搜索同时生效，关闭则回退到免费机翻。",
	},
	"settings.ai.baseUrl": { zh: "API Base URL" },
	"settings.ai.baseUrl.desc": {
		zh: "OpenAI 兼容接口地址。默认 DeepSeek，可改为通义千问 / 智谱 / 硅基流动 / 本地模型等。根地址默认补 /v1；也可填 API 前缀（如智谱 https://open.bigmodel.cn/api/paas/v4）或完整的 /chat/completions 端点，已有路径会保留。",

	},
	"settings.ai.key": { zh: "API Key" },
	"settings.ai.key.desc": {
		zh: "你的 API 密钥（不会上传到任何第三方服务器）。",

	},
	"settings.ai.model": { zh: "模型名称" },
	"settings.ai.model.desc": {
		zh: "如 deepseek-chat、qwen-plus、glm-4-flash 等。",

	},
	"settings.ai.test": { zh: "测试连接" },
	"settings.ai.test.desc": { zh: "发一次最小请求，验证 API Key 与地址是否可用。" },
	"settings.ai.test.btn": { zh: "测试连接" },
	"settings.ai.test.noKey": { zh: "请先填写 API Key" },
	"settings.ai.test.ok": { zh: "连接成功" },
	"settings.ai.test.badKey": { zh: "连接失败：API Key 无效或已过期" },
	"settings.ai.test.badKey.hint": {
		zh: "请按顺序排查：\n① Key 与 Base URL 是否属于同一平台（最常见：DeepSeek Key 配成了硅基流动 URL，或反之）\n② Key 是否正确、未过期，可在平台控制台新建一个测试\n③ 模型名是否在平台支持列表中（大小写敏感）\n④ 网络是否可达该 Base URL（海外模型需特殊网络）",
	},
	"settings.ai.test.rate": { zh: "连接失败：请求过于频繁或额度不足，请稍后重试" },
	"settings.ai.test.server": { zh: "连接失败：服务器错误" },
	"settings.ai.test.http": { zh: "连接失败" },
	"settings.ai.test.netfail": { zh: "网络连接失败，请检查 API URL 或网络设置" },
	"settings.ai.test.fail": { zh: "连接失败" },
	"settings.baidu.test": { zh: "测试连接" },
	"settings.baidu.test.desc": { zh: "发一次最小请求，验证 APP ID 与密钥是否可用。" },
	"settings.baidu.test.btn": { zh: "测试连接" },
	"settings.baidu.test.noKey": { zh: "请先填写 APP ID 与密钥" },
	"settings.baidu.test.testing": { zh: "正在测试连接..." },
	"settings.baidu.test.ok": { zh: "连接成功" },
	"settings.baidu.test.badKey": { zh: "连接失败：APP ID 或密钥无效，或未开通通用翻译服务（请检查 appid 是否在白名单、余额是否充足）" },
	"settings.baidu.test.rate": { zh: "连接失败：请求过于频繁或额度不足，请稍后重试" },
	"settings.baidu.test.server": { zh: "连接失败：服务器错误" },
	"settings.baidu.test.http": { zh: "连接失败" },
	"settings.baidu.test.netfail": { zh: "网络连接失败，请检查网络设置" },
	"settings.baidu.test.fail": { zh: "连接失败" },
	"settings.ai.showReason": { zh: "显示 AI 排序理由" },
	"settings.ai.showReason.desc": {
		zh: "在插件卡片中显示 AI 为什么推荐该插件（会增加 token 消耗）。",

	},
	// P1.1：线上真实 query 采样（默认关闭、显式 opt-in）
	"settings.querySampling.title": { zh: "搜索样本（可选）" },
	"settings.querySampling.enable": { zh: "允许发送脱敏搜索样本" },
	"settings.querySampling.enable.desc": {
		zh: "默认关闭。开启并填写接收端后，只发送查询长度/语言形状、已识别意图与否定计数、前 10 名聚合排序指标；不会发送原始 query、插件 ID、标题、描述或全文。",
	},
	"settings.querySampling.endpoint": { zh: "自托管接收端" },
	"settings.querySampling.endpoint.desc": {
		zh: "仅支持 HTTPS；本机开发可用 http://localhost。接收端由你控制，插件不会预置第三方地址。",
	},
	"settings.querySampling.rate": { zh: "采样比例" },
	"settings.querySampling.rate.desc": { zh: "每次成功的 AI / 本地语义搜索按此概率发送一条，不影响搜索结果。" },
	"settings.querySampling.rate.01": { zh: "1%" },
	"settings.querySampling.rate.05": { zh: "5%" },
	"settings.querySampling.rate.1": { zh: "10%" },
	"settings.querySampling.rate.25": { zh: "25%" },
	"settings.querySampling.rate.100": { zh: "100%" },
	// Embedding
	"settings.embedding.title": { zh: "检索召回（Embedding / 关键词）" },
	"settings.embedding.desc": {
		zh: "召回方式决定「候选如何被找出来」。关键词=零依赖开箱即用；API 向量=语义更准（需支持 embedding 的接口）；本地模型=离线运行（首次需联网从 CDN 下载模型权重并缓存）。任何模式失败都会自动降级到关键词。",

	},
	"settings.embedding.mode": { zh: "召回方式" },
	"settings.embedding.mode.desc": {
		zh: "关键词：纯本地匹配（默认，无需下载任何模型，速度最快）；API 向量：调用云端 Embedding 接口做语义搜索（需填密钥）；本地模型：本机离线运行 transformers.js 模型做语义搜索（首次会自动下载量化模型权重约 23MB，无需联网即可语义检索）。",

	},
	"settings.embedding.keyword": { zh: "关键词（本地，默认）" },
	"settings.embedding.api": { zh: "API 向量（语义）" },
	"settings.embedding.local": { zh: "本地模型（离线语义）" },
	"settings.embedding.baseUrl": { zh: "Embedding Base URL" },
	"settings.embedding.baseUrl.desc": {
		zh: "OpenAI 兼容向量接口地址，可与聊天接口不同。根地址默认补 /v1；API 前缀或完整的 /embeddings 端点会保留已有路径。",

	},
	"settings.embedding.key": { zh: "Embedding API Key" },
	"settings.embedding.key.desc": {
		zh: "向量接口的密钥（可与聊天接口不同）。",

	},
	"settings.embedding.model": { zh: "Embedding 模型" },
	"settings.embedding.model.desc": {
		zh: "如 text-embedding-3-small（OpenAI）、nomic-embed-text（ollama）等。",

	},
	"settings.embedding.localModel": { zh: "本地模型名" },
	"settings.embedding.localModel.desc": {
		zh: "本地语义用的 transformers.js 模型 ID，默认 Xenova/multilingual-e5-small（中英跨语言，量化后约 118MB，首次自动下载；查询/文档会自动注入 e5 指令前缀）。一般无需修改；仅当你想换成其它本地模型（如 bge-m3、bge-small-zh-v1.5 等）时再填。注意 intfloat/multilingual-e5-small 官方仓库缺少 transformers.js 约定的量化文件命名，本地模式请填 Xenova/ 转换版。",

	},
	"settings.embedding.remoteHost": { zh: "模型下载源（默认镜像）" },
	"settings.embedding.remoteHost.desc": {
		zh: "本地模型权重的下载源。留空默认走 hf-mirror.com 镜像（国内实测约 540KB/s；HuggingFace 官方直连仅约 20KB/s，118MB 模型要约 2 小时且会触发加载超时）。海外或自托管可显式填 https://huggingface.co/ 等完整地址。修改后下次加载模型生效；浏览器按 URL 缓存，切换源后模型会重新下载。",

	},
	"settings.embedding.wasm": { zh: "ONNX Runtime WASM 路径（高级，可选）" },
	"settings.embedding.wasm.desc": {
		zh: "transformers.js 运行模型所需的 ONNX Runtime WASM 文件地址。留空则自动从官方 CDN 加载（需联网一次）。若你想完全离线运行，可把本仓库附带的 ort-wasm-simd-threaded.jsep.wasm 放到某个可访问路径并填其目录（末尾带 /）。绝大多数用户无需填写。",

	},
	"settings.embedding.warmupOnStartup": { zh: "启动时预热本地模型" },
	"settings.embedding.warmupOnStartup.desc": {
		zh: "开启后，进入 Obsidian 时会在浏览器空闲时段预加载本地向量模型，首次 AI 搜索/向量检索无需等待冷启动；代价是启动后约 3 秒会有一股明显卡顿（25MB WASM 编译 + 模型下载）。默认关闭：日常进入界面更顺滑，首次检索由懒加载自动覆盖。仅桌面端、且选了「本地」语义后端时生效。",
	},
	"settings.embedding.webgpu": { zh: "WebGPU 加速" },
	"settings.embedding.webgpu.on": {
		zh: "当前环境支持 WebGPU，本地向量搜索将走 GPU 加速（快）。",

	},
	"settings.embedding.webgpu.off": {
		zh: "当前环境未暴露 WebGPU（navigator.gpu），本地向量搜索将回退 WASM（较慢）。若你的 Obsidian 支持 WebGPU 却提示不可用，可尝试给 Obsidian 加 --enable-webgpu 启动开关。",

	},
	"settings.embedding.ready": { zh: "本地向量运行时" },
	"settings.embedding.ready.checking": { zh: "正在检测…" },
	"settings.embedding.ready.fail": { zh: "检测失败" },
	"settings.embedding.index": { zh: "本地向量索引" },
	"settings.embedding.index.btn": { zh: "构建/重建" },
	"settings.embedding.index.buildingBtn": { zh: "构建中…" },
	"settings.embedding.index.start": { zh: "开始后台构建（需本地模型，首次下载量化模型权重约 23MB，耗时数秒~十几秒）…" },
	"settings.embedding.index.building": { zh: "正在构建本地向量索引… {p}/{t}" },
	"settings.embedding.index.idle": { zh: "尚未构建。首次使用「本地语义」模式会自动构建；也可点击按钮手动预建（推荐，避免首次搜索等待）。" },
	"settings.embedding.index.done": { zh: "本地向量索引已就绪，可离线语义搜索。" },
	"settings.embedding.index.doneNotice": { zh: "✓ 本地向量索引构建完成（{p} 个插件），已可离线语义搜索。" },
	"settings.embedding.index.error": { zh: "构建失败" },
	"settings.embedding.index.errorNotice": { zh: "✗ 本地向量索引构建失败：" },
	"settings.diagnostics": { zh: "搜索诊断" },
	"settings.diagnostics.desc": { zh: "展示最近一次 AI / 本地语义搜索的耗时构成和候选命中证据，用于判断慢在哪一步、为什么排在这里。" },
	"settings.diagnostics.empty": { zh: "本次会话尚未执行过搜索。先在搜索框里搜一次，再回到这里查看。" },
	"settings.diagnostics.refresh": { zh: "刷新" },
	"settings.diagnostics.total": { zh: "总计 {total} ms" },
	"settings.diagnostics.local": { zh: "本地阶段 {local} ms（仅本地计算：关键词召回 / 标题模糊 / RRF，不含 LLM 与 embedding 往返）" },
	"settings.diagnostics.hint": { zh: "提示：「向量命中=0」通常说明索引没建好，而不是慢；「索引重建=1」说明这次搜索付了重建成本。本地阶段持续偏高时会自动在控制台告警。" },
	"settings.diagnostics.match.title": { zh: "命中诊断（最近一次搜索）" },
	"settings.diagnostics.match.summary": { zh: "{mode} · 最终结果 {results} 个 · 诊断候选 {candidates} 个" },
	"settings.diagnostics.match.empty": { zh: "本次搜索没有可用的召回候选诊断。" },
	"settings.diagnostics.match.rank": { zh: "关键词 {keyword} · 向量 {vector} · 标题 {title}" },
	"settings.diagnostics.match.score": { zh: "RRF {rrf} → 重排 {rerank}" },
	"settings.diagnostics.match.terms": { zh: "词：{value}" },
	"settings.diagnostics.match.phrases": { zh: "短语：{value}" },
	"settings.diagnostics.match.intents": { zh: "意图：{value}" },
	"settings.diagnostics.match.negative": { zh: "排除命中：{value}" },
	"settings.diagnostics.match.mode.ai": { zh: "AI 语义" },
	"settings.diagnostics.match.mode.local": { zh: "本地语义" },
	"settings.diagnostics.match.none": { zh: "—" },
	"settings.embedding.mobileWarn": { zh: "移动端提示：本地模型需下载约 26MB WASM 运行时并加载模型权重，可能占用大量内存、拖慢 Obsidian，弱网下首次加载也较慢。推荐使用「关键词」或「API 向量」模式。" },
	"settings.embedding.mobileLocalNotice": { zh: "移动端本地模型可能占用大量内存，如遇卡顿请切回关键词或 API。" },
	// 翻译引擎
	"settings.engine.bilibili": { zh: "启用 B 站翻译（免费）" },
	"settings.engine.bilibili.desc": {
		zh: "通过哔哩哔哩 Index-Translate 在线翻译插件名称、描述和选中的 README 文本，无需密钥。失败时尝试 Google 和已启用的 MyMemory。关闭后，卡片仍可使用其他翻译源。",
	},
	"settings.engine.myMemory": { zh: "启用 MyMemory 免费翻译" },
	"settings.engine.myMemory.desc": {
		zh: "无需密钥，每天 5000 字符免费，翻译后缓存到本地。",

	},
	// 腾讯翻译
	"settings.tencent.title": { zh: "腾讯云翻译（可选）" },
	"settings.tencent.secretId": { zh: "SecretId" },
	"settings.tencent.secretId.desc": { zh: "腾讯云 API 密钥标识" },
	"settings.tencent.secretKey": { zh: "SecretKey" },
	"settings.tencent.secretKey.desc": { zh: "腾讯云 API 密钥" },
	"settings.tencent.region": { zh: "Region" },
	"settings.tencent.region.desc": { zh: "API 调用地域，默认 ap-guangzhou" },
	// 百度机器翻译（可选）
	"settings.baidu.title": { zh: "百度机器翻译（可选）" },
	"settings.baidu.desc": {
		zh: "填百度通用翻译 API 的 APP ID 与密钥（需先在百度翻译开放平台开通通用翻译服务），质量与腾讯云翻译同档。留空则不启用，不影响现有免费翻译。",
	},
	"settings.baidu.appId": { zh: "APP ID" },
	"settings.baidu.appId.desc": { zh: "百度翻译开放平台分配的 APP ID" },
	"settings.baidu.key": { zh: "密钥" },
	"settings.baidu.key.desc": { zh: "百度翻译开放平台分配的密钥（Secret Key）" },
	"settings.mirror": { zh: "数据源模式" },
	"settings.mirror.desc": {
		zh: "默认直连 GitHub 原始源；仅当直连受限时才按能力自动尝试内置加速通道并记住可用通道，不改动你的设置。安装插件的 main.js 在直连不可用时也会经加速通道转发（第三方），届时会显式提示。",
	},
	"settings.mirror.auto": { zh: "自动（直连优先，失败加速）" },
	"settings.mirror.direct": { zh: "始终直连 GitHub" },
	"settings.mirror.github": { zh: "GitHub 原始" },
	"settings.mirror.jsdelivr": { zh: "jsDelivr" },
	"settings.mirror.custom": { zh: "自定义" },
	"settings.mirror.ghproxy": { zh: "gh-proxy（GitHub 加速代理）" },
	"settings.mirror.status": { zh: "当前生效通道" },
	"settings.mirror.status.desc": { zh: "自动模式下显示最近一次实际命中的通道；点击按钮可清除记忆并重新从直连探测。" },
	"settings.mirror.status.current": { zh: "当前生效：{source}" },
	"settings.mirror.reprobe": { zh: "重新探测" },
	"settings.mirror.reprobe.done": { zh: "已清除通道记忆，下次请求将从 GitHub 直连重新探测" },
	"settings.mirror.customBase": { zh: "自定义 / 备用镜像地址" },
	"settings.mirror.customBase.desc": {
		zh: "「自动」模式下作为附加备用通道；选「自定义」时作为主源。支持 https://mirror.example.com（替换 raw 域名）或含 {url} 的代理模板（如 https://gh-proxy.com/{url}，可覆盖安装资产）。",
	},

	// 默认偏好
	"settings.prefs": { zh: "默认偏好" },
	"settings.prefs.desc": {
		zh: "每次打开插件时的默认筛选和排序方式（随时可在主界面切换）。",
	},
	"settings.prefs.sortBy": { zh: "默认排序" },
	"settings.prefs.sortBy.downloads": { zh: "按下载量" },
	"settings.prefs.sortBy.updated": { zh: "按更新时间" },
	"settings.prefs.nameDisplay": { zh: "插件标题显示" },
	"settings.prefs.nameDisplay.desc": { zh: "插件名称的显示方式。前两种会替换标题（点标题可临时切换另一种语言）；「原名 + 译名并列」不改原名，只在后面附一行浅灰中文译名，原生已安装插件列表也会同步显示译名。" },
	"settings.prefs.nameDisplay.translated": { zh: "中文译名优先" },
	"settings.prefs.nameDisplay.original": { zh: "原标题优先" },
	"settings.prefs.nameDisplay.both": { zh: "原名 + 译名并列" },
	"settings.translateSettings": { zh: "设置页翻译" },
	"settings.translateSettings.desc": { zh: "即时机翻其他插件的设置页文案（名称、描述、按钮、下拉选项、占位符）。原生组件与 React 自绘的设置页都支持，基于本插件翻译引擎，无需维护词典。" },
	"settings.translateSettings.enable": { zh: "启用设置页翻译" },
	"settings.translateSettings.enable.desc": { zh: "打开任意插件设置页时，自动翻译其英文文案为中文（含 Copilot 等 React 自绘设置页）。关闭后重新打开设置页即恢复原文。" },
	"settings.translateSettings.provider": { zh: "翻译通道" },
	"settings.translateSettings.provider.desc": { zh: "免费模式会将设置文案发送至 B 站，失败时依次尝试 Google、已启用的 MyMemory 和已配置的百度。选择百度时仅使用百度。" },
	"settings.translateSettings.provider.free": { zh: "免费自动翻译（B 站优先）" },
	"settings.translateSettings.provider.baidu": { zh: "百度机器翻译（需配置）" },
	"settings.translateSettings.blacklist": { zh: "不翻译的插件 ID" },
	"settings.translateSettings.blacklist.desc": { zh: "逗号或空格分隔的插件 ID，这些插件的设置页保持原文（个别会读取自身 DOM 文案的插件可能需要加入）。" },
	"settings.translateSettings.clearCache": { zh: "清空翻译缓存" },
	"settings.translateSettings.clearCache.desc": { zh: "已翻译过的串会缓存在本地，清空后下次打开重新翻译。" },
	"settings.translateSettings.clearCache.btn": { zh: "清空缓存" },
	"settings.translateSettings.clearCache.tip": { zh: "清除设置页翻译的本地缓存" },
	"settings.translateSettings.cleared": { zh: "已清空设置页翻译缓存" },
	"settings.translateSettings.retranslate": { zh: "按插件重翻" },
	"settings.translateSettings.retranslate.desc": { zh: "选择某个插件后打开其设置页，跳过本地缓存用英文原文重新翻译一遍，只刷新该页文案对应的译文。" },
	"settings.translateSettings.retranslate.select": { zh: "选择要重翻的插件" },
	"settings.translateSettings.retranslate.btn": { zh: "打开并重翻" },
	"settings.translateSettings.retranslate.tip": { zh: "打开所选插件的设置页并强制重翻" },
	"settings.translateSettings.retranslate.noPlugin": { zh: "请先选择要重翻的插件" },
	"settings.translateSettings.retranslate.disabled": { zh: "请先启用「设置页翻译」" },
	"settings.translateSettings.retranslate.fail": { zh: "未能打开该插件设置页，请手动打开后重试" },
	"settings.translateSettings.retranslate.done": { zh: "已重翻 {name} 的设置页（{n} 条）" },
	"settings.prefs.sourceFilter": { zh: "默认来源" },
	"settings.prefs.sourceFilter.all": { zh: "全部来源" },
	"settings.prefs.sourceFilter.translated": { zh: "已翻译" },
	"settings.prefs.sourceFilter.bulk": { zh: "批量词典" },
	"settings.prefs.sourceFilter.online": { zh: "在线翻译" },
	"settings.prefs.sourceFilter.ai": { zh: "AI 翻译" },
	"settings.prefs.sourceFilter.original": { zh: "从未翻译" },

	"settings.cache": { zh: "缓存管理" },

	// 缓存管理子项
	"settings.cache.desc": { zh: "当前已缓存的译文（共" },
	"settings.cache.clear": { zh: "清除缓存" },
	"confirm.clearCache.title": { zh: "清除翻译缓存？" },
	"confirm.clearCache.message": {
		zh: "将清除本仓库当前缓存的 {n} 条译文。设备共享缓存和个人 AI 译文会保留，下次打开仍可复用。",
	},
	"confirm.clearAIDict.title": { zh: "清除 AI 固化资产？" },
	"confirm.clearAIDict.message": {
		zh: "将清除已固化的 {n} 条 AI 译文。这些内容不会重新生成，需要重新消耗 AI 额度翻译。",
	},
	"confirm.clearApprovedTM.title": { zh: "清除已采纳的翻译记忆？" },
	"confirm.clearApprovedTM.message": {
		zh: "将删除记忆库中全部已采纳的翻译笔记（vault 内文件）。此操作不可撤销，建议先备份。",
	},
	"confirm.clearSettingsTranslate.title": { zh: "清空设置页翻译缓存？" },
	"confirm.clearSettingsTranslate.message": {
		zh: "将清空设置界面的译文缓存，下次打开设置会重新翻译界面文案。",
	},

	// 更新管理
	"settings.updateManage": { zh: "更新管理" },
	"settings.updateManage.desc": {
		zh: "管理插件上线 / 更新窗口、维护健康度展示与下载趋势采样等偏好。",
	},
	"settings.updateManage.defaultNew": { zh: "默认上线窗口" },
	"settings.updateManage.defaultNew.desc": { zh: "打开市场时自动套用的「上线」筛选窗口。" },
	"settings.updateManage.defaultUpdated": { zh: "默认更新窗口" },
	"settings.updateManage.defaultUpdated.desc": { zh: "打开市场时自动套用的「更新」筛选窗口。" },
	"settings.updateManage.window.off": { zh: "不过滤" },
	"settings.updateManage.window.1": { zh: "24h" },
	"settings.updateManage.window.3": { zh: "3天" },
	"settings.updateManage.window.7": { zh: "7天" },
	"settings.updateManage.window.30": { zh: "30天" },
	"settings.updateManage.window.90": { zh: "90天" },
	"settings.updateManage.window.365": { zh: "1年" },
	"settings.updateManage.window.beyond365": { zh: "超1年未更新" },
	"settings.updateManage.window.beyond730": { zh: "超2年未更新" },
	"settings.updateManage.healthBadge": { zh: "显示健康度徽标" },
	"settings.updateManage.healthBadge.desc": {
		zh: "在卡片上用彩色点标注维护状态：活跃 / 放缓 / 停更风险。",
	},
	"settings.updateManage.demoteAtRisk": { zh: "停更风险插件沉底" },
	"settings.updateManage.demoteAtRisk.desc": { zh: "把判定为停更风险的插件在列表末尾折叠。" },
	"settings.updateManage.healthHealthy": { zh: "活跃阈值（天）" },
	"settings.updateManage.healthHealthy.desc": { zh: "≤ 该天数未更新判为「活跃」。" },
	"settings.updateManage.healthAging": { zh: "风险阈值（天）" },
	"settings.updateManage.healthAging.desc": { zh: "> 该天数未更新判为「停更风险」。" },
	"settings.updateManage.trendSampling": { zh: "启用下载趋势采样" },
	"settings.updateManage.trendSampling.desc": {
		zh: "定期记录下载量以绘制趋势（better-store 对齐）。关闭后将不再累积新趋势数据。",
	},
	"settings.updateManage.trendInterval": { zh: "采样间隔" },
	"settings.updateManage.trendKeep": { zh: "采样保留（天）" },
	"settings.updateManage.notifyInstalled": { zh: "已装插件更新提醒" },
	"settings.updateManage.notifyInstalled.desc": {
		zh: "已安装插件有新版本时，在卡片角落标红点（轻量提示，无后台推送）。",
	},
	"settings.updateManage.interval.3600000": { zh: "1 小时" },
	"settings.updateManage.interval.21600000": { zh: "6 小时" },
	"settings.updateManage.interval.43200000": { zh: "12 小时" },
	"settings.updateManage.interval.86400000": { zh: "24 小时" },

	// 插件 Profile（启用组合预设）
	"settings.profiles": { zh: "插件启用组合" },
	"settings.profiles.list": { zh: "预设列表" },
	"settings.profiles.desc": {
		zh: "把当前启用的插件集合存为命名预设，一键切换场景（写作 / 阅读 / 项目管理）。应用时会自动 diff 启用集，且不会关闭本插件。",
	},
	"settings.profiles.empty": { zh: "暂无预设。在下方输入名称保存当前启用集。" },
	"settings.profiles.name": { zh: "预设名称" },
	"settings.profiles.name.ph": { zh: "如：写作 / 阅读 / 项目管理" },
	"settings.profiles.save": { zh: "保存当前为预设" },
	"settings.profiles.apply": { zh: "应用" },
	"settings.profiles.delete": { zh: "删除" },

	"settings.prefs.showRibbonIcon": { zh: "显示左侧栏图标" },
	"settings.prefs.showRibbonIcon.desc": {
		zh: "关闭后隐藏侧栏的「插件搜索」图标，搜索、直链安装与设置仍可从命令面板进入。",
	},

	// 鸣谢清单（硬编码常量 src/shared/contributors.ts）
	"settings.thanks": { zh: "鸣谢" },
	"settings.thanks.desc": {
		zh: "向为本插件开发做出贡献的人致敬——提交代码、提出建议、参与测试的每一位，都是推动这件事向前的人。",
	},
	"settings.thanks.epilogue": {
		zh: "感谢以下贡献者为人类文明发展所作出的推动。",
	},
	"settings.profiles.applied": { zh: "已应用「{name}」：启用 {n} 个 / 停用 {m} 个" },
	"settings.profiles.layoutBind": { zh: "绑定布局" },
	"settings.profiles.layoutBind.desc": { zh: "把当前工作区布局（窗口/分屏/停靠）存为该组合的布局快照，应用组合时自动恢复。不绑定则只切插件不切布局。" },
	"settings.profiles.layoutBind.save": { zh: "保存当前布局" },
	"settings.profiles.layoutBind.clear": { zh: "清除布局" },
	"settings.profiles.layoutBound": { zh: "已绑定当前布局到「{name}」" },
	"settings.profiles.layoutCleared": { zh: "已清除「{name}」的布局绑定" },
	"settings.profiles.layoutFail": { zh: "无法读取当前工作区布局" },
	"settings.profiles.saved": { zh: "已保存预设「{name}」（{n} 个启用插件）" },
	"settings.profiles.deleted": { zh: "已删除预设「{name}」" },
	"settings.profiles.nameRequired": { zh: "请先输入预设名称" },
	"settings.profiles.exists": { zh: "已存在同名预设「{name}」，已覆盖" },
	"command.applyProfile.prefix": { zh: "应用组合" },
	"ribbon.applyProfile": { zh: "应用 {name}" },
	"ribbon.settings": { zh: "设置" },

	// 视图工具栏「启用组合」下拉增强
	"profiles.empty": { zh: "暂无组合预设，可在设置 → 插件启用组合中保存当前启用集" },
	"profiles.current": { zh: "当前生效" },
	"profiles.alreadyActive": { zh: "「{name}」已是当前启用组合" },
	"profiles.saveAs.title": { zh: "另存为启用组合" },
	"profiles.saveAs.desc": { zh: "把当前启用的插件集合存为命名预设，便于一键切换场景。" },
	"profiles.saveAs.menu": { zh: "另存为当前启用集…" },
	"profiles.sort.menu": { zh: "调整组合顺序…" },
	"profiles.sort.title": { zh: "调整组合顺序" },
	"profiles.sort.desc": { zh: "调整顺序后立即生效，工具栏、侧栏菜单与命令面板都会按新顺序显示。" },
	"profiles.sort.done": { zh: "完成" },
	"action.cancel": { zh: "取消" },

	// 直链安装（ribbon 菜单「从直链安装插件」）
	"directInstall.title": { zh: "从直链安装插件" },
	"directInstall.desc": {
		zh: "粘贴插件网址或桌面端本地插件目录，一键安装未上架或测试版。本地安装会复制文件并保留源目录；请确保来源可信，因为安装即运行代码。",
	},
	"directInstall.urlLabel": { zh: "插件地址" },
	"directInstall.urlDesc": {
		zh: "支持：① https 目录或 manifest.json 链接 ② GitHub 仓库 URL 或 owner/repo，可用 @分支 / @标签 / @commit 钉版本，@release 从 Release 安装 ③ 桌面端本地目录或 manifest.json 路径（含 file://），目录须包含 manifest.json 和 main.js；保留当前插件的 data.json",
	},
	"directInstall.placeholder": { zh: "owner/repo 或本地插件目录路径" },
	"directInstall.local.desktop": { zh: "本地目录安装仅支持桌面端的本地仓库" },
	"directInstall.local.path": { zh: "请填写本地插件目录的绝对路径" },
	"directInstall.local.overlap": { zh: "源目录与目标插件目录不能互相包含" },
	"directInstall.local.symlink": { zh: "插件目录包含符号链接，请使用普通文件目录安装" },
	"directInstall.local.self": { zh: "请通过社区插件更新功能更新当前运行的中文插件市场" },
	"directInstall.install": { zh: "安装" },
	"directInstall.installing": { zh: "安装中…" },
	"directInstall.badUrl": { zh: "地址格式不对，要填完整的网址" },
	"directInstall.needHttps": { zh: "插件代码必须走 https 下载" },
	"directInstall.fetchFail": { zh: "取不到：HTTP" },
	"directInstall.ghNotFound": { zh: "GitHub 上找不到 {repo}（仓库不存在、已改名或为私有，请检查用户名/仓库名拼写）" },
	"directInstall.ghSuggest": { zh: "GitHub 上找不到 {repo}；你是想安装 {sug} 吗？请检查拼写后重试" },
	"directInstall.ghNoManifest": { zh: "找到仓库 {repo}，但它根目录没有 manifest.json——它可能不是可安装的插件仓库" },
	"directInstall.ghNoMain": { zh: "仓库 {repo} 的源码树和 Release 里都没有 main.js（作者未发布构建产物，无法安装）" },
	"directInstall.badManifest": { zh: "manifest.json 不合法（id 只能含字母数字 _ . - 且不能以 . 开头）" },
	"directInstall.minApp": { zh: "它需要 Obsidian {v} 或更高版本" },
	"directInstall.emptyMain": { zh: "main.js 是空的" },
	"directInstall.noPluginsApi": { zh: "无法访问插件管理器（app.plugins 不可用）" },
	"directInstall.enableFailed": { zh: "已下载，但 Obsidian 没能启用它，请在第三方插件列表里查看" },
	"directInstall.done": { zh: "已安装 {name} v{version}" },
	"directInstall.failed": { zh: "安装失败：{msg}" },
	"directInstall.menu": { zh: "从直链安装插件" },

	// 直链 Beta 插件管理（P0：tracked 列表 + 更新闭环 + 启动更新）
	"beta.title": { zh: "直链安装的插件（Beta）" },
	"beta.desc": {
		zh: "直链安装的插件与主题在主视图顶部「直链」页签里管理（更新 / 冻结 / 取消跟踪 / 全部更新）；这里只保留「启动时自动检查更新」这一个开关。",
	},
	"beta.autoUpdate": { zh: "启动时自动检查更新" },
	"beta.autoUpdateDesc": { zh: "打开 Obsidian 时，自动更新直链安装且未冻结的插件与主题（仅桌面端，移动端禁止写入插件目录）。" },
	"beta.update": { zh: "更新" },
	"beta.updating": { zh: "更新中…" },
	"beta.updateAll": { zh: "全部更新" },
	"beta.updateAllDone": { zh: "已检查 {total} 个 Beta 插件，更新了 {updated} 个" },
	"beta.frozen": { zh: "已冻结（不自动更新）" },
	"beta.freeze": { zh: "冻结" },
	"beta.unfreeze": { zh: "取消冻结" },
	"beta.remove": { zh: "移除" },
	"beta.uptodate": { zh: "{name} 已是最新（v{version}）" },
	"beta.updated": { zh: "已更新 {name} → v{version}" },
	"beta.failed": { zh: "更新失败：{msg}" },
	"beta.idMismatch": {
		zh: "远程 manifest 的 id（{id}）与本机记录（{entry}）不一致，已跳过以防覆盖错插件",
	},
	"beta.mobileBlocked": { zh: "移动端无法更新直链插件（系统禁止写入插件目录）" },
	"beta.notTracked": { zh: "{name} 不是通过直链安装的，无法自动更新" },
	"beta.kind.theme": { zh: "主题" },
	"beta.kind.plugin": { zh: "插件" },
	"beta.title.theme": { zh: "从直链安装主题" },
	"beta.desc.theme": {
		zh: "填写主题仓库地址即可安装。也可用 owner/repo@分支、@标签、@commit 钉版本，或 @release 从 Release 安装。",
	},
	"beta.installed.theme": { zh: "已安装主题 {name}" },
	// 主视图「直链」页签列表（与设置页同一批数据，但入口在主视图）
	"betaList.hint": { zh: "只列出「从直链安装」的插件与主题：可更新到来源最新版、冻结（不参与自动更新）、或取消跟踪" },
	"betaList.install": { zh: "从直链安装" },
	"betaList.installPlugin": { zh: "安装插件" },
	"betaList.installTheme": { zh: "安装主题" },
	"betaList.count": { zh: "共 {n} 项" },
	"betaList.empty": { zh: "还没有直链安装的插件" },
	"betaList.empty.hint": { zh: "通过上方「从直链安装」添加后，这里会列出可更新到来源最新版本、可冻结或取消跟踪的插件" },
	"betaList.source": { zh: "来源" },
	"betaList.release": { zh: "Release" },
	"betaList.untracked": { zh: "已取消跟踪" },
	"betaList.open": { zh: "查看详情" },
	"badThemeName": { zh: "主题名不合法（不能含 / 或以 . 开头）" },
	"directInstall.ghNoTheme": {
		zh: "仓库 {repo} 里找不到 theme.css（这可能不是主题仓库）",
	},

	// 个人 AI 固化资产
	"settings.aidict": { zh: "个人 AI 固化资产" },
	"settings.aidict.desc": { zh: "已固化的 AI 译文（共 " },
	"settings.aidict.clear": { zh: "清除 AI 资产" },

	// 插值测试样本（pickLang 多变量替换单测使用，保留）
	"settings.dashboard.coverage.trend": {
		zh: " 较 {prev} {arrow}{delta}pp",

	},

	// 翻译记忆库（TM）
	"settings.tm": { zh: "翻译记忆库 (TM)" },
	"settings.tm.desc": { zh: "AI 与在线（腾讯/MyMemory）译文直接沉淀为 vault 笔记（单条 O(1) 写入、可随 Sync 同步、可手编），无需审核。" },
	"settings.tm.clearApproved": { zh: "清除已采纳" },
	"settings.tm.clearDesc": { zh: "删除「翻译记忆库」文件夹下全部已采纳笔记及其索引" },
	"settings.tm.folder": { zh: "记忆库存放路径" },
	"settings.tm.folder.desc": { zh: "翻译记忆默认藏在 Obsidian 私有配置目录（不污染 vault、不被其他插件检索）。留空即用默认；也可填 vault 相对路径（如 01-附件/TM）把记忆归整到指定位置。" },
	"settings.tm.apply": { zh: "应用并迁移记忆库" },
	"settings.tm.apply.tip": { zh: "把旧位置的已采纳笔记迁移到新路径" },
	"settings.tm.openFolder": { zh: "打开记忆库文件夹" },
	"settings.tm.openFolder.tip": { zh: "用系统文件管理器打开当前记忆库所在位置（桌面端）" },
	"settings.tm.openFolder.failed": { zh: "无法打开文件夹：{path}（移动端可能不支持）" },
	"tm.clear.command": { zh: "清除翻译记忆库已采纳" },
	"notice.tmNoApproved": { zh: "暂无已采纳的 TM" },
	"notice.tmCleared": { zh: "已清除 {n} 条已采纳的 TM" },
	"notice.tmApproved": { zh: "已采纳并写入 vault 笔记" },
	"notice.tmRejected": { zh: "已忽略" },
	"notice.tmMigrated": { zh: "已将 {n} 条记忆从默认文件夹迁移到新路径，并重新扫描" },

	// 通知
	"notice.ai.fail": { zh: "AI 智能排序暂不可用，已保留常规搜索结果（原因：" },
	"notice.ai.fail.cn": {
		zh: "国内模型直连本应可用。若仍失败，请确认 Base URL 与 API Key 正确、且网络可达后重试。",
	},
	"notice.ai.fail.oversea": {
		zh: "国外模型调用失败，请确认 Base URL 与 API Key 正确、且网络可达后重试。",
	},
	"notice.ai.localFail": {
		zh: "本地语义搜索失败",
	},
	"notice.local.indexing": {
		zh: "正在下载本地模型（约 23MB）并构建向量索引，首次稍候…",
	},
	"notice.market.opened": { zh: "已跳转到社区市场" },
	"notice.install.noRepo": { zh: "该插件缺少仓库信息，无法一键安装" },
	"notice.install.noPluginManager": { zh: "无法访问 Obsidian 插件管理器" },
	"notice.install.downloading": { zh: "正在下载「{name}」…" },
	"notice.install.manifestFail": { zh: "获取插件信息失败" },
	"notice.install.noAdapter": { zh: "当前环境不支持写入插件目录" },
	"notice.install.mkdirFail": { zh: "创建插件目录失败" },
	"notice.install.writeManifestFail": { zh: "写入插件信息失败" },
	"notice.install.mainJsFail": { zh: "下载插件主程序失败" },
	"notice.install.writeMainJsFail": { zh: "写入插件主程序失败" },
	"notice.install.alreadyInstalled": { zh: "该插件已安装" },
	"notice.install.success": { zh: "「{name}」安装完成并已启用" },
	"notice.install.needReload": { zh: "「{name}」已下载，重启 Obsidian 后生效" },
	"notice.install.reloadHint": { zh: "（可重启 Obsidian 后使用）" },
	"notice.install.manualEnable": { zh: "「{name}」已安装，请手动到「设置 → 第三方插件」开启" },
	"notice.install.disabled": { zh: "「{name}」已禁用（插件文件已保留，重启后仍保持禁用）" },
	"notice.install.disableFail": { zh: "「{name}」禁用失败" },
	"notice.ai.loadFail": {
		zh: "插件列表加载失败，无法执行 AI 搜索。请检查网络后重试。",

	},
	"notice.ai.done": { zh: "AI 已按" },
	"notice.ai.analyzing": { zh: "AI 正在分析..." },
	"notice.ai.analyzing.hint": { zh: "正在根据您的描述进行语义匹配，请稍候" },
	"notice.local.analyzing": { zh: "本地语义检索中..." },
	"notice.local.analyzing.hint": {
		zh: "首次使用需下载模型并构建向量索引（约数分钟），实时进度见设置页「模型就绪」行与搜索框进度条",
	},
	"notice.translated": { zh: "个结果" },
	"notice.saved": { zh: "已保存自定义翻译：" },
	"notice.mirror.switched": {
		zh: "已切换数据源为",

	},
	"notice.mirror.retry": { zh: "，正在重试…" },
	"notice.mirror.auto": { zh: "已自动切换到镜像：" },
	"notice.cacheCleared": { zh: "翻译缓存已清除" },
	"notice.aiDictCleared": { zh: "个人 AI 资产已清除" },
	"time.justNow": { zh: "刚刚" },
	"time.hoursAgo": { zh: "{n} 小时前" },

	// 选品对比
	"close": { zh: "关闭" },
	"card.compare": { zh: "对比" },
	"compare.title": { zh: "对比 {n} 个插件" },
	"compare.func": { zh: "功能对比" },
	"compare.common": { zh: "共同功能" },
	"compare.complementary": { zh: "功能互补：没有共同标签" },
	"compare.metrics": { zh: "参考指标" },
	"compare.downloads": { zh: "下载量" },
	"compare.popular": { zh: "最受欢迎" },
	"compare.updated": { zh: "更新时间" },
	"compare.status": { zh: "安装状态" },
	"compare.installed.on": { zh: "已启用" },
	"compare.installed.off": { zh: "已安装" },
	"compare.installed.no": { zh: "未安装" },
	"compare.category": { zh: "分类" },
	"compare.unknown": { zh: "未知" },
	"compare.noTags": { zh: "暂无功能标签" },
	"compare.ai.title": { zh: "AI 深度对比" },
	"compare.ai.start": { zh: "AI 深度对比" },
	"compare.ai.noKey": { zh: "未配置 AI（不可用）" },
	"compare.ai.noKeyHint": {
		zh: "在设置中开启 AI 能力并填写 API Key 后，可让 AI 生成深度对比分析。",
	},
	"compare.ai.loading": { zh: "AI 分析中…" },
	"compare.ai.cancel": { zh: "取消" },
	"compare.ai.cancelled": { zh: "已取消分析" },
	"compare.ai.retry": { zh: "重新分析" },
	"compare.ai.fail": { zh: "AI 对比失败" },
	"compare.tray.title": { zh: "已选 {n} 个" },
	"compare.tray.open": { zh: "对比 {n} 个" },
	"compare.tray.clear": { zh: "清空" },
	"compare.tray.min": { zh: "至少选择 2 个插件" },
	"compare.discover": { zh: "提示：点击卡片上的对比图标，选择多个插件进行横向对比" },
	"facet.noData": { zh: "分类数据暂不可用" },
	"facet.category": { zh: "分类" },
	"facet.author": { zh: "作者" },
	"facet.filterable": { zh: "（可筛选）" },
	"compare.added": { zh: "已加入对比集" },
	"compare.removed": { zh: "已移出对比集" },
	// 对比导出（复制 / 截图）
	"compare.export.md": { zh: "复制 MD" },
	"compare.export.png": { zh: "截图" },
	"compare.export.md.done": { zh: "对比 Markdown 已复制到剪贴板" },
	"compare.export.png.done": { zh: "对比截图已下载" },
	"compare.export.png.fail": { zh: "截图生成失败，请重试" },
	"compare.export.md.done2": { zh: "已复制对比报告到剪贴板" },
	"compare.export.copyFail": { zh: "剪贴板写入失败" },
	"compare.nav.back": { zh: "← 返回列表" },
	"compare.nav.add": { zh: "+ 添加插件" },
	"compare.remove": { zh: "移出对比" },
	"compare.insight.title": { zh: "分析结论" },
	"compare.insight.suggest": { zh: "建议" },
	"compare.suggest.noOverlap": { zh: "两者功能无重叠，解决不同场景，推荐同时使用。" },
	"compare.suggest.totalOverlap": { zh: "两者功能高度重叠，选 {name}（下载量更高 + 维护更活跃）。" },
	"compare.suggest.multiNoOverlap": { zh: "这些插件功能无重叠，解决不同场景，可按需同时使用。" },
	"compare.suggest.multiTop": { zh: "综合推荐 {name}（下载量 + 维护活跃度最优）" },
	"compare.suggest.coexist": { zh: "它们可以共存，无冲突。" },
	"compare.suggest.coexistMulti": { zh: "不同侧重的插件可共存。" },
	"compare.ai.hint": { zh: "AI 将从功能差异、使用场景、维护活跃度等维度深度分析，给出个性化选型建议。" },
	"compare.ai.fetching": { zh: "正在拉取各插件仓库真实信号（manifest / 命令 / README）…" },
	"compare.warn.stale": { zh: "{names} 超过 2 年未更新，可能存在兼容性风险。" },
	"compare.fresh.gap": { zh: "{fresh} 近期活跃，而 {stale} 已超过 {days} 天未更新——维护风险需注意。" },
	"compare.fresh.active": { zh: "{fresh} 近期仍在活跃更新。" },
	"compare.fresh.stale": { zh: "{stale} 超过 2 年未更新，可能存在兼容性风险。" },
	"compare.overlap.none": { zh: "这些插件几乎没有功能重叠，解决的是不同的问题，可以共存。" },
	"compare.overlap.high": { zh: "功能重叠度较高（{pct}%），选其一即可。" },
	"compare.overlap.mid": { zh: "部分功能重叠（{pct}%），各有侧重。" },
	"compare.cmds.overlap": { zh: "实际命令高度重叠，本质是同类工具，建议只装一个。" },
	"compare.cmds.unique": { zh: "命令几乎不重叠，各自解决不同动作，可共存互补。" },
	"compare.commands.detail": { zh: "查看各插件实际命令" },
	"compare.commands.none": { zh: "（无提取到命令）" },
	"compare.installed.onDevice": { zh: "{names} 已安装启用在这台设备上。" },
	"compare.installed.notEnabled": { zh: "{names} 已安装但未启用。" },
	"compare.dl.gap2": { zh: "{top} 下载量是 {bottom} 的 {ratio} 倍，社区认可度差距明显。" },
	"compare.dl.lead2": { zh: "{top} 下载量领先（{topDl} vs {bottomDl}）。" },
	"compare.dl.gapMulti": { zh: "下载量差距明显：{ranking}。" },
	"compare.dl.rankingMulti": { zh: "下载量排名：{ranking}。" },
	"compare.dl.closeMulti": { zh: "下载量接近：{ranking}。" },
	"compare.daysAgo": { zh: "{n} 天前" },
	"compare.suggest.need": { zh: "如果你需要 {tags} → 选 {name}" },
	"filter.reset": { zh: "重置" },
	// 活跃筛选条件 chips（折叠面板收起时，在搜索行下方常驻显示已生效的筛选）
	"filter.active.label": { zh: "筛选中" },
	"filter.active.source": { zh: "翻译：{value}" },
	"filter.active.installed": { zh: "仅已安装" },
			"filter.active.favorites": { zh: "已收藏" },
	"filter.active.category": { zh: "分类：{value}" },
	"filter.active.eco": { zh: "中文生态" },
	"filter.active.series.bamboo": { zh: "竹林中国系列" },
	"filter.active.series.yulin": { zh: "羽鳞精选" },
	"filter.active.new": { zh: "新上线：{value}" },
	"filter.active.updated": { zh: "更新：{value}" },
	"filter.active.recommended": { zh: "官方推荐" },
	"filter.active.author": { zh: "作者：{value}" },
	"filter.active.tried": { zh: "装过的插件" },
	"filter.active.abandoned": { zh: "已弃用" },
	"filter.active.verdict": { zh: "踩坑原因：{value}" },
	"filter.active.clear": { zh: "清除该筛选" },

	// 已装插件管理（增强原生「设置 → 社区插件」页）
	"manage.filter.keyword.ph": { zh: "搜索名称或备注" },
	"manage.filter.manageGroups": { zh: "管理分组" },
	"manage.filter.status.all": { zh: "全部状态" },
	"manage.filter.status.enabled": { zh: "已启用" },
	"manage.filter.status.disabled": { zh: "未启用" },
	"manage.note.ph": { zh: "输入备注" },
	"manage.note.empty": { zh: "点击添加备注" },
	"manage.group.set": { zh: "分组" },
	"manage.openCmd": { zh: "打开插件管理（已安装）" },
	"manage.togglePlugin": { zh: "切换插件：{name}" },
	"manage.toggled.on": { zh: "已启用「{name}」" },
	"manage.toggled.off": { zh: "已禁用「{name}」" },
	"manage.toggle.fail": { zh: "切换插件失败：{name}" },

	// 设置面板：已装插件管理
	"settings.manage": { zh: "已装插件管理" },
	"settings.manage.desc": { zh: "在 Obsidian 原生「设置 → 社区插件」页为已安装插件加分组、备注与筛选。" },
	"settings.manage.enable": { zh: "启用设置页增强" },
	"settings.manage.enable.desc": { zh: "在原生「社区插件」页显示分组标签、备注与筛选栏。关闭后原生页面完全恢复原样。" },
	"settings.manage.groups": { zh: "插件分组" },
	"settings.manage.groups.desc": { zh: "分组用于在原生社区插件页对已安装插件分类，不影响插件的启用状态。" },
	"settings.manage.group.add": { zh: "添加分组" },
	"settings.manage.group.name.ph": { zh: "分组名称" },
	"settings.manage.group.delete": { zh: "删除" },
	"settings.manage.group.builtin": { zh: "内置分组" },
	"settings.manage.group.nameRequired": { zh: "请输入分组名称" },
	"settings.manage.group.exists": { zh: "分组「{name}」已存在" },
	"settings.manage.group.added": { zh: "已添加分组「{name}」" },
	"settings.manage.group.deleted": { zh: "已删除分组「{name}」，其中插件已移到「其他」" },
	"settings.manage.group.count": { zh: "{count} 个插件" },
	"settings.manage.group.resetColor": { zh: "重置颜色" },
	"settings.manage.group.rename": { zh: "重命名" },
	"manage.group.count.plugin": { zh: "{count} 个插件" },
	"manage.group.count.css": { zh: "{count} 个样式" },
	"settings.manage.group.empty": { zh: "还没有分组，添加你的第一个分组吧" },
	"settings.manage.css.groups": { zh: "CSS 片段分组" },
	"settings.manage.css.groups.desc": { zh: "为 CSS 代码片段分组，不影响其启用状态。" },
	"settings.manage.css.empty": { zh: "还没有分组，添加你的第一个分组吧" },
	"settings.manage.css.list": { zh: "CSS 片段管理" },
	"settings.manage.css.list.desc": { zh: "在本插件设置页直接管理 vault 的 CSS 片段（分组、备注、启用、重命名、打开文件）。" },
	"manage.toggleCss": { zh: "切换 CSS 片段：{name}" },
	"manage.file.open": { zh: "在文件管理器中打开" },
	"manage.file.rename": { zh: "重命名片段" },
	"manage.file.rename.fail": { zh: "重命名失败，详情见控制台日志" },
	"manage.file.rename.stateFail": {
		zh: "片段已重命名，但启用状态未能同步，请在原生列表中手动确认开关",
	},
	"manage.file.open.fail": { zh: "打开文件失败，详情见控制台日志" },
	"manage.css.empty.list": {
		zh: "暂无 CSS 片段，在 vault 的 CSS 片段目录（snippets/）新建 .css 文件后，即可在此分组、备注与筛选。",
	},
	"manage.groups.plugin.title": { zh: "管理插件分组" },
	"manage.groups.css.title": { zh: "管理 CSS 片段分组" },
	"manage.groups.open.fail": { zh: "打开分组管理弹窗失败，详情见控制台日志" },
	"manage.group.listEmpty": { zh: "请先添加分组后再进行管理" },
	"manage.group.total": { zh: "当前共有 {count} 个分组" },
	"manage.group.added": { zh: "已添加分组「{name}」" },
	"manage.group.renamed": { zh: "已重命名分组为「{name}」" },
	"action.moveUp": { zh: "上移" },
	"action.moveDown": { zh: "下移" },
	"manage.groups.open": { zh: "管理分组" },
	// CSS 片段管理页（主视图独立 Tab）
	"view.tab.css": { zh: "CSS 片段" },
	"css.tab.hint": { zh: "管理 vault 的 CSS 片段：启用、新建、删除、搜索与批量操作。" },
	"view.tab.favorites": { zh: "收藏" },
	"fav.tab.hint": { zh: "分组管理已收藏的插件：建组、换组、取消收藏、直达详情。" },
	"fav.filter.keyword.ph": { zh: "搜索已收藏插件…" },
	"fav.filter.group.all": { zh: "全部分组" },
	"fav.group.none": { zh: "未分组" },
	"fav.group.new": { zh: "新建分组" },
	"fav.group.new.ph": { zh: "输入分组名称" },
	"fav.group.rename": { zh: "重命名" },
	"fav.group.rename.ph": { zh: "输入新的分组名称" },
	"fav.group.delete": { zh: "删除分组" },
	"fav.group.delete.confirm": { zh: "删除分组「{name}」？组内插件将回到未分组（不会取消收藏）。" },
	"fav.move.ph": { zh: "移动到分组" },
	"fav.open.detail": { zh: "打开插件详情" },
	"fav.remove": { zh: "取消收藏" },
	"fav.count": { zh: "找到 {shown} / 共 {total}" },
	"fav.empty": { zh: "暂无收藏。在浏览页签点卡片上的星标即可收藏。" },
	"fav.empty.filtered": { zh: "当前筛选条件下没有收藏的插件。" },
	"css.new": { zh: "新建片段" },
	"css.new.name": { zh: "片段名称（不含 .css 后缀）" },
	"css.new.invalid": { zh: "名称无效：不能为空或含路径分隔符" },
	"css.rename.name": { zh: "新片段名称（不含 .css 后缀）" },
	"css.delete": { zh: "删除片段" },
	"css.delete.confirm": { zh: "确认删除片段「{name}」？此操作不可撤销，文件将从磁盘移除。" },
	"css.empty": { zh: "暂无 CSS 片段" },
	"css.empty.filtered": { zh: "当前搜索或筛选条件下没有匹配的 CSS 片段。" },
	"css.bulk.selected": { zh: "已选 {n} 项" },
	"css.bulk.enable": { zh: "批量启用" },
	"css.bulk.disable": { zh: "批量停用" },
	"css.bulk.delete": { zh: "批量删除" },
	"css.bulk.summary": { zh: "批量完成：成功 {ok} / 失败 {fail}" },
	"css.manage.groups": { zh: "管理分组" },
	"css.filter.keyword.ph": { zh: "搜索片段名或备注" },
	"css.count": { zh: "找到 {shown} / 共 {total}" },
	"action.ok": { zh: "确定" },
	"css.filter.status.all": { zh: "全部状态" },
	"css.filter.status.enabled": { zh: "已启用" },
	"css.filter.status.disabled": { zh: "已禁用" },
	"css.filter.group.all": { zh: "全部分组" },
} as const;

export type I18nKey = keyof typeof STRINGS;

/** 文案插值变量（替换 {key} 占位） */
export type I18nVars = Record<string, string>;

/**
 * 纯函数：取出中文文案。
 * 缺失的 key 回退到 key 本身，保证不出现空白。
 */
export function pickLang(
	key: I18nKey,
	vars?: I18nVars
): string {
	const entry = STRINGS[key];
	let text: string = entry ? entry.zh : key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) {
			const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			text = text.replace(new RegExp(`\\{${escaped}\\}`, "g"), v);
		}
	}
	return text;
}

/**
 * 取界面文案的便捷函数。
 * 复用于设置面板、视图、详情弹窗等各处。
 * 第二个可选参数 vars 用于 {placeholder} 插值（如相对时间 {n}）。
 */
export function makeT(): (key: I18nKey, vars?: I18nVars) => string {
	return (key: I18nKey, vars?: I18nVars) => pickLang(key, vars);
}

/** 相对时间文案取用函数类型（与 makeT 返回一致） */
export type TFunc = (key: I18nKey, vars?: I18nVars) => string;

/**
 * 把时间戳格式化为「刚刚 / N 分钟前 / N 小时前 / N 天前」相对描述（产品改进 #15）。
 * 纯函数，注入 now 与 t（i18n 取词），便于单元测试，视图与 tooltip 共用。
 */
export function formatRelativeTime(ts: number, now: number, t: TFunc): string {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const diff = now - ts;
	if (diff < 0) return t("time.justNow");
	const min = Math.floor(diff / 60000);
	if (min < 1) return t("time.justNow");
	if (min < 60) return t("time.minutesAgo", { n: String(min) });
	const hr = Math.floor(min / 60);
	if (hr < 24) return t("time.hoursAgo", { n: String(hr) });
	const day = Math.floor(hr / 24);
	return t("time.daysAgo", { n: String(day) });
}
