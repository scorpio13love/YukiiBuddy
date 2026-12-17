# 自部署手机中转

一台真实电脑对应一个中转实例。电脑主动发起 WSS 连接，手机浏览器用 HTTPS 发消息、用 SSE 收消息。电脑无需开放入站端口。模型密钥、Host 令牌、项目文件与数据库留在电脑上。中转可见消息、工具结果、资料名称及主动请求的文件预览内容，请仅使用可信中转。

**信任边界**　TLS 在自部署服务器终止。服务器能看到配对码、设备凭据、对话及工具结果。只部署在自己信任的服务器和独立域名上，关闭请求头、请求体和响应体日志。中转不落盘、没有离线队列。不要把项目的开发 .env 复制到服务器。

## 服务器

需要 Node.js 24、pnpm 11、一个指向服务器的域名及手机信任的证书。仅从 Git 已提交内容部署，保留仓库目录结构。运行 `pnpm install --prod --frozen-lockfile --ignore-scripts`。中转依赖 ws、markdown-it、apps/relay、apps/mobile、packages/host/src/private-logs.cjs 和 packages/client/src 下的 browser.mjs 和 session-stream.ts。

在服务器上用 `openssl rand -hex 32` 生成独立随机连接密钥。创建权限为 600 的配置文件，例如 /etc/yukiibuddy/relay.env。替换下列示例值，连接密钥至少 32 个字符，不能使用模型密钥。

```dotenv
YUKII_RELAY_URL=https://buddy.example.com:8443
YUKII_RELAY_TOKEN=<独立随机连接密钥>
TLS_CERT=/etc/yukiibuddy/fullchain.pem
TLS_KEY=/etc/yukiibuddy/privkey.pem
BIND=0.0.0.0
PORT=8443
```

以有权读取证书的非特权用户运行 `node --env-file=/etc/yukiibuddy/relay.env apps/relay/server.mjs`。放行所选 TCP 端口。URL 填完整 HTTPS 源，省略结尾斜杠和默认 443 端口。证书续期后重启进程。默认仅监听回环地址。使用外部代理时保留原 Host，允许 /desktop 的 WebSocket 升级，禁用 /events 的代理缓冲与缓存。

## Mac 和手机

1. 将同样的 YUKII_RELAY_URL、YUKII_RELAY_TOKEN 加到电脑的本机配置，重启桌面应用。开发命令 `pnpm desktop` 读取仓库 .env，打包版读取 `~/Library/Application Support/Yukiibuddy/.env`。私有 CA 可通过 YUKII_RELAY_CA 指定 PEM 文件路径，手机也需信任相应证书。
2. 进入需要共享的对话，点击「执行电脑 → 为当前对话生成配对码」。向持码者开放这一会话的历史、工具结果及按当前权限发送消息的能力。可先新建空对话，并使用「始终询问」。请勿公开配对码。
3. 手机浏览器打开上述 HTTPS 地址，填设备名和一次性配对码。码 5 分钟有效，新码替代旧码。配对默认仅授权初始会话，最长 30 天。手机可以发文本和查看回复，操作审批、目录选择仍在电脑完成。
4. 在电脑点击「刷新」查看设备，点「撤销」停止该设备的订阅及后续请求。项目或权限变更也会使旧授权失效。撤销不会撤回已发送的内容或取消运行中的任务。
5. 电脑离线时不代发。已连接页面按序号补收断线期间的消息，初次打开时电脑不在线可等上线后刷新。发送未确认时保留原文重试，同一页面复用命令编号去重。

## 多会话授权

更新中转和电脑端后，旧凭据仍只授权原对话。允许新建和共享其他对话相互独立。新建时不继承项目目录或全部允许，初始对话为始终询问时沿用该档，否则采用按需确认。停止允许新建不会收回已经创建的对话。可在对应对话取消共享，或撤销设备以收回全部授权。

手机用 POST /sessions 搜索授权范围内的标题和对话正文，用 POST /new 携带命令编号去重新建。初始会话沿用原绑定头，其他会话通过绑定头附带会话 ID。Host 在发送、订阅和每批推送前校验授权。权限版本变化后附加会话需要重新共享，初始会话授权失效后需要重新配对。

## 本机验证

先运行 `pnpm desktop:build`，准备 OpenSSL、Chrome 及 Python Playwright，然后运行 `node --env-file=.env scripts/verify-pairing.ts`。验证用临时目录、临时证书和手机尺寸的 Chrome，测试过程调用 DeepSeek。仅这一临时浏览器上下文允许自签证书。公网部署、移动数据网络及 iOS Safari 需另测。

### 使用已有 HTTPS 证书

若同机已有 TLS 网关，可在中转服务配置中设置 `YUKII_LOCAL_PROXY=1` 和 `PORT=18443`，省略 TLS_CERT、TLS_KEY 和 BIND。此模式仅在 127.0.0.1 提供 HTTP，由网关负责公网 HTTPS 和 WSS。不要开放 18443。YUKII_RELAY_URL 仍填写证书覆盖的公网 HTTPS 地址。以下 Caddy 站点示例使用已有证书，需替换域名和证书路径。

```caddyfile
buddy.example.com {
    tls /path/to/fullchain.pem /path/to/private.key
    reverse_proxy 127.0.0.1:18443
}
```

证书更新后须重新加载网关。手机和电脑均使用同一域名，且该域名应解析到网关公网 IP。仅覆盖域名的证书无法验证直接访问 IP 的连接。
