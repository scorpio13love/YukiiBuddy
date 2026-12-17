# 数据与权限 · Data and permissions

## 数据在哪里

| 数据 | 存放位置与传输条件 |
| --- | --- |
| 对话、工具输出、记忆、任务与文件 | 由工作区主机管理。独立源码版使用 .local/，Docker 使用 workspace 卷，Mac 使用应用支持目录。远程部署时，服务器管理员能接触这些数据。 |
| 模型上下文 | 模型服务会收到请求所需的消息、历史、工具定义和结果。引用文件、使用视觉或电脑控制时，可能包含文档正文、截图或界面文字。 |
| 手机和节点 | 手机保存设备凭据并按需获取会话和文件。执行节点的原件默认留在节点。预览、下载和工具返回内容会传输数据。 |
| 外部服务 | 使用邮件、飞书或 MCP 时，所选服务会收到操作需要的数据。自建中转可以读取经过它的数据。启用 APNs 会涉及 Apple 的推送服务。 |
| 密钥 | 服务端 .env 以明文保存在自己管理的文件系统。Mac 可选择临时使用或加密保存模型配置。Gateway Token 可注册受信任的设备，服务器配置只需要摘要。 |

归档仍保留数据。撤销设备不会清除已保存的副本、模型服务记录或备份。分享日志、截图和导出文件之前，请自行检查并脱敏。不要把工作区或数据库作为开源示例。TLS 保护链路，不能防止受信任的工作区主机或中转读取内容。

## English

The workspace host stores messages, memory, tool output, tasks and files in .local/ for source deployments, the workspace volume for Docker or the application support directory on macOS. A remote operator can read hosted data. Your model provider receives the context needed for inference, potentially including document text, screenshots and tool results. Check its retention practices.

Phones keep device credentials and fetch chats and files. Node originals normally remain on the execution device. Previews, downloads and tool outputs transfer content. Mail, Feishu and MCP integrations send data to the selected services. A relay can read the traffic it terminates. Optional APNs uses Apple services.

Protect plaintext .env files. The Mac app supports temporary or encrypted model configuration. A Gateway Token authorizes new trusted devices. Configure its digest on the server. Archiving retains data. Revocation cannot recall downloads, provider records or backups. Review exports, screenshots and logs before sharing.
