# YukiiBuddy

[English](README.en.md) · [官网](https://yukiibuddy.com/) · [观看首页演示](https://yukiibuddy.com/sync.mp4) · [下载演示视频](docs/media/sync.mp4) · [安装与部署](docs/INSTALL.zh-CN.md)

YukiiBuddy 是可自托管的个人办公助手。你可以在 Mac 上交给它一份表格，在手机上查看进度、审批操作，再打开生成的文件。工作区由你管理，无需注册 YukiiBuddy 账号。模型调用使用你配置的服务和密钥。

[![在电脑和手机上协同处理同一项任务](docs/media/preview.jpg)](docs/media/sync.mp4)

## 试一次完整的办公任务

1. 在工作台里添加一份样例表格，选中需要的技能或引用资料。
2. 发送「按部门汇总金额，标出缺失值。先告诉我处理规则，确认后另存为汇总.xlsx」。
3. 在计划中修改规则，再确认执行。打开文件卡片检查结果。已配对的手机可以继续同一对话。

| 能力 | 使用方式 |
| --- | --- |
| 规划与执行 | Plan 先讨论方案，Goal 跟踪持续任务。工具执行受权限与审批约束。 |
| 文件和知识 | 引用资料库、历史消息和附件，检索内容，预览文档和生成的文件。 |
| 技能与连接器 | 按任务选择技能，按需配置 MCP、邮件或飞书。 |
| 电脑控制 | 在 macOS 上授权目标应用，支持人工接管和紧急停止。 |
| 多端同步 | Gateway 保存会话和事件，客户端用 SSE 追踪进度，断线后按游标补齐。 |

## 快速开始

安装 Docker 和 Compose v2.20.2+ 后，执行以下命令。首次启动前将自己的 DeepSeek API Key 填入本地 .env。

```sh
git clone https://github.com/scorpio13love/YukiiBuddy.git
cd YukiiBuddy
test -f .env || (umask 077 && cp .env.example .env)
nano .env
docker compose up -d --build --wait
```

打开 [本机工作台](http://127.0.0.1:4341/)。不填密钥也能检查页面和会话接口。要操作 Mac 应用，请使用[桌面版安装步骤](docs/INSTALL.zh-CN.md#mac)。[手机配对](docs/INSTALL.zh-CN.md#ios)和[远程部署](docs/INSTALL.zh-CN.md#https)可选，官网无需部署。

## 架构

```mermaid
flowchart TB
  Mac["Mac 桌面应用 / 浏览器"] <-->|"本机 API 与 SSE"| Web["Web 工作台"]
  Phone["iPhone / 远程轻量客户端"] <-->|"HTTPS /api 与 SSE"| Device["设备入口 · 配对与认证"]
  subgraph Host["工作区所在主机 · 本机或自托管服务器"]
    Web <--> API["Gateway · Host API"]
    Device <--> API
    API <--> DB[("SQLite · 会话、任务、事件")]
    DB <--> Run["Agent Runtime · Harness"]
    Run --> Files["工作区文件与 Office 工具"]
    Run <--> Catalog["技能目录与连接器"]
  end
  Run <-->|"模型请求"| Model["模型服务"]
  Run <-->|"可选 · 经 Gateway 转发"| Node["已授权的执行节点 · 文件与电脑控制"]
```

同一工作区的会话保存在运行 Gateway 的主机。远程节点生成的原件默认留在节点，按需预览或下载。切换主机不会搬迁历史记录。当前 Mac 版连接远程 Gateway 会打开独立窗口。

[数据与权限](PRIVACY.md) · [安全说明](SECURITY.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [MIT 许可证](LICENSE)
