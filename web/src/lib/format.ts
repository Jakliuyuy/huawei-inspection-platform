import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'

dayjs.extend(relativeTime)

/** 单次采集包上传最大字节数（200 MB），与后端 MAX_UPLOAD_BYTES 对齐 */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024

/** 容量琥珀预警阈值（160 MB = 80%） */
export const WARN_UPLOAD_BYTES = 160 * 1024 * 1024

export function formatTime(value: string | null | undefined): string {
  if (!value) return '-'
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed.format('YYYY-MM-DD HH:mm:ss') : String(value)
}

export function formatRelativeTime(value: string | null | undefined): string {
  if (!value) return '-'
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed.fromNow() : '-'
}

export function statusColor(status: string): 'success' | 'error' | 'processing' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'error'
  return 'processing'
}

export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes) || bytes < 0) return '-'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const base = 1024
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(base)), units.length - 1)
  const scaled = bytes / Math.pow(base, index)
  if (index === 0) return `${Math.round(scaled)} B`
  const precision = scaled >= 100 ? 0 : decimals
  return `${scaled.toFixed(precision)} ${units[index]}`
}

/** 计算任务执行耗时（支持已完成任务或正在运行任务的实时耗时） */
export function formatDuration(
  startedAt: string | null | undefined,
  finishedAt?: string | null,
): string {
  if (!startedAt) return '-'
  const start = dayjs(startedAt)
  if (!start.isValid()) return '-'
  const end = finishedAt ? dayjs(finishedAt) : dayjs()
  if (!end.isValid()) return '-'
  const diffSec = Math.max(0, Math.round(end.diff(start, 'millisecond') / 1000))
  if (diffSec < 1) return '< 1s'
  if (diffSec < 60) return `${diffSec}s`
  const minutes = Math.floor(diffSec / 60)
  const seconds = diffSec % 60
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  const remMin = minutes % 60
  return `${hours}h ${String(remMin).padStart(2, '0')}m`
}

/**
 * 审计动作五色语义分类：
 * - auth: 认证与会话安全（钴蓝 info/blue）
 * - task: 采集上传与任务构建（电光青 cyan）
 * - delivery: 报告下载与邮件投递（翠绿 success）
 * - config: 系统版本、账号与公告配置（紫罗兰 purple / 琥珀 gold）
 * - danger: 高危删除、登录失败或执行异常（绯红 error）
 */
export type AuditActionCategory = 'auth' | 'task' | 'delivery' | 'config' | 'danger'

export type AuditActionMeta = {
  label: string
  category: AuditActionCategory
  tagColor: 'blue' | 'cyan' | 'green' | 'purple' | 'red'
}

const CATEGORY_TAG_COLOR: Record<AuditActionCategory, AuditActionMeta['tagColor']> = {
  auth: 'blue',
  task: 'cyan',
  delivery: 'green',
  config: 'purple',
  danger: 'red',
}

function meta(label: string, category: AuditActionCategory): AuditActionMeta {
  return { label, category, tagColor: CATEGORY_TAG_COLOR[category] }
}

/** 全量 27+ 类标准审计动作中文标签与五色语义分类映射 */
export const AUDIT_ACTION_META: Record<string, AuditActionMeta> = {
  // 1. 认证与口令安全 (4)
  login: meta('用户登录', 'auth'),
  logout: meta('退出登录', 'auth'),
  password_changed: meta('修改本人密码', 'auth'),
  login_failed: meta('登录失败拦截', 'danger'),

  // 2. 采集包与巡检任务生命周期 (6)
  upload_created: meta('上传采集包暂存', 'task'),
  log_batch_created: meta('创建严格日志批次', 'task'),
  log_batch_files_added: meta('上传批次日志文件', 'task'),
  job_created: meta('创建巡检任务', 'task'),
  job_completed: meta('巡检任务完成', 'task'),
  job_failed: meta('巡检任务失败', 'danger'),

  // 3. 报告下载与邮件投递 (6)
  download_bundle: meta('下载任务整包 ZIP', 'delivery'),
  download_file: meta('下载单份巡检报告', 'delivery'),
  report_download: meta('归档中心下载报告', 'delivery'),
  system_artifact_download: meta('下载模板/VBS脚本', 'delivery'),
  send_email: meta('白名单邮件投递', 'delivery'),
  smtp_test_sent: meta('SMTP 连通测试', 'delivery'),

  // 4. 平台治理、账号与动态巡检生命周期 (15)
  user_created: meta('创建平台账号', 'config'),
  user_role_updated: meta('变更用户角色', 'config'),
  user_status_updated: meta('启停用户账号', 'config'),
  password_reset: meta('管理员重置密码', 'config'),
  announcement_updated: meta('更新系统公告', 'config'),
  smtp_config_updated: meta('更新 SMTP 配置', 'config'),
  smtp_config_reset: meta('恢复默认 SMTP', 'config'),
  system_recipients_updated: meta('更新系统白名单', 'config'),
  system_recipients_reset: meta('恢复默认白名单', 'config'),
  system_draft_created: meta('导入模板创建草稿', 'config'),
  system_draft_updated: meta('保存系统草稿校对', 'config'),
  system_version_built: meta('构建生成 VBS 脚本', 'config'),
  system_version_validated: meta('验证试运行日志', 'config'),
  system_version_published: meta('发布动态巡检版本', 'config'),
  system_version_activated: meta('回滚激活历史版本', 'config'),

  // 5. 高危删除操作 (4+)
  job_deleted: meta('删除巡检任务', 'danger'),
  report_deleted: meta('删除归档报告', 'danger'),
  system_draft_deleted: meta('删除系统草稿', 'danger'),
  user_deleted: meta('删除用户', 'danger'),
  email_sent: meta('白名单邮件投递', 'delivery'),
}

export function resolveAuditActionMeta(action: string): AuditActionMeta {
  const known = AUDIT_ACTION_META[action]
  if (known) return known

  const lower = action.toLowerCase()
  if (lower.includes('delete') || lower.includes('failed') || lower.includes('reject')) {
    return meta(action, 'danger')
  }
  if (lower.includes('login') || lower.includes('logout') || lower.includes('password')) {
    return meta(action, 'auth')
  }
  if (lower.includes('download') || lower.includes('email') || lower.includes('mail')) {
    return meta(action, 'delivery')
  }
  if (lower.includes('system_') || lower.includes('user_') || lower.includes('announcement')) {
    return meta(action, 'config')
  }
  return meta(action, 'task')
}

export function formatAuditActionLabel(action: string): string {
  return resolveAuditActionMeta(action).label
}
