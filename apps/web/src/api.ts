export async function api<T = unknown>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch('/api' + path, {
    method,
    signal,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    const body: unknown = await r.json().catch(() => null);
    const code =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : '';
    if (code === 'PERMISSION_CONFLICT')
      throw Object.assign(new Error('工作目录或工具权限已变更，请核对后重试。'), { code: code });
    if (code === 'MODE_CONFLICT')
      throw Object.assign(new Error('另一端已切换模式，已刷新当前模式；请确认后重新发送。'), {
        code: 'MODE_CONFLICT',
      });
    throw new Error(
      (
        {
          PREVIEW_UNAVAILABLE:
            '无法预览，请检查文件是否存在、格式和大小。支持 1 MiB 以内文本和 8 MiB 以内常见图片。',
          SESSION_CONFLICT: '另一端已更新此对话，列表已刷新，请重新操作。',
          PLAN_STALE: '计划或工作目录已变更，请在当前对话重新制定计划。',
          PROJECT_BUSY: '请先结束当前任务、目标和后台命令，再切换目录。',
          PROJECT_UNAVAILABLE: '无法授权此目录，请选择独立的项目文件夹。',
          PROJECT_PICKER_UNAVAILABLE: '无法打开文件夹选择器，请检查本机权限。',
          MEMORY_CANDIDATE_CONFLICT: '另一端已修改或处理此建议。请刷新后核对；正在编辑的草稿会保留。',
          INVALID_MEMORY_EDIT: '请填写不超过 80 字的名称和 500 字的建议内容，不要包含密钥、密码或联系方式。',
          KNOWLEDGE_CONFLICT:
            '这条内容已在其他页面修改或删除。你的草稿已保留；请复制草稿后重新打开编辑，核对最新内容。',
          GOAL_CONFLICT: '目标已被另一端更新，请重新打开目标后操作。',
          GOAL_BUSY: '目标仍在运行，请先暂停并等待本轮停止。',
          GOAL_BUDGET_EXHAUSTED: '已达到目标预算，请提高总上限后再恢复。',
          GOAL_TERMINAL: '目标已经结束，可以编辑为新目标。',
          REFERENCE_UNAVAILABLE: '引用已失效，请移除后重新选择。',
          DUPLICATE_REFERENCE: '请移除重复的引用。',
          PACKAGE_MISSING: '缺少所需版本，请检查会话能力并重新选择引用。',
          PACKAGE_CYCLE: '配套能力相互依赖，请换用其他版本。',
          PACKAGE_VERSION_CONFLICT: '同一能力使用了不同版本，请检查会话能力和正文引用。',
          DUPLICATE_TOOL: '多个能力提供了同名工具，请移除其中一项。',
          PACKAGE_SIGNATURE: '未能验证发布者签名，安装已停止。',
          PACKAGE_INTEGRITY: '文件校验失败，请联系发布者。',
          CATALOG_OFFLINE: '目录暂时离线，请恢复连接后重试。',
          CATALOG_UNAVAILABLE: '此版本已下架或没有访问权限。',
          MATERIAL_CHANGED: '引用的资料已更新，请移除标签并重新选入。',
          MATERIAL_MISSING: '引用的资料已删除，请移除标签后再发送。',
          INVALID_DOCUMENT: '文件已加密、格式损坏或超出解析限制。',
          NO_DOCUMENT_TEXT: '没有可提取的文字，扫描件需先做文字识别。',
          PARSER_MISSING: '请在本机安装文档解析依赖。',
          MATERIAL_TOO_LARGE: '引用内容过长，请缩减资料后重新选入。每份最多 16000 字符，总计 32000 字符。',
        } as Record<string, string>
      )[code] ?? (r.status === 409 ? '其他页面已更新配置，请重新查看后再操作。' : `请求失败 (${r.status})`),
    );
  }
  const data: unknown = r.status === 204 ? null : await r.json();
  return data as T;
}
