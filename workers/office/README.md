# Office 文档处理

在运行 Host 和 Runtime 的 Python 3 环境中安装 `requirements-documents.txt`。读取和修改使用 lxml，新建工作簿另需 openpyxl。桌面包包含脚本，Python 和依赖需单独安装。

右侧文件预览和技能使用同一个按需启动的解析进程。通过管道传递文件内容，子进程不接收文件路径或模型配置。单文件最大 8 MiB，解压总量最大 32 MiB，最多 2500 个条目，右侧预览读取前 300 个非空位置或 16,000 个字符。解析超时为 15 秒。模型工具按序列化大小和每页 300 个位置分批读取。下一页传入返回的 nextOffset 作为 offset，并把 revision 作为 expectedRevision。超过 4,000 字符的单个位置分段只读。

- Word 使用正文段落序号，PowerPoint 使用演示顺序和页内段落序号。仅编辑单一文本段，复杂排版只读。
- Excel 使用工作表顺序和单元格地址。支持现有文本与普通数值，不执行公式或重算，公式与受保护工作表只读。
- 新建工作簿使用 `office_create_xlsx`。首行为文本表头，最多 1000 行数据和 64 列，支持数值与纯文本，公式形式的字符串按文本保存。回读校验表头和尺寸后发布，同名自动另存。
- 修改已有文档时，先调用 `office_read`。保存时核对本轮可编辑位置与原文件摘要，单次替换一个位置，写入同目录新版本。修改多个位置时继续读取最新副本。依赖文件系统支持硬链接，不支持时安全失败。
- 选区引用是可见文字快照。复制粘贴按 Office 剪贴板标记识别来源，不读取正在运行的 Office 窗口。未识别的剪贴板沿用普通粘贴逻辑。

本地执行 `YUKII_TEST_OFFICE=1 node --test tests/office.test.ts`。配置 DeepSeek 后可用 `node --env-file=.env scripts/verify-reading.ts --office` 在临时工作区验证双端同步与副本内容。
