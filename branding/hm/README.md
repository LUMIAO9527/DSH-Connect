# 鸿蒙应用图标（设计来源）

`whale-launcher.png` 与 `DSH-Connect-HM` 的
`phone/AppScope/resources/base/media/whale_launcher.png` 逐字节相同，是鸿蒙应用
`$media:app_icon` 的分层图标前景（`app_icon.json` 把点阵鲸鱼叠在
`app_icon_background.svg` 的灰阶渐变上）。它由该仓库的 `tools/render_whale.py`
用「A 定格」姿态生成，是这套设计里的正式图标。

桌面插件不直接引用这张位图，而是用 `branding/Trace-WhaleDots.py` 把点阵描成圆点数据
（`branding/whale-dots.json`），再由 `branding/Build-Brand.ps1` 重出矢量图标与各尺寸 PNG。
替换图标时先更新这张图，再重跑描图与构建脚本。