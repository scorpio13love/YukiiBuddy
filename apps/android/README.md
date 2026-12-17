# YukiiBuddy Android

Android 9 及以上，需更新 Android System WebView。首版复用手机工作台及其会话投影、草稿、离线取消和 SSE 游标。界面脚本、Markdown 和样式随 APK 分发。前台使用，进程退出后重新从电脑读取历史，未发送的草稿不会落盘。

## 连接

1. 电脑生成一次性配对二维码。用手机系统扫码工具复制完整 HTTPS 链接，不要转发或截屏。
2. 在 YukiiBuddy 内粘贴链接，确认来自自己的电脑后点「连接」。局域网链接包含临时证书指纹。只输入数字配对码无法确定电脑地址。
3. 在电脑端按会话开启工作台和目录预览，或撤销该设备。手机更换电脑可先撤销旧授权，也可清除应用数据。清除本机数据不会撤销电脑上的授权。

[本地 WebView 资源](https://developer.android.com/develop/ui/views/layout/webapps/load-local-content)仅允许固定的 APK 文件。原生网络层限制请求路径、禁用跳转，带指纹时检查证书有效期与 SHA-256，不带指纹时走系统信任链。两种连接均使用 HTTPS 主机名校验。设备凭据经 Android Keystore 密钥加密后存储，网页不接收 Cookie，配对码不写入偏好设置。

## 构建和验证

在仓库根目录安装 pnpm 依赖，配置 JDK 17 和 ANDROID_HOME，安装 Android SDK 35 与 build-tools 35.0.0。

- `sh apps/android/build.sh` 生成 `dist/android/YukiiBuddy-unsigned.apk`，安装前需要签名。发布密钥由发布环境管理。
- `sh apps/android/tests/check.sh` 用临时证书在 JVM 上验证 HTTPS、指纹、主机名、重定向和绑定请求。
- `YUKII_ANDROID_TRANSPORT=1 node --env-file=.env scripts/verify-pairing.ts` 在 macOS 上使用已打包的桌面端和 Chrome 测试 JavaScript 适配层。浏览器替代原生传输，测试使用临时配对和合成文件。

仍需 Android 设备验证系统 WebView 加载、输入法、Keystore 重启恢复、真实 TLS 和切网重连。应用内扫码与系统通知尚未接入。
