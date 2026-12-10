# DSH Connect 手记 · 手机端待修改清单（2026-12-09）

交给接手的 AI。改动分两侧：电脑插件（`DSH-Connect/desktop-plugin/`，管配对、Web 端排版、启动页、品牌注入）和鸿蒙 App（`DSH-Connect-HM/phone/`，管原生界面）。

复核（2026-12-10，插件 1.3.4）：第 3 项已随 1.3.4 在 Web 侧修好；第 1、2 项仍未做，其余条目未在本次复核中重跑。

## 硬性约束

- 鸿蒙 App 当前版本 **0.1.0（10114）作正式主线，不升版本号**。改完只在自己的构建副本里出包，`phone/AppScope/app.json5` 保持 10114。
- 动手前先 `git status` 看清楚，别覆盖别人的进行中改动；`main` 上 1.3.4 的工作树是干净的，改完再归零。
- App 侧源码以 `DSH-Connect-HM/phone/` 为准，`_wip/AUTO_20261208PhoneUnifiedRoutes/src` 是历史副本，不要再改。
- 插件改完要重启 DSH 才生效；App 改完用 `_wip` 里的构建副本出 HAP，覆盖安装需保持同一签名。

## 一、电脑插件 / Web 侧

### 1. 右栏加载页改点阵鲸鱼

- 现象：右栏工作台加载时是“鲸鱼 + 三个点波浪闪烁”，且先后出现一大一小两个尺度。
- 位置：`desktop-plugin/lib/mobile-access/core/auth-pages.mjs` 的 `SPLASH_STYLE`（110-147 行）。`.whale` 是官方 SVG，`.dots` 三个 6px 圆点跑 `dot-wave`，`.wordmark` 是 236px 的字标。
- 改法：鲸鱼换成点阵（可复用 App 的 `whale_avatar_swim.png` 雪碧图，`steps(8)` 循环做游动）；删掉 `.dots`；只保留一个尺度，去掉第二个元素的延迟入场。
- 注意：`SPLASH_STYLE` 同时服务配对页，要区分就新开一份工作台专用样式。
- 验证：手机浏览器直接开工作台链接，看加载到首屏的整段过程。

### 2. 手机左栏顶部品牌换成「DSH Connect」

- 现象：手机端左栏顶部仍是宿主的「DeepSeek Harness」字标。
- 位置：宿主渲染，插件目前没有替换（`mobile-client.js` 里没有 brand 相关代码）；可用的注入钩子是 `[data-dsc-sidebar] [data-slot=sidebar]`。品牌源在 `lib/brand.mjs`（由 `branding/Build-Brand.ps1` 生成，别手改产物）。
- 改法：新增点阵鲸鱼 +「DSH Connect」字标的 lockup，在 `mobile-client.js` 里用 `MutationObserver` 等侧栏出现后替换头部 `innerHTML`，打标记防重复；字形风格对齐现有 HARNESS 徽章（DSH 粗、Connect 常规、字距略松）。
- 验证：手机浏览器开工作台，确认侧栏顶部是新的 lockup，深浅主题都正常。

### 3. 右栏 Web 输入框下空白过大 —— 1.3.4 已修

- 原因：`DSH-Connect-HM/phone/.../DesktopWeb.ets` 注入 `--dsh-bottom-inset = Layout.bottomInset()`，`handset-layout.js` 第 8 行 `padding-block` 直接消费它。
- 1.3.4 的做法（与下面原提案不同，不要再按原提案改）：`mobile-client.js` 在 `data-dsh-connect-surface=harmony` 的原生外壳里不再写 `--dsc-inset-bottom`，`mobile.css` 在该表面下把该值归零、给右栏加 `overflow:hidden` 并隐藏停靠面板的覆盖式滚动条，右栏不再产生横向溢出。已有 3 项用例守着这个行为。
- 剩余：真机/模拟器上的右栏视觉未复验，需要装 1.3.4 并重启 DSH 后看一眼。

## 二、鸿蒙 App 侧（`DSH-Connect-HM/phone/`）

以下按用户提出顺序，均已核实到具体代码位置。

### 4. 二级折叠（每个步骤展开区也要能收起）

- `ChatPage.ets` 的 `stepRow()` 展开区只有 `detailText`，没有竖线和收起按钮；一级的 `TranscriptDetails` 带 17px 外边距 + 1px 竖线 + 15px 内边距，直接嵌套会缩进叠加。
- 建议：给 `TranscriptDetails` 加 `inset` / `contentInset` 参数，在 `stepRow` 里传小值并开 `showCollapse`，`onCollapse` 绑 `toggleRow(owner, item)`。短内容（< 120 字）不出按钮。

### 5. 中栏圆角外与侧栏不同色

- 根窗口 `HomePage.ets:1501` 用 `bgMid`，中栏卡片 `1479` 用 `bg` 且叠了渐变和光晕，`1483` 还有 1.2px 描边，所以圆角边界有接缝。
- 建议：三选一 —— 中栏底色改 `bgMid`（最小改动）、全场统一到 `bg`、或改成“中栏全宽 + 抽屉覆盖式”（圆角只留抽屉右缘，结构上消除问题）。

### 6. 右栏打字时中栏被顶起

- `HomePage.ets:1434` 的 `keyboardUp` 和 `115` 的 `editorKeyboardInset()` 都只排除了底部弹层，没排除右栏。
- 改法：两处都加 `&& !this.rightOpen`。

### 7. 下拉加载像假加载

- `ChatPage.ets:3459` 用 `offset > 4` 控制转圈，`533` 的 `loadOlder()` 在 `!msgCount`、`olderPages < 0` 时直接 return，`refreshing` 复位在 `finally` 里走不到。
- 改法：提前返回前先复位 `refreshing` / `showPullIndicator`；`onRefreshing` 里 `mayPage` 为 false 直接结束；转圈条件改成真实加载状态；`maxMessages` 从 12 提到 30。

### 8. 横滑表格会误开侧栏

- 抽屉手势是 `HomePage.ets:1516` 的 `parallelGesture`，拦截条件 `1511` 只看 y 是否在输入栏内。
- 改法：`onGestureJudgeBegin` 里加边缘起手判定（距左右边缘超过 24–28 vp 就 `REJECT`），会话内容区生效，首页保持任意右滑。

### 9. 思考行不显示内容

- `ChatPage.ets:1599` 的 `processHeadline()` 里 `preview` 只对 tool 取值，reasoning 恒为空，所以只有「思考」两个字；`stepRow` 的 `1846` 展开时也把预览清空。
- 改法：reasoning 也走 `toolPreview`（放宽 `slice` 到 200）、交给 `maxLines(1)+Ellipsis` 出省略号；展开态保留摘要。

### 10. 侧栏会话已停止但动画还在转

- `ChatPage.ets:167` 的 `statusHandler` 只更新当前会话内部状态，不回写 `Store`；`row.running` 只在 `session/list` 整表刷新时更新（`Store.ets:273`）。
- 改法：`statusHandler` 里 `Store.setRunning(id, running) + Bus.emit(Topics.sessions)`；`Stream.onStatus` 改多监听让 Store 自己订阅；抽屉打开时低频轮询兜底。

### 11. 中栏输入框下空白偏大

- 底部留白 = `Composer` 内 3 + 提示语 18 + `Layout.dockBottom`（`Layout.ets:73`，通常 24–34 vp）。
- 改法：`dockBottom` 改 `Math.max(8, Math.round(safeBottom * 0.5))`，提示语 `margin` 收成 `{ top: 2, bottom: 0 }`。

### 12. 排队消息看不出是否发出

- 未排查。需要追：`send()` → `session/prompt` 回执 → 队列状态字段 → 手机端 UI 反馈链路；重点是“电脑已接受”和“已写入历史”两个节点的可见性。

### 13. 输入框字数限制

- 未定位。聊天输入框 `Composer.ets` 的 `TextArea` 没有 `maxLength`，只有 `maxLines(6)` 和 `maxHeight 132`；已确认的唯一硬上限是「电脑名称」输入框的 48 字。需要用户补充具体现象（哪个框、粘贴还是输入、截断在多少字）。

## 已改完、等真机确认（不要重复改）

滚动条全关、权限图标中性化 + 新对话预取默认权限、有草稿失焦不收、一级折叠按钮、深色鲸鱼模板着色 —— 这五项已在 `phone/` 的 10114 里。

## 验收顺序

1. 插件第 1、2 项改完，重启 DSH，手机浏览器过一遍加载页→侧栏→右栏输入；第 3 项只剩真机看一眼。
2. App 侧先做 6、9、11（三处小改动，风险低），再做 7、8、10，最后 4、5（涉及布局层级）。
3. 每轮改动后用 `_wip` 里的回归脚本跑一遍协议用例，再出 HAP 覆盖安装。