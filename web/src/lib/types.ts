export type User = {
  id: number
  username: string
  is_admin: boolean
  role_label: string
  is_active?: boolean
  job_count?: number
  created_at: string
  last_login_at: string | null
}

export type Announcement = { content: string }

export type HealthResponse = {
  status: string
  time?: string
}

export type JobFile = {
  name: string
  download_url: string
  size_bytes?: number | null
  size?: string | null
}

export type EmailSuggestion = { name: string; recipients: string[] }

export type EmailPreviewAttachment = {
  name: string
  size_bytes: number
}

export type EmailPreviewItem = {
  to_addrs: string[]
  cc_addrs?: string[]
  subject: string
  body: string
  attachments: EmailPreviewAttachment[]
  merged?: boolean
}

export type EmailPreviewResponse = {
  total_emails: number
  total_attachments: number
  from_name: string
  from_address: string
  smtp_configured: boolean
  cc_recipients?: string[]
  emails: EmailPreviewItem[]
  missing_files: string[]
}

export type JobTimeline = {
  step: number
  title: string
  description: string
  active: boolean
}

export type AuditDeviceStatus = 'matched' | 'failed' | 'error'

export type AuditDeviceItem = {
  index: number
  ok: boolean
  status: AuditDeviceStatus
  ip: string
  host: string
  template_host: string
  log_file: string
  via: string
  raw: string
}

export type SystemAuditGroup = {
  system_key: string
  display_name: string
  matched_count: number
  failed_count: number
  items: AuditDeviceItem[]
}

export type LockedSystemVersion = {
  batch_id: string
  version_id: number
  version: number
  system_key: string
  display_name: string
  recipients: string[]
}

export type Job = {
  id: string
  status: string
  status_label: string
  progress: number
  status_detail: string
  created_at: string
  started_at: string | null
  finished_at: string | null
  username: string
  log_root: string | null
  report_date: string | null
  /** 空数组表示全部系统 */
  selected_systems: string[]
  /** 后端映射好的已选系统中文显示名 */
  selected_system_names?: string[]
  log_batch_id: string | null
  locked_versions: LockedSystemVersion[]
  error_message: string | null
  bundle_available: boolean
  bundle_download_url: string | null
  generated_files: JobFile[]
  timeline: JobTimeline[]
  /** 详情接口返回逐系统设备匹配审计结构化数据；列表接口为 null 或省略 */
  audit_summary?: SystemAuditGroup[] | null
}

export type InspectionSystem = {
  id: number
  system_key: string
  display_name: string
  current_version_id: number | null
  version: number | null
  status: string | null
  validation_json: string | null
}

export type InspectionCommand = {
  command: string
  timeout_seconds: number
  result_cell: unknown
}

export type InspectionDevice = {
  order: number
  name: string
  ip: string
  driver: 'huawei_vrp' | 'generic_show'
  commands: InspectionCommand[]
  table_index?: number
}

export type InspectionVersion = {
  id: number
  system_id: number
  system_key: string
  display_name: string
  version: number
  status: 'draft' | 'built' | 'validating' | 'validated' | 'published' | 'retired'
  source_mode: string
  config: {
    system_key: string
    display_name: string
    template: string
    devices: InspectionDevice[]
    non_command_rules: unknown[]
    is_english_name?: boolean
    monthly?: boolean
  }
  recipients: string[]
  template_sha256: string | null
  vbs_sha256: string | null
  validation: { valid?: boolean; issues?: string[] }
  is_current: boolean
  created_at: string
  updated_at: string
}

export type AvailableInspectionSystem = {
  id: number
  system_key: string
  display_name: string
  version_id: number
  version: number
}

export type LogBatchDeviceValidation = {
  name: string
  expected_commands: number
  actual_commands: number
  complete: boolean
}

export type LogBatch = {
  id: string
  status: 'collecting' | 'invalid' | 'validated'
  system_version_id: number | null
  system_key: string
  version: number | null
  validation: {
    valid?: boolean
    issues?: string[]
    devices?: LogBatchDeviceValidation[]
  }
  created_at: string
  updated_at: string
}

export type SystemInfo = {
  key: string
  display_name: string
  template: string
  host_count: number
  /** 含 {date} 占位符，由前端替换；命名规则的真相在后端 */
  output_name_template: string
  monthly?: boolean
  unconfigured_hosts?: boolean
}

export type SystemStat = {
  key: string
  display_name: string
  expected: number
  actual: number
  missing: number
  has_logs: boolean
  output_name_template: string
  monthly?: boolean
  missing_hosts?: string[]
  unconfigured_hosts?: boolean
}

export type UploadPreview = {
  upload_id: string
  log_root_label: string
  detected: boolean
  log_file_count: number
  suggested_report_date: string
  systems: SystemStat[]
}

export type JobStats = {
  total: number
  active: number
  completed: number
  failed: number
}

export type JobPage = {
  items: Job[]
  page: number
  page_size: number
  total: number
  total_pages: number
  stats: JobStats
}

export type AuditRecord = {
  id: number
  created_at: string
  username: string
  action: string
  detail: string
  ip_address: string
}

export type AuditPage = {
  items: AuditRecord[]
  page: number
  page_size: number
  total: number
  total_pages: number
  actions?: string[]
}

export type ReportDate = { report_date: string; count: number }

export type ReportUser = { username: string; count: number }

export type ReportFile = {
  job_id: string
  username: string
  report_date: string
  name: string
  size: string
  modified_at: string
  download_url: string
}

export type SystemConfigHost = {
  index: number | string
  name: string
}

export type SystemConfigItem = {
  key: string
  display_name: string
  monthly: boolean
  is_english_name: boolean
  dir_aliases: string[]
  template: string
  template_exists: boolean
  template_size: string | null
  output_name_template: string
  host_count: number
  unconfigured_hosts: boolean
  hosts: SystemConfigHost[]
  host_names: string[]
  recipients: string[]
  default_recipients?: string[]
  recipients_overridden?: boolean
}

export type EmailSettingsResponse = {
  host: string
  port: number
  username: string
  from_name: string
  has_password: boolean
  configured: boolean
  source: 'database' | 'env' | 'unconfigured'
  updated_at?: string | null
  updated_by?: string | null
  cc_recipients?: string[]
  cc_updated_at?: string | null
  cc_updated_by?: string | null
  body_template?: string
  default_body_template?: string
  body_template_customized?: boolean
  body_updated_at?: string | null
  body_updated_by?: string | null
}

export type SystemConfigsResponse = {
  smtp_configured: boolean
  total_systems: number
  templates_ready: number
  total_hosts: number
  systems: SystemConfigItem[]
}
