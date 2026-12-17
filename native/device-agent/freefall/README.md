# Freefall 原生输入组件

[上游版本 8921e06](https://github.com/walidboulanouar/freefall/tree/8921e06d6e568c18507f24c5beaf840bd7038c04/app) 的 Swift 源码位于 Sources/FreefallCore 和 Sources/FreefallClient。保留 MIT LICENSE、解析与事件规划测试及上游 scripts/test.sh。

YukiiInput 负责转换请求，检查应用身份、焦点及授权有效期。每次按键前检查，撤销后只释放已按下的键。多行插入沿用辅助功能接口。通过 `sh native/device-agent/freefall/scripts/test.sh` 运行录制器测试，不向桌面发键。

架构学习与原生实现说明见 docs/product/COMPUTER-USE-FREEFALL.md。
