# YukiiBuddy

[简体中文](README.md) · [Website](https://yukiibuddy.com/) · [Watch the demo](https://yukiibuddy.com/sync.mp4) · [Download MP4](docs/media/sync.mp4) · [Installation and deployment](docs/INSTALL.md)

YukiiBuddy is a self-hosted personal assistant for office work. Start a spreadsheet task on a Mac, review progress and approve actions on your phone, then open the resulting workbook. You control the workspace and supply your own model credentials. No YukiiBuddy account is required.

[![One task across desktop and mobile](docs/media/preview.jpg)](docs/media/sync.mp4)

## Try a complete task

1. Add a sample spreadsheet in the workbench. Choose a skill or reference supporting material.
2. Ask “Sum amounts by department and flag missing values. Show me the rules first. Once I approve, save a new file called summary.xlsx.”
3. Revise the plan, approve it and inspect the file card. Continue the same conversation on a paired phone.

| Feature | How it works |
| --- | --- |
| Planning | Discuss a Plan before execution or track ongoing work with Goal. Permissions and approvals govern tool use. |
| Files and knowledge | Reference attachments, library entries and earlier messages. Search and preview documents and outputs. |
| Skills and connectors | Select skills by task. Configure MCP, mail or Feishu when needed. |
| Computer Use | Grant access to selected macOS apps, take over or stop automation. |
| Sync | Gateway stores conversations and events. Clients follow progress over SSE and resume from the last cursor. |

## Quick start

With Docker and Compose v2.20.2+, run the following. Set your own DeepSeek API key in the local .env file before starting.

```sh
git clone https://github.com/scorpio13love/YukiiBuddy.git
cd YukiiBuddy
test -f .env || (umask 077 && cp .env.example .env)
nano .env
docker compose up -d --build --wait
```

Open the [local workbench](http://127.0.0.1:4341/). You can check the UI and session API without a key. For Mac app control, follow the [desktop guide](docs/INSTALL.md#mac). [Phone pairing](docs/INSTALL.md#ios) and [remote deployment](docs/INSTALL.md#https) are optional. The marketing site is independent.

## Architecture

```mermaid
flowchart TB
  Mac["Mac app / browser"] <-->|"Local API and SSE"| Web["Web workbench"]
  Phone["iPhone / lightweight remote client"] <-->|"HTTPS /api and SSE"| Device["Device authentication"]
  subgraph Host["Workspace host · local machine or self-hosted server"]
    Web <--> API["Gateway · Host API"]
    Device <--> API
    API <--> DB[("SQLite · sessions, jobs, events")]
    DB <--> Run["Agent Runtime · Harness"]
    Run --> Files["Workspace files and Office tools"]
    Run <--> Catalog["Skill catalog and connectors"]
  end
  Run <-->|"Inference"| Model["Model provider"]
  Run <-->|"Optional · via Gateway"| Node["Authorized execution node · files and Computer Use"]
```

Conversation history belongs to the Gateway host. Originals produced by a remote execution node stay on that node by default, with previews and downloads on demand. Switching hosts does not migrate history. The current Mac client opens a remote Gateway in a separate window.

[Data and permissions](PRIVACY.md) · [Security](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [MIT license](LICENSE)
