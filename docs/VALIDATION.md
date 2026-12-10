# 验证记录

## 1.3.4（2026-12-10）

- 图标：`python branding/Trace-WhaleDots.py` 从 `branding/hm/whale-launcher.png`（与 `DSH-Connect-HM/phone/AppScope/resources/base/media/whale_launcher.png` 逐字节相同）描出 992 个点阵圆点与灰阶，写入 `branding/whale-dots.json`；`branding/Build-Brand.ps1` 由此生成 `branding/whale-icon.svg`、圆角展示版、`desktop-plugin/icon.svg`、`desktop-plugin/brand.svg`、四个 PNG、仓库根 `icon.png`（与 512px 瓦片同一份字节）与 `lib/icons.mjs`、`lib/brand.mjs`，`-Check` 复验一致（11 项）。
- 描图复验：按同一 1024 网格重绘后与原图并排比较（`_wip/render/traced-compare.png`），轮廓、尾叶、胸鳍、腹部浅带与头顶水柱位置一致；不透明像素 104848 对原图 107406（半径取 0.49 倍点距所致）。
- 渲染检查：128/64/32/24px 的 `icon.svg`（矢量点阵）、180/192/512px PNG、16/20/24/32/64px 的单色字形，在浅色与深色背景各出一张对照图（`_wip/render/icons.png`）；旧 R1C 图标与鸿蒙启动器原图同图对照。180/192 走粗点阵重采样，512 走完整点阵。
- 新增 5 项图标用例：清单图标是鸿蒙点阵而非旧圆环、字形为单色 currentColor、四个 PNG 解码后尺寸与 maskable 安全区留白、描图数据仍记录来源、仓库内不再有 R1C 资源与引用；其中 PNG 断言由测试内的最小 PNG 解码器逐像素完成。2026-12-10 的整理再补 2 项（设置页兜底字形与 `brand.svg` 逐字节一致、仓库根 `icon.png` 与 `branding/dsh-icon-512.png` 逐字节一致且 ≤256 KB），并把「无 R1C 残留」用例扩到 `branding/` 与 `desktop-plugin/` 的全部文本资产。
- 同网发现：多网卡时按「无线优先、子网更窄、家用网段优先」排序取一个地址；之前有线+无线同时在线时 `localNetworkAddress()` 返回空，`refreshNetwork` 会把正在服务的同网监听拆掉。新增 1 项用例覆盖三种多网卡组合，原用例按新行为更新。
- 右栏底条：`mobile-client.js` 在鸿蒙原生外壳里不再写入 `--dsc-inset-bottom`（该值此前内联盖掉了 `DSH-Connect-HM` 的 `handset-layout.js` 里 `--dsc-inset-bottom: 0px`，使网页在原生已避让手势区的容器里再留一条空白），`mobile.css` 在 `data-dsh-connect-surface=harmony` 下把该值归零、给右栏加 `overflow:hidden` 并隐藏停靠面板的覆盖式滚动条。新增 3 项用例：原生外壳不写该变量、浏览器键盘打开时写 0、右栏规则不含底部边框/滚动条槽。
- 设置页在链接框下新增线路说明行（「手机连接同一个 Wi-Fi，打开 <地址>」/「跨网络可用，经由中继 <地址>」/「经由固定 HTTPS 地址 <地址>」），切换连接方式同步更新；新增 1 项用例断言文案与地址。
- 完整回归 **147 项通过、0 失败、0 跳过**（1.3.4 发布时为 145 项；2026-12-10 的整理新增 2 项：设置页兜底字形与 `brand.svg` 一致、Orca 项目图标与品牌瓦片一致）；`npm run check` 通过。
- 测试脚本清掉外部 `HTTP(S)_PROXY`、`NODE_USE_ENV_PROXY`：本机回环夹具（`*.fixture.test`）不该由开发机代理接管，本机代理开启时中继 TLS 三项用例必挂，清掉后 147 项全绿。

### 仓库整理（2026-12-10）

- 图标残留清零：`desktop-plugin/client.js` 里旧圆环兜底的 `BRAND_SVG`（`<circle r=12.8 stroke-dasharray="70.595 9.830">` 加 `scale(0.92)` 的老鲸鱼摆位）换成与 `desktop-plugin/brand.svg` 逐字节相同的单色剪影字形；新增用例断言两者相等，「无 R1C 残留」用例改为扫描 `branding/` 与 `desktop-plugin/` 下除 `tests/`、`tools/` 外的全部 `.svg/.js/.mjs/.css/.json`，`stroke-dasharray`、`<circle`、`<ellipse>` 零命中。
- 删除 `branding/dsh-whale-256.png`：1.0.x 时代的深色圆角鲸鱼 App 图标（256×256），全仓代码、构建脚本、打包清单、测试与文档均无引用；1.3.4 起图标体系只保留鸿蒙点阵那一套。
- 保留并说明：`desktop-plugin/package-lock.json` 与根 `package-lock.json` 目前逐字节相同，但它是 `desktop-plugin/` 目录自带的锁文件（`repository.directory` 指向该目录，单独 `npm ci` 需要它），不属于废弃文件；`.gitignore` 与 `tools/package_release.py` 里针对已退役鸿蒙工程的排除项（`*.hap`、`.hvigor`、`oh-package-lock.json5` 等）是防御性规则，保留。
- 依赖核对：`package.json` 与 `desktop-plugin/package.json` 的 5 个运行期依赖都有真实引用（`@deepseek-ai/schemastery`、`qrcode`、`ws`、`yaml` 为静态导入，`node-forge` 由 `lan.mjs` 动态 `import()` 签发局域网证书），无冗余依赖；两份 `files` 白名单经 `tools/sync-package.mjs --check` 与 TGZ 回读确认为同一份。
- 文档对齐：README 版本徽标改 1.3.4、主屏幕图标改称点阵鲸鱼、补多网卡同网发现与配对卡片线路+地址、补鸿蒙原生壳安全区协作；`desktop-plugin/README.md` 补同网选路与线路说明行；本记录修正 `136` 与 `145` 的计数矛盾；`CHANGELOG.md` 与 `HANDOFF-phone-ui.md` 按当前实现更新。
- CI 只在 `.github/workflows/ci.yml` 加说明注释（图标校验为何只在 Windows 上跑 `Build-Brand.ps1`，便携部分由 `npm test` 覆盖），工作流步骤与行为不变。
- Orca 项目图标：读 Orca 1.4.301 的 `resources/app.asar`（`out/main`）确认取图顺序 —— 先按 `favicon`、`public/favicon`、`app/favicon`、`app/icon`、`src/favicon`、`src/app/icon`、`assets/favicon`、`assets/icon`、`static/favicon`、`logo`、`public/logo`、`public/icon`、`src-tauri/icons/icon`、`app-icon`、`icon` 乘 `.png`/`.webp` 得到 30 个候选，逐个要求「是文件、≤262144 B、内容嗅探为 PNG 或 WebP」（`262144`、`[".png",".webp"]`、`image/png`/`image/webp` 三处常量）；30 个都不中才去读 `index.html` 等入口文件的 `<link rel=icon>`，再退到 `package.json` homepage favicon，最后回退到 GitHub 头像。据此在仓库根新增 `icon.png`（512px 点阵瓦片，69444 B < 256 KB），由 `branding/Build-Brand.ps1` 与 `branding/dsh-icon-512.png` 同一趟生成（`-Check` 计数 10 → 11，重跑后 `git status` 不变，说明是确定性产物而非手工拷贝），新增用例校验同源与体积，源码 ZIP 收录该文件（条目 86 → 87）。按同一取图算法在本工作树实跑，命中「第 29 个候选 `icon.png`，69444 B，image/png」；在尚未加入该文件的主检出 `D:/Programs/AppLab/DSH-Connect` 上实跑则为「30 个候选全不中」，与 `profile-state.db` 里该项目现存 `repoIcon.source = "github"`（`https://github.com/LUMIAO9527.png?size=64`）一致 —— 已注册项目的图标在注册时探测一次并连 data URL 一起存库，所以本机项目栏仍显示旧头像，需要用户在项目图标菜单里选一次这张 PNG（或重新导入项目）才会刷新；本机 `orca computer` 的 Windows provider 被 PowerShell 以 `ScriptContainedMaliciousContent` 拦下，无法代用户点击。
- 打包复验：`Build-Release.ps1` 通过，TGZ 40 个文件、源码 ZIP 87 个条目回读一致，`SHA256SUMS.txt` 三件套齐全，收尾 `branding/Build-Brand.ps1 -Check` 输出 `Brand assets verified: 11`。明细见 `_wip/repo-cleanup/SUMMARY.md`。
- 未验：真机/模拟器上的右栏视觉（需装 1.3.4 并重启 DSH），手机端在同网与中继之间的实际切换，以及 Orca 项目栏换成新图标后的实际观感（需用户点一次）。

## 1.3.1（2026-11-10）

- 新增 3 项直接执行实际 Service Worker 脚本的行为检查，覆盖保留其他插件缓存、拒绝不同 bundle/rev 的离线替代、精确版本缓存命中和 API/跨站请求不受干预。
- 原代码下，2 项缺陷检查失败、1 项精确命中检查通过；修复后新增 3 项全部通过。
- 完整回归 123 项通过，0 失败、0 跳过；`npm run check` 与修改模块的语法检查通过。
- 通过本机 DSH 自带 CLI 安装 1.3.1，包管理器依赖树与安装副本已统一为 1.3.1；配对设备及主机身份文件哈希保持一致。尚未重启 DSH，运行中的旧进程与手机真机未复验。
- `Build-Release.ps1` 通过：123 项测试通过、0 失败、0 跳过；TGZ 的 39 个文件、源码 ZIP 的 82 个条目回读一致，品牌资源检查通过。
- 检查摘要：`_wip/AUTO_20261110CacheFix/test-results.json`。

## 1.3.0（2026-11-10）

- 120 项测试通过；新增插件区用例覆盖真实包名、`dfw-plugin-grid`、无上下说明段，替换中的开关用例断言整块 `role=switch` 与 `is-off`。
- 设置页按 564px 内容宽用真实组件渲染，核对三列网格、真实 ID、白钮开关、页头版本号与精简页脚（`_wip/AUTO_20261110UI13/settings-1.3.0-final.png`）。
- 发布包回读：tgz 39 个文件与源码逐字节一致，源码 ZIP 82 个条目一致；四个附件下载后 SHA-256 与 `SHA256SUMS.txt` 一致；CI success。
- 未验：重启 DSH 后的真实设置页外观与开关点击；手机端复验。

## 1.2.19（2026-11-10）

- 119 项测试通过；探针页面断言 `POST /api/session/list`、CSRF 头、Remote mux。
- 真机未复验：手机打开 `/mobile-access/lite`，确认列表 JSON、历史记录、follow 帧三项。

## 1.2.18（2026-11-10）

- 119 项测试通过；`/mobile-access/lite` 未配对 401、已配对 200，页面含 `/api/remote.mux` 与 `session/list`。
- 真机未复验：手机打开探针，确认能返回 session 列表 JSON；若 gateway/WS 认证不通过，页面会显示 socket error。

## 1.2.17（2026-11-10）

- 118 项测试通过；SW 路由、scope 头、缓存范围、页面注册断言。
- 未真机复验：需重启 DSH、手机打开一次后强刷，确认第二次打开请求数/耗时下降，且 API/HTML 不被缓存。

## 1.2.16（2026-11-10）

- 117 项测试通过；插件名改为原始 ID，单列列表。
- 真机未复验：重启后确认列表显示原名、布局与设备区一致。

## 1.2.15（2026-11-10）

- 117 项测试通过；动态 roster 用例覆盖新插件发现、官方包排除、宠宠别名、无图回退。
- 真机未复验：重启后确认列表出现所有第三方插件、新增插件自动出现、两列卡片视觉。

## 1.2.14（2026-11-10）

- 114 项测试通过；新增：配对链接只预填不自动提交、手机端插件别名匹配、启动 Splash 注入断言。
- 真机未复验：需重启 DSH 后确认手机设置页可操作、宠宠关闭后手机刷新消失、扫码后停在配对页可改设备名、重连提示与启动 Splash 的视觉。

## 1.2.13（2026-11-10）

- 修复 1.2.12 漏打包 `lib/mobile-plugins.mjs` 导致插件加载失败；TGZ 文件清单包含该文件。
- 补齐 `mobileDisabledPlugins` 配置字段与网关入参；114 项测试通过。
- 重启后设置面板应恢复 DSH Connect，并显示「手机端插件」区块。

## 1.2.12（2026-11-10）

- 114 项测试通过；新增网关闭环测试（禁用 dsh-pet 后 boot 清单、合并 preload 均消失，ds-bot 保留）与面板开关 POST 用例。
- 真实手机未复验：需重启 DSH、在 DSH Connect 面板关闭若干插件、手机刷新后确认插件不出现且首屏变快。

## 1.2.11（2026-11-10）

- 112 项测试通过（新增 HTML/GET JSON 压缩、hashed asset 缓存、连接状态“重新加载”用例）。
- 压缩：HTML 文档与带 Content-Length 的 /api/ JSON GET 支持 br/gzip，Vary 正确；流式响应不压缩。
- 缓存：/assets/ 下带内容哈希的 js/css 若 Host 未给 Cache-Control，则补 public, max-age=31536000, immutable。
- 连接：keep-alive 15s；connecting 状态提示条提供“重新加载”。

## 1.2.10（2026-11-09）

- 108 项测试通过；Brand 6 项生成/校验通过。
- 图标源改为满幅方形（无内置圆角）；圆角展示版单独提供；PWA 180/192/512 满幅、maskable 512 保留安全区。渲染检查通过。

## 1.2.9（2026-11-09）

- 108 项测试通过；Brand 6 项生成/校验通过。
- 尾尖角度 -25.6°，缺口中心 -26°（偏差 0.4°），缺口两侧各 22°；环与鲸鱼零像素重叠。1024/512/192/180/64/32/20/16px 渲染检查。

## 1.2.8（2026-11-09）

- 108 项测试通过；Brand 6 项生成/校验通过。
- 间距复验（32 网格）：左侧 2.06、上侧 2.32、下侧 2.24；鲸鱼仍为 scale 0.92，与环无可见重叠；1024/512/192/180/64/32/20/16px 渲染检查。

## 1.2.7（2026-11-09）

- 108 项测试通过；Brand 6 项生成/校验通过。
- 放大后几何复验：环与鲸鱼零像素重叠；标记外径约 26.3/32，占方块约 82%；1024/512/192/180/64/32/20/16px 渲染检查。

## 1.2.6（2026-11-09）

- 108 项测试通过；Brand 6 项生成/校验通过。
- R1C 几何复验：环与鲸鱼像素交集 8px（仅边缘抗锯齿），无可见重叠；尾尖位于缺口外缘，鲸鱼中心约 (20.2, 16.9)，不再偏上。

## 1.2.5（2026-11-09）

- 108 项测试通过；Brand 资源 6 项生成/校验通过。
- R1C 在 1024/512/192/180/64/32/20/16px、浅色与深色背景下渲染检查：尾尖与缺口外缘相切；设置侧栏 16px 字形可辨识但偏细节，真机待复验。

## 1.2.4（2026-11-09）

- 108 项测试通过，新增“代理相对重定向保留请求路径”回归用例。
- 真机未复验：需重启 DSH 后在手机上看聊天内图片、右滑关闭右侧栏确认无闪烁和二次收起动画。

## 1.2.3（2026-11-09）

- 107 项测试通过（新增浏览器返回守卫：关闭抽屉、关闭顶层对话框并重新守卫、页面自行关闭时释放守卫）。
- 未在真机真实侧栏上复验：需要在 1.2.3 服务端重启后，手机打开侧栏按返回确认停留在对话页。

## 1.2.2（2026-11-09）

- 104 项测试通过；`Build-Release.ps1` 通过（38 个 tgz 文件、79 个源码条目、图标校验）。
- 新图标在 16/24/64px、浅色与深色背景下渲染检查：侧栏单色 Cn 与 DSH 原生图标同色；黑底应用图标在小尺寸仍可辨认。
- 未在真实设置页/真机复验（客户端热载或重启后确认）。

## 1.2.1（2026-11-09）

- 104 项测试通过（0 失败、0 跳过）；新增启动页纵向排列与重命名占位用例。
- 启动页真渲染（390×844）：鲸鱼在上、deepseek+HARNESS 在下、三点加载；README 启动图已重出。
- 重命名布局用真实 CSS 测量：普通行与编辑行高度同为 76.19px，撤销授权按钮横向位置一致（459px），行高/位置不跳变。
- 未在真机上复验启动页动画与重命名交互。

## 1.2.0（2026-11-09）

- 102 项测试通过（0 失败、0 跳过）；新增配对链接识别、官方标识、设备列表自动同步、公开图标路由与页面图标声明用例。
- Chrome 真实渲染（390×844 移动视口）：粘贴完整配对链接后自动提交 43 位配对码并进入工作区；没有配对码的普通链接停留在配对页并提示；43 位配对码仍可正常配对。
- 启动页与配对页在浅色、深色下实图检查；README 两张界面图按新界面重出。
- 网关用例验证：未登录也能取得 manifest 与 192/512/maskable/apple-touch 图标；已授权 HTML 中只保留一组指向网关的图标声明。
- 发布构建通过：源码检查、测试、打包回读（37 个 tgz 文件、72 个源码条目）与图标校验一致。

## 1.1.0（2026-11-07）

- 配对页提交进度显示在按钮内，失败信息在按钮下方；96 项测试通过。
- 发布构建通过：源码检查、测试、打包回读（37 个 tgz 文件、70 个源码条目）与图标校验一致。

## 1.0.18（2026-11-07）

- 启动页与配对页改为白底 DeepSeekHarness 标识；设置页改为「永久链接 / 临时链接」两态。
- 浏览器入口 96 项测试通过；配对链接、二维码、倒计时和复制按钮本机点验。

## 未验

真机 HTTPS 入口、局域网扫码新配对、附件上传与下载、长期锁屏、切网与弱网恢复。1.2.0 的手机真机重新配对、设备列表自动出现、添加到主屏幕图标、官方标识观感，以及去掉输入框双边框后的实际效果尚未实测。
