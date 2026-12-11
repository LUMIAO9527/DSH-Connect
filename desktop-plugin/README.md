# DSH Connect 电脑插件

为电脑上的 DeepSeek Harness 提供设备配对、浏览器入口和连接恢复。手机浏览器打开链接即可使用，会话、文件、工作区、模型和工具都由电脑上的 DSH 提供。

## 安装

从 [Releases](https://github.com/LUMIAO9527/DSH-Connect/releases/latest) 下载安装包，在 DSH「插件 → 添加插件」中安装并启用 **DSH Connect**。

DSH CLI 可用 `dsh plugin --profile web add <安装包绝对路径>`。仓库根目录也提供同一个插件的 npm 入口，固定版本更新推荐 Release TGZ。

## 连接配置

默认启用同网直连：插件选择可用的私有 IPv4 地址，在该子网提供 HTTPS 配对入口，扫码时校验电脑证书。多块网卡同时在线时按「无线优先、子网更窄、常见家用网段」排序取一个地址，不会因为插了网线就丢掉同网入口。电脑更换局域网地址后需要重新配对。

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `publicOrigin` | 留空 | 固定 HTTPS 源，如 `https://dsh.example.com`；只填源，不带路径、账号或查询参数。 |
| `localNetwork` | `true` | 在可用的私有局域网中提供手机浏览器直连。 |
| `relayConfigFile` | 留空 | 由中继服务运营方签发的电脑凭据文件绝对路径。 |
| `listenPort` | `3446` | 同网 HTTPS 与跨网回环网关使用的端口。 |
| `stateDirectory` | 自动选择 | 设备授权状态目录。新安装使用 `DSH_HOME/dsh-connect`；升级时原地复用已有目录，自定义路径优先。 |
| `deviceLifetimeDays` | `90` | 新设备授权的有效天数，范围 1–366。 |
| `sessionLifetimeHours` | `8` | 短会话小时数，范围 1–24；自动续期不超过设备授权期限。 |

已有 HTTPS 入口可直接使用：代理把根路径的 HTTP 和 WebSocket 请求转发到 `http://127.0.0.1:3446`，并保留公开 Host。

### 内置中继部署

电脑端随插件运行，手机扫描「公网中继」下生成的配对码即可跨网连接。运营方可以使用自己的 HTTPS 域名，也可以让提供 HTTPS 的隧道服务分配地址。

- 中继控制域名为 `relay.example.com`，每台电脑使用独立的 `<route>.example.com`；DNS 与证书覆盖 `*.example.com`。
- 运行 `node tools/serve-relay.mjs relay.json` 启动中继，配置包含 `origin`、`certFile`、`keyFile`、`seedFile` 与监听 `host`。
- 多台电脑可以共用一个固定 HTTPS 入口。边缘代理将控制连接和手机请求按路径转发到 `proxyListenPort`，分别设置控制与设备的 Host。桌面插件可在凭据文件同目录放置同名加 `.transport.json` 的配置，`origin` 为固定 HTTPS 入口，`ca` 为该入口的 PEM CA 公钥证书；`interfaceName` 可指定电脑上的出站网卡。鸿蒙端需信任对应入口的证书。
- 为每台新增电脑运行一次 `node tools/serve-relay.mjs relay.json --issue-computer computer.json`，将生成的独立凭据交给对应电脑，在插件中设置 `relayConfigFile`。在中继配置里填写 `transportOrigin` 和 `transportCaFile` 后，签发的凭据会包含公网入口和 CA 公钥证书。原有默认电脑继续使用已有凭据。每个手机或平板分别扫码配对，可在设备列表里切换电脑。

## 设置页

### 鸿蒙客户端连接

- 配对和续期响应的 `connection` 与已授权的 `/mobile-access/status` 返回同一电脑的 `hostId` 和线路列表。局域网临时链接携带公开证书及指纹，Tailscale 使用配置的 `.ts.net` HTTPS 地址，共享中继入口保留电脑专属的 `/r/<route>`。
- 鸿蒙客户端通过带设备会话和 CSRF 的 `POST /mobile-access/notices` 登记当前后台会话。桌面端订阅宿主事件并在投递成功后登记去重。配置 `DSH_PUSH_DIR` 或将凭据目录路径写入设备状态目录的 `push-directory.txt` 后启用 Push Kit。

- **永久**：首次连接时扫码或复制链接打开，确认配对后，同一浏览器可再次打开原链接或入口地址。
- **临时**：提供 10 分钟内可兑换一次的配对链接，设置页显示剩余时间。

两种链接共用一个链接框和二维码框。链接框下写明当前线路（同一个 Wi-Fi／经由中继／经由固定 HTTPS 地址）和手机要打开的确切地址，切换连接方式时同步更新。

## 配对

1. 打开「设置 → DSH Connect」，选择「永久」并等待链接和二维码生成。
2. 手机扫码，或在浏览器打开配对链接；也可把链接粘贴到配对页输入框，或手动输入 43 位配对码。
3. 每个新浏览器分别配对；链接十分钟内单次有效，重新生成会替换尚未使用的旧链接。
4. 配对后浏览器记住授权，之后用永久链接打开即可恢复。
5. 在同一设置页查看设备或撤销授权；新设备配对后约 5 秒会自动出现在列表里。

已配对设备可操作这台电脑的工作区和工具，配对链接只发给信任的人。

## 持续使用

浏览器前台按到期时间续期，返回前台或网络恢复时重新检查授权；网关重启后已有授权可换取新的短会话。消息、审批等写请求不会自动重放。电脑、DSH、HTTPS 通道和网络需要保持运行。

移动界面采用全宽会话、抽屉和设置二级页面；侧栏与主区按 DSH 的语义槽位定位。

## 排查

健康检查 `GET /mobile-access/health` 用于确认网关可达；管理和配对生成只接受已登录的本机请求。

遇到问题依次检查固定 HTTPS 入口、设备授权、电脑 DSH 状态和 WebSocket。诊断日志包含有限状态与分类，分享前移除配对链接、Cookie 和令牌。

## 开发与许可

在工程根运行 `npm ci --ignore-scripts`、`npm run check` 和 `npm test`；`branding/Build-Brand.ps1` 更新公共标识，`Build-Release.ps1` 构建并验证交付包。详见工程根 [README](../README.md)。

Apache-2.0；部分代码改编自 `dsh-mobile 0.6.18`，来源与许可证见 `lib/mobile-access/NOTICE`、`lib/mobile-access/LICENSE`。
