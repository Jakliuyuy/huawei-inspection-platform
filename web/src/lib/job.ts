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
