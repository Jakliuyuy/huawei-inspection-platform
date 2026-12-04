import type { Job } from './types'

export const ACTIVE_STATUSES = ['queued', 'running']

export function isActiveStatus(status: string): boolean {
  return ACTIVE_STATUSES.includes(status)
}

/** 处理中的任务不可删除。看板与管理端共用，避免两处字面量各自漂移。 */
export function canDeleteJob(job: Pick<Job, 'status'>): boolean {
  return !isActiveStatus(job.status)
}

/** 修复已完成任务进度条硬编码 active 闪白光问题 */
export function resolveProgressStatus(
  status: string,
): 'active' | 'success' | 'exception' | 'normal' {
  if (status === 'running') return 'active'
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'exception'
  return 'normal'
}

/** 10 大内置系统本地兜底中文名称映射（后端未返回 selected_system_names 时兜底） */
export const BUILTIN_SYSTEM_NAMES: Record<string, string> = {
  TOC: 'TOC系统网络设备',
  TOB: 'TOB网络设备',
  '5GTob月巡检': '西藏移动5GToB（华为）',
  GPRS: 'GPRS系统网络设备',
  Softswitch: '软交换网络设备',
  SMS: '短信系统网络设备',
  IntelligentNet: '智能网络设备',
  NM1: '网管1系统网络设备',
  NM2: '网管2系统网络设备',
  NM3: '网管3系统网络设备',
}

export function resolveSystemDisplayName(key: string): string {
  return BUILTIN_SYSTEM_NAMES[key] ?? key
}

/** 提取任务的巡检范围中文标签数组（兼容版本锁定任务、已选内置系统与全系统任务） */
export function resolveJobSystemLabels(
  job: Pick<Job, 'selected_systems' | 'selected_system_names' | 'locked_versions'>,
): string[] {
  if (job.locked_versions && job.locked_versions.length > 0) {
    return job.locked_versions.map(
      (item) => `${item.display_name || item.system_key} v${item.version}`,
    )
  }
  if (job.selected_system_names && job.selected_system_names.length > 0) {
    return job.selected_system_names
  }
  if (job.selected_systems && job.selected_systems.length > 0) {
    return job.selected_systems.map(resolveSystemDisplayName)
  }
  return ['全部内置系统']
}

export type SystemPeriodBadge = {
  label: string
  tone: 'violet' | 'cyan' | 'cobalt'
}

export function resolveSystemPeriodBadge(system: {
  key?: string
  monthly?: boolean
  unconfigured_hosts?: boolean
}): SystemPeriodBadge {
  if (system.monthly || system.key === '5GTob月巡检') {
    return { label: '月巡检', tone: 'violet' }
  }
  if (system.unconfigured_hosts || (system.key && /^NM[123]$/.test(system.key))) {
    return { label: '按实到生成', tone: 'cyan' }
  }
  return { label: '日巡检', tone: 'cobalt' }
}

/** 管理端 6 大模块合法 Tab 键 */
export type AdminTabKey = 'systems' | 'configs' | 'reports' | 'jobs' | 'users' | 'audits'

export const ADMIN_TABS: readonly AdminTabKey[] = [
  'systems',
  'configs',
  'reports',
  'jobs',
  'users',
  'audits',
]

export function parseAdminTab(search: string, localMode = false): AdminTabKey {
  const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`)
  const raw = params.get('tab') as AdminTabKey | null
  if (raw && ADMIN_TABS.includes(raw)) {
    if (localMode && raw === 'users') return 'systems'
    return raw
  }
  return 'systems'
}

/** 保持原单参调用返回 '/admin'，同时提供带 search 的管理端子导航解析 */
export function resolveNavKey(pathname: string, search?: string): string {
  if (pathname.startsWith('/tasks/new')) return '/tasks/new'
  if (pathname.startsWith('/admin')) {
    if (search === undefined) return '/admin'
    const tab = parseAdminTab(search)
    if (tab === 'systems') return '/admin?tab=systems'
    if (tab === 'configs') return '/admin?tab=configs'
    if (tab === 'reports') return '/admin?tab=reports'
    return '/admin?tab=jobs'
  }
  // 任务详情归属态势工作台
  if (pathname.startsWith('/tasks')) return '/dashboard'
  return '/dashboard'
}

export function fillOutputName(template: string, date: string): string {
  return template.replace('{date}', date)
}

function parseIsoYmd(dateText: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const dt = new Date(Date.UTC(year, month - 1, day))
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

/** 判断 YYYY-MM-DD 是否为周五（与后端 core/report_service.py 保持一致） */
export function isFridayDate(dateText: string): boolean {
  const parsed = parseIsoYmd(dateText)
  if (!parsed) return false
  const dt = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day))
  return dt.getUTCDay() === 5
}

/** 计算周五对应的周一至周五自然日期区间（月日不补零，跨年带双年份） */
export function formatWeeklyDateRange(dateText: string): string | null {
  const parsed = parseIsoYmd(dateText)
  if (!parsed) return null
  const friday = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day))
  if (friday.getUTCDay() !== 5) return null
  const monday = new Date(friday.getTime() - 4 * 24 * 60 * 60 * 1000)
  const monY = monday.getUTCFullYear()
  const monM = monday.getUTCMonth() + 1
  const monD = monday.getUTCDate()
  const friY = friday.getUTCFullYear()
  const friM = friday.getUTCMonth() + 1
  const friD = friday.getUTCDate()
  if (monY === friY) {
    return `${friY}-${monM}.${monD}-${friM}.${friD}`
  }
  return `${monY}.${monM}.${monD}-${friY}.${friM}.${friD}`
}

/** 若报告日为周五且系统为 TOB，返回额外生成的周巡检报告文件名 */
export function getTobWeeklyFileName(
  sysKey: string,
  dateText: string,
  monthly?: boolean,
): string | null {
  if (sysKey !== 'TOB' || monthly) return null
  const range = formatWeeklyDateRange(dateText)
  if (!range) return null
  return `TOB${range}周巡检报告.docx`
}

export function isWeeklyReportFileName(fileName: string): boolean {
  return fileName.includes('周巡检')
}
