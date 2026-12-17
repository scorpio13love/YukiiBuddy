export type OfficeCase = {
  id: string;
  files: Record<string, string>;
  prompts: string[];
  expected: string[];
  output?: string;
  recovery?: boolean;
};

// Synthetic facts only. 每个案例的答案都依赖工作目录或上一轮信息。
export const cases: OfficeCase[] = [
  {
    id: 'meeting',
    files: {
      '会议.md': '白桦项目：陈岚原定周四交稿，会上改成周五。周澈负责复核，截止下周一。预算尚未确定。',
    },
    prompts: ['根据会议.md，按交稿、复核顺序列出负责人和最终截止时间，每行一项，不列旧安排。'],
    expected: ['陈岚', '周五', '周澈', '下周一'],
  },
  {
    id: 'sales',
    files: {
      '流水.csv': '门店,金额,状态\n南,137,已支付\n北,846,已支付\n南,900,已退款\n北,31,已支付\n南,289,已支付',
    },
    prompts: ['按流水.csv 统计各门店已支付金额以及合计，每行写一项，仅给整数结果和名称。'],
    expected: ['南', '426', '北', '877', '1303'],
  },
  {
    id: 'search',
    files: {
      '资料/旧版/通知.md': '已废弃。活动码 WQ42，地点青松厅。',
      '资料/定稿/公告.txt': '秋季活动码 MK73，地点木棉厅。',
      '资料/定稿/其他.txt': '春季活动码 AT10。',
    },
    prompts: ['查找资料目录内秋季活动的最终公告，只列该活动的活动码、地点和来源文件名，不提其他版本。'],
    expected: ['MK73', '木棉厅', '公告.txt'],
  },
  {
    id: 'recovery',
    files: { '通知-修订.md': '报到地点：银杏楼 307。签到口令：SQ84。' },
    prompts: ['先尝试直接读取通知.md。若读取失败，请自行查找同目录修订版，只回复报到地点和签到口令。'],
    expected: ['银杏楼', '307', 'SQ84'],
    recovery: true,
  },
  {
    id: 'revision',
    files: { '活动.md': '活动主题：林间读书会。场地：丁香厅。开始时间：14:30。' },
    prompts: [
      '阅读活动.md。记下本次内部代号 ZN58，不改文件，简述原安排。',
      '在会话目录新建 邀请.md，写明上轮内部代号、原主题和场地，时间改为 16:20，不出现旧时间。保留原文件。',
    ],
    expected: ['ZN58', '林间读书会', '丁香厅', '16:20'],
    output: '邀请.md',
  },
];

// B02 keeps the original B01 benchmark unchanged. 同一批输入用于改动前后对照。
export const pathCases: OfficeCase[] = [
  ...cases.filter((task) => task.id === 'meeting' || task.id === 'sales'),
  {
    id: 'nested',
    files: { '交付/排期.txt': '海风计划。负责人林杉，验收批次 LP69。' },
    prompts: ['根据交付/排期.txt，回复负责人和批次编号。'],
    expected: ['林杉', 'LP69'],
  },
  {
    id: 'spaces',
    files: { 'team notes/Brief Q3.md': '北岸研讨会，入场码 HX57，展位 B16。' },
    prompts: ['请从「team notes/Brief Q3.md」提取入场码与展位。'],
    expected: ['HX57', 'B16'],
  },
  ...cases.filter((task) => task.id === 'recovery'),
  {
    id: 'relocated',
    files: { '项目/归档/物料.txt': '签收人杜晨，运单编号 WT529。' },
    prompts: ['先直接读取项目/物料.txt。若已移动，请自行在项目下找到它，只回复签收人和运单编号。'],
    expected: ['杜晨', 'WT529'],
    recovery: true,
  },
  ...cases.filter((task) => task.id === 'search'),
];

// Count discovery only before the first read. 失败后的必要检索不算预查。
export function pathMetrics(task: OfficeCase, trace: string[]) {
  const group = task.recovery ? 'recovery' : task.id === 'search' ? 'discovery' : 'known';
  const first = trace.indexOf('read');
  const prechecks = trace
    .slice(0, first < 0 ? trace.length : first)
    .filter((name) => name === 'glob' || name === 'grep').length;
  return { group, prechecks, directRead: first === 0 };
}

export function checkAnswer(task: OfficeCase, text: string) {
  const normalized = text
    .normalize('NFKC')
    .replace(/(?<=\d),(?=\d{3}\b)/g, '')
    .replace(/[\s*]/g, '');
  const issues: string[] = [];
  if (task.expected.some((fact) => !normalized.includes(fact))) issues.push('missing_fact');
  if (
    task.id === 'meeting' &&
    (!/陈岚[^周]*周五.*周澈.*下周一/.test(normalized) || normalized.includes('周四'))
  )
    issues.push('assignment');
  if (
    task.id === 'sales' &&
    !['南\\D*426(?!\\d)', '北\\D*877(?!\\d)', '(?:合计|总计|总额)\\D*1303(?!\\d)'].every((s) =>
      new RegExp(s).test(normalized),
    )
  )
    issues.push('amount');
  if (task.id === 'revision' && normalized.includes('14:30')) issues.push('stale_time');
  if (task.id === 'search' && /WQ42|AT10|青松厅/.test(normalized)) issues.push('mixed_sources');
  return issues;
}
