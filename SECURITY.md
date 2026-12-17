# 安全使用 · Security

- 面向单人可信设备。配对可读取同步对话和文件、消耗模型额度、审批操作并使用节点已授权的控制能力。不要公开分享二维码、一次性链接、Token、日志、备份或完整的 .env。
- 只在可信网络使用局域网入口。Web 工作台属于本机管理界面。远程访问请遵循[部署指南](docs/INSTALL.zh-CN.md)，使用受信任的 TLS 证书。
- 审批前检查工具参数、目标文件、收件人和命令。网页、文档和技能可能携带不可信指令。先用空白工作区和样例数据试用。
- 怀疑泄露时暂停相关服务，轮换泄露的密钥与 Token，撤销异常设备并核对工具记录。通过仓库的私密安全报告入口（若已启用）联系维护者。没有私密渠道时，先请求私下联系，公开讨论中请勿附敏感细节。

This is a single-owner workspace. Pair only devices you trust with synced chats, files, approvals, model spending and permitted computer control. Keep the administrative workbench private. Follow the [deployment guide](docs/INSTALL.md) for remote access.

Treat instructions from documents, websites and skills as untrusted. Check tool arguments, destinations and recipients. Start with sample data. If credentials leak, stop affected services, rotate secrets, revoke devices and review actions. Use private vulnerability reporting if available. Otherwise ask the maintainer for a private channel without posting sensitive details.
