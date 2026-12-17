# 从克隆到第一条消息

[English](INSTALL.md) · [返回首页](../README.md)

选一种入口即可。Docker 最适合先体验浏览器版。需要操作 Mac 或手机扫码，选 Mac 版。已有代码目录可以跳过克隆。命令在 macOS 或 Linux 的终端执行。

## 取得代码

```sh
git clone https://github.com/scorpio13love/YukiiBuddy.git
cd YukiiBuddy
test -f .env || (umask 077 && cp .env.example .env)
nano .env
```

在 .env 的 DEEPSEEK_API_KEY 等号后填入自己的密钥，保存退出。DEEPSEEK_MODEL 默认 deepseek-flash。仅查看界面可留空。密钥属于模型服务，与设备登录的 Gateway Token 分开管理。模型服务可能按用量收费。

## Docker

启动 Docker，安装 Compose v2.20.2 或更高版本，确保可以拉取基础镜像和下载依赖。

```sh
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:4341/api/sessions
```

浏览器打开 [工作台](http://127.0.0.1:4341/)。点「新对话」，发送「只回复连接成功」。再试「创建一个两行数据的 Excel 样表并给我文件」并打开文件卡片。模型可用性取决于密钥、额度和网络。另开标签页选择同一对话，检查流式输出。首次构建需要联网，数据库随服务初始化，不用安装独立数据库。容器里的文件与命令在容器中处理。

停止用 `docker compose down`，保留 workspace 卷。修改 .env 后重新运行启动命令。端口冲突时在 .env 设置 WEB_PORT=4346，再访问对应端口。服务未就绪可查 `docker compose logs --tail 60 gateway`，分享前清除敏感信息。

## 源码运行

安装 Node.js 24、pnpm 11.23.0 和 uv。使用 `npm install -g pnpm@11.23.0` 安装匹配的 pnpm。文档工具依赖 Python，以下命令用 uv 建立独立环境。

```sh
pnpm install --frozen-lockfile
uv venv --python 3.12 .venv
uv pip install -r requirements-documents.txt
source .venv/bin/activate
pnpm gateway
```

打开相同的工作台地址。每次换终端都要重新激活环境，按 Ctrl+C 停止。Web、Host 和目录服务默认使用 4341、4330、4332。历史保存在项目的 .local/host.sqlite，目录库为 .local/catalog.sqlite。不要让多个进程写同一套数据库。只运行一个入口，避免占用相同端口。

## Mac

源码安装后，准备 Xcode、命令行工具、Rust 与 Cargo。先完成 Xcode 首次启动。开发调试可运行 `pnpm desktop`。本地打包执行以下命令。

```sh
pnpm desktop:build
open "dist/mac-$(uname -m)/YukiiBuddy.app"
```

以上路径适用于 Apple Silicon 原生终端。Intel 对应 dist/mac-x64。macOS 首次构建会下载 Electron、独立 Python 运行时和 Office 依赖。打包版在「设置 → 模型」输入密钥，仓库 .env 不会打入应用。应用数据位于 ~/Library/Application Support/Yukiibuddy/。本机构建默认临时签名，未公证。电脑控制只在需要时授权辅助功能和屏幕录制，按 ⌃⌥X 紧急停止。

## iOS

用 Xcode 安装 iOS 平台组件，运行 `open apps/ios/Yukiibuddy.xcodeproj`，选择 Yukiibuddy 和模拟器。真机需要在 Signing & Capabilities 中选自己的 Team 和唯一 Bundle Identifier，再连接 iOS 17+ 设备运行。

让 Mac 和手机连接同一可信 Wi-Fi。Mac 的「设置 → 执行电脑」生成局域网二维码，手机允许相机与本地网络访问后扫码。配对即信任，只给自己的设备使用。Mac 需在线，默认局域网接口为 en0，端口 4345。地址变更、配对过期或旧版本接口不一致时，两端更新到同一版再扫码。此模式无需云服务器。

## HTTPS

远程浏览器可以先通过 SSH 转发访问服务器的本机工作台。例子使用本机 14341 端口，替换 user 和 host。

```sh
ssh -N -L 127.0.0.1:14341:127.0.0.1:4341 user@host
```

打开 http://127.0.0.1:14341/ 。不要把 4341、4330、4332 暴露到公网。手机或 Mac 远程轻量工作区使用独立 HTTPS 入口。以下示例在服务器的 .env 追加配置，替换为真实地址。证书须受客户端信任且域名匹配，私钥保存在仓库外，仅授予容器用户 UID 1000 必要读取权限。

```dotenv
MOBILE_HOST=buddy.example.com
MOBILE_BIND=192.168.1.20
MOBILE_PORT=4342
MOBILE_CERT=/private/path/fullchain.pem
MOBILE_KEY=/private/path/privkey.pem
```

用密码管理器生成 32 字节随机值并保存为 64 位小写十六进制 Token。在 Bash 中运行以下命令，输入原始 Token，把输出末尾的 64 位摘要填入 .env 的 YUKII_GATEWAY_TOKEN_SHA256。

```bash
read -rs -p 'Gateway Token > ' secret
printf '%s' "$secret" | openssl dgst -sha256
unset secret
export COMPOSE_FILE=compose.yaml:compose.mobile.yaml
docker compose up -d --build --wait
curl -fsS https://buddy.example.com:4342/api/.well-known/yukiibuddy
```

返回 YukiiBuddy Device Gateway v1 表示入口可达。Mac「设置 → Gateway」或 iOS 连接页填 https://buddy.example.com:4342 和原始 Token。仅向可信主机提交。若用反向代理，设置 MOBILE_BIND=127.0.0.1、MOBILE_PUBLIC_ORIGIN=https://buddy.example.com，保留 /api/ 路径与外部 Host、Origin，校验上游 TLS，关闭 SSE 缓冲。执行节点还需代理 /node/ WebSocket。客户端使用外部地址。无须部署官网。

每次开新终端都要重新导出 COMPOSE_FILE。用 `docker compose exec gateway node apps/gateway/devices.ts list` 查看设备，用 `docker compose exec gateway node apps/gateway/devices.ts revoke DEVICE_ID` 撤销。凭据有效期最长 30 天。Token 泄露要轮换摘要、重建容器并撤销陌生设备。

## 备份和验证

升级前先停止服务，用私有目录保存卷备份并记录当前版本。以下示例使用默认 Compose 项目，手机部署需保持上述 COMPOSE_FILE。

```sh
umask 077
docker compose stop gateway
docker compose run --rm -T --no-deps gateway tar -C /app/.local -czf - . > "$HOME/buddy-$(date +%Y%m%d-%H%M%S).tgz"
docker compose up -d --wait
```

恢复时先用相同版本和全新的项目名，替换备份文件名并换用空闲端口。核对会话和文件后再决定是否切换。不要在唯一数据卷上试验降级。

```sh
unset COMPOSE_FILE
docker compose -p buddy-restore build
docker compose -p buddy-restore run --rm -T --no-deps gateway tar -C /app/.local -xzf - < "$HOME/buddy-backup.tgz"
WEB_PORT=14342 docker compose -p buddy-restore up -d --wait
```

默认使用基础 compose.yaml 做恢复演练，若启用手机端需避免 4342 冲突。执行 `pnpm check` 和 `YUKII_TEST_OFFICE=1 pnpm test` 前激活 Python 环境。另开终端运行 `node scripts/smoke-gateway.mjs` 验证运行中的工作台，会新增一条空对话，不调用模型。

## 可选工具

浏览器操作需安装 Chrome，并在激活的环境执行 `uv pip install playwright`。精确计数可执行 `uv pip install tokenizers==0.22.2` 和 `pnpm setup:tokenizer` 下载校验过的资源。两者均可跳过。自定义端口时，运行验证脚本前请在终端导出 WEB_PORT。

安装 Chrome 和上述可选工具后，完成一次 Mac 打包以准备隔离 Office 环境，再运行完整测试。

```sh
YUKII_TEST_CHROME=1 YUKII_TEST_TOKENIZER=1 YUKII_TEST_OFFICE=1 pnpm test
```
