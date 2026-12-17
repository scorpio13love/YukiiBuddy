# From clone to first message

[简体中文](INSTALL.zh-CN.md) · [Home](../README.en.md)

Choose Docker for a browser workspace, or macOS for desktop control and LAN pairing. Commands use a macOS or Linux shell. Skip cloning if you already have a checkout.

## Get the code

```sh
git clone https://github.com/scorpio13love/YukiiBuddy.git
cd YukiiBuddy
test -f .env || (umask 077 && cp .env.example .env)
nano .env
```

Set DEEPSEEK_API_KEY in .env. DEEPSEEK_MODEL defaults to deepseek-flash. An empty key lets you inspect the interface. Model calls require provider access and may incur charges. Keep the provider key separate from any Gateway Token used for device enrollment.

## Docker

Start Docker with Compose v2.20.2 or later. The first build downloads base images and dependencies.

```sh
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:4341/api/sessions
```

Open the [workbench](http://127.0.0.1:4341/), choose 新对话 (New chat) and ask “Reply with connected.” Then try “Create a two-row Excel workbook and return the file.” Check the file card. Open the same chat in a second tab to observe streaming. SQLite initializes automatically. Files and commands run in the container. The UI is primarily Chinese.

Stop with `docker compose down` to retain the workspace volume. Repeat the startup command after changing .env. If port 4341 is busy, set WEB_PORT=4346 in .env and use that port. Inspect `docker compose logs --tail 60 gateway` locally and redact sensitive details before sharing.

## Run from source

Install Node.js 24, pnpm 11.23.0 and uv. To install the matching pnpm version, run `npm install -g pnpm@11.23.0`. The Python environment provides document processing.

```sh
pnpm install --frozen-lockfile
uv venv --python 3.12 .venv
uv pip install -r requirements-documents.txt
source .venv/bin/activate
pnpm gateway
```

Open the same workbench URL. Activate the environment in each new shell. Stop with Ctrl+C. The Web, Host and catalog ports default to 4341, 4330 and 4332. Data lives in .local/host.sqlite and .local/catalog.sqlite. Start one instance per workspace and avoid port collisions.

## Mac

After source installation, install Xcode with command line tools, Rust and Cargo. Complete Xcode's first launch. Run `pnpm desktop` for development, or build a standalone local app.

```sh
pnpm desktop:build
open "dist/mac-$(uname -m)/YukiiBuddy.app"
```

The path above assumes a native Apple Silicon shell. Use dist/mac-x64 on Intel. Packaging downloads Electron, standalone Python and Office dependencies. In the packaged app, enter a key under 设置 → 模型设置 (Settings → Models). The repository .env stays outside the bundle. Application data lives in ~/Library/Application Support/Yukiibuddy/. Local builds default to ad hoc signing without notarization. Grant accessibility and screen recording only when required. Press Control+Option+X to stop computer control.

## iOS

Install the iOS platform in Xcode. Run `open apps/ios/Yukiibuddy.xcodeproj`, select Yukiibuddy and a simulator. For a physical iOS 17+ device, choose your own signing team and unique bundle identifier first.

On the same trusted Wi-Fi, open 设置 → 执行电脑 on the Mac and generate a LAN QR code. Allow camera and local network access and scan from the app. Pair only your own devices. The Mac must stay online. LAN defaults to en0 and port 4345. If the address changes, credentials expire or API versions differ, update both clients and pair again. This mode works without a cloud server.

## HTTPS

For browser access to a server, forward the loopback workbench port over SSH. Replace user and host.

```sh
ssh -N -L 127.0.0.1:14341:127.0.0.1:4341 user@host
```

Open http://127.0.0.1:14341/ . Keep 4341, 4330 and 4332 off the public network. For the phone or lightweight remote Mac view, add the following to the server .env, replacing sample values. The client needs a matching trusted certificate. Keep private keys outside the repository and allow only necessary read access for container UID 1000.

```dotenv
MOBILE_HOST=buddy.example.com
MOBILE_BIND=192.168.1.20
MOBILE_PORT=4342
MOBILE_CERT=/private/path/fullchain.pem
MOBILE_KEY=/private/path/privkey.pem
```

Generate and save 32 random bytes as 64 lowercase hexadecimal characters in a password manager. Run the first two commands in Bash and enter this Token. Put only the 64-character SHA-256 digest into YUKII_GATEWAY_TOKEN_SHA256 in .env before starting Compose.

```bash
read -rs -p 'Gateway Token > ' secret
printf '%s' "$secret" | openssl dgst -sha256
unset secret
export COMPOSE_FILE=compose.yaml:compose.mobile.yaml
docker compose up -d --build --wait
curl -fsS https://buddy.example.com:4342/api/.well-known/yukiibuddy
```

Expect YukiiBuddy Device Gateway v1. Enter https://buddy.example.com:4342 and the original Token in Mac 设置 → Gateway or the iOS connection screen. Only submit to a trusted host. For a reverse proxy, use MOBILE_BIND=127.0.0.1 and MOBILE_PUBLIC_ORIGIN=https://buddy.example.com. Preserve /api/, external Host and Origin. Verify upstream TLS and disable SSE buffering. Execution nodes also require /node/ WebSocket forwarding. Use the external address on clients. The product website is optional.

Export COMPOSE_FILE again in each new shell. List devices with `docker compose exec gateway node apps/gateway/devices.ts list`, revoke with `docker compose exec gateway node apps/gateway/devices.ts revoke DEVICE_ID`. Device credentials last up to 30 days. If a Token leaks, rotate the digest, recreate the service and revoke unrecognized devices.

## Backup and test

Before an upgrade, record the running version and stop the service. Keep backups private. Retain the COMPOSE_FILE setting for mobile deployments.

```sh
umask 077
docker compose stop gateway
docker compose run --rm -T --no-deps gateway tar -C /app/.local -czf - . > "$HOME/buddy-$(date +%Y%m%d-%H%M%S).tgz"
docker compose up -d --wait
```

To test recovery, use the same code version, an unused project name and a free port. Substitute the actual backup name. Use only the base Compose file for the drill to avoid conflicting mobile ports. Verify history and files before switching. Preserve the original volume.

```sh
unset COMPOSE_FILE
docker compose -p buddy-restore build
docker compose -p buddy-restore run --rm -T --no-deps gateway tar -C /app/.local -xzf - < "$HOME/buddy-backup.tgz"
WEB_PORT=14342 docker compose -p buddy-restore up -d --wait
```

Activate the Python environment before `pnpm check` and `YUKII_TEST_OFFICE=1 pnpm test`. In a second shell, run `node scripts/smoke-gateway.mjs` against a running workbench. It creates an empty conversation without calling a model. Set WEB_PORT in the shell when using another port.

## Optional tools

For browser actions install Chrome and run `uv pip install playwright` in the activated environment. For exact DeepSeek counting install `uv pip install tokenizers==0.22.2` and run `pnpm setup:tokenizer` to download hash-checked assets. The default path works without either extension.

For the extended test suite, install Chrome and the optional tools above. Build the Mac app once to prepare the isolated Office runtime, then run the following in the activated environment.

```sh
YUKII_TEST_CHROME=1 YUKII_TEST_TOKENIZER=1 YUKII_TEST_OFFICE=1 pnpm test
```
