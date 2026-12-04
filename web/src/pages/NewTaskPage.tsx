import {
  AppstoreOutlined,
  BarsOutlined,
  CalendarOutlined,
  CaretDownOutlined,
  CaretRightOutlined,
  CheckCircleFilled,
  CheckOutlined,
  ClearOutlined,
  CloudUploadOutlined,
  ClusterOutlined,
  DeleteOutlined,
  ExclamationCircleFilled,
  FileTextOutlined,
  FileZipOutlined,
  FolderOpenOutlined,
  LoadingOutlined,
  ReloadOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import {
  Alert,
  App as AntApp,
  Button,
  Checkbox,
  DatePicker,
  Popover,
  Progress,
  Segmented,
  Select,
  Table,
  Tag,
  Tooltip,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs, { type Dayjs } from 'dayjs'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { VbsScriptIcon, WordDocIcon } from '../components/brand/BrandGraphics'
import {
  CompletenessBar,
  CompletenessIcon,
  CopyTextButton,
  EmptyState,
  LiveIndicator,
  MonoText,
  StatusTag,
} from '../components/common'
import {
  ApiError,
  UPLOAD_TRANSPORT_HINT,
  UploadTransportError,
  isUnauthorized,
  request,
  uploadWithProgress,
  type UploadProgress,
} from '../lib/api'
import {
  buildUploadForm,
  dedupeFiles,
  filesFromDrop,
  getFileKey,
  groupFilesByTopDir,
  sumFileBytes,
  type StagedFileGroup,
  type UploadMode,
} from '../lib/fileTree'
import {
  MAX_UPLOAD_BYTES,
  WARN_UPLOAD_BYTES,
  formatBytes,
  formatRelativeTime,
  formatTime,
} from '../lib/format'
import {
  fillOutputName,
  getTobWeeklyFileName,
  isFridayDate,
  resolveSystemPeriodBadge,
} from '../lib/job'
import type {
  AvailableInspectionSystem,
  LogBatch,
  LogBatchDeviceValidation,
  SystemStat,
  UploadPreview,
  User,
} from '../lib/types'
import styles from './NewTaskPage.module.css'

type WorkflowEngine = 'builtin' | 'verified'
type Stage = 'idle' | 'uploading' | 'analyzing' | 'preview' | 'submitting'
type SystemFilter = 'all' | 'with' | 'incomplete' | 'without'
type MatrixViewMode = 'card' | 'table'

type AvailableSystemOption = AvailableInspectionSystem & {
  updated_at?: string | null
  created_at?: string | null
}

type BatchDeviceDiag = LogBatchDeviceValidation & {
  device_name?: string
}

type ExtendedLogBatch = Omit<LogBatch, 'validation'> & {
  validation: {
    valid?: boolean
    status?: string
    issues?: string[]
    devices?: BatchDeviceDiag[]
  }
}

type MeInfo = Partial<User> & { auth_mode?: 'local' | 'session' }

const GROUP_PREVIEW_LIMIT = 50
const BATCH_ALLOWED_EXTS = ['.zip', '.log', '.tsv']

function getMissingCount(row: SystemStat): number {
  if (row.unconfigured_hosts) return 0
  const hostListLen = row.missing_hosts?.length ?? 0
  if (hostListLen > 0) return hostListLen
  return Math.max(0, row.missing)
}

function isSystemIncomplete(row: SystemStat): boolean {
  if (!row.has_logs || row.unconfigured_hosts) return false
  return getMissingCount(row) > 0 || row.actual < row.expected
}

function isSystemCompleteReady(row: SystemStat): boolean {
  if (!row.has_logs) return false
  if (row.unconfigured_hosts) return true
  return getMissingCount(row) === 0 && row.actual >= row.expected
}

function renderPeriodBadge(row: Pick<SystemStat, 'key' | 'monthly' | 'unconfigured_hosts'>) {
  const badge = resolveSystemPeriodBadge(row)
  const toneClass =
    badge.tone === 'violet'
      ? styles.periodViolet
      : badge.tone === 'cyan'
        ? styles.periodCyan
        : styles.periodCobalt
  return <span className={`${styles.periodBadge} ${toneClass}`}>{badge.label}</span>
}

// ================================================================ 顶部三步向导与双引擎切换舱

type WizardHeaderProps = {
  workflow: WorkflowEngine
  onWorkflowChange: (next: WorkflowEngine) => void
  engineSwitchDisabled: boolean
  availableCount: number
  stepIndex: 0 | 1 | 2
  step3Loading: boolean
  canBackToStep1: boolean
  onBackToStep1: () => void
  stepSubtitles: [string, string, string]
}

function WizardHeader({
  workflow,
  onWorkflowChange,
  engineSwitchDisabled,
  availableCount,
  stepIndex,
  step3Loading,
  canBackToStep1,
  onBackToStep1,
  stepSubtitles,
}: WizardHeaderProps) {
  const isBuiltin = workflow === 'builtin'

  const stepsMeta: { num: string; title: string; subtitle: string; idx: 0 | 1 | 2 }[] = [
    { num: '01', title: '采集包导入与校验', subtitle: stepSubtitles[0], idx: 0 },
    { num: '02', title: '系统完整度矩阵与编排', subtitle: stepSubtitles[1], idx: 1 },
    { num: '03', title: '创建任务并追踪', subtitle: stepSubtitles[2], idx: 2 },
  ]

  return (
    <section className={styles.heroShell} aria-label="巡检向导进度与双引擎切换">
      <div className={styles.heroTop}>
        <div className={styles.heroCopy}>
          <span
            className={`${styles.heroEyebrow} ${!isBuiltin ? styles.heroEyebrowCyan : ''}`}
          >
            {isBuiltin ? (
              <>
                <ClusterOutlined /> TELECOM SMART DISPATCH · 10 CORE SYSTEMS
              </>
            ) : (
              <>
                <SafetyCertificateOutlined /> MANIFEST-LOCKED STRICT ENGINE
              </>
            )}
          </span>
          <h1 className={styles.heroTitle}>新建巡检向导</h1>
          <p className={styles.heroSubtitle}>
            {isBuiltin
              ? '导入 SecureCRT 采集压缩包或完整日志目录，自动识别 10 大内置网元系统、交叉预检实到与缺失主机，按需勾选并一键产出标准 Word 报告。'
              : '基于已发布的动态巡检系统锁定版本与 .vbs 执行清单，逐设备、逐 CLI 命令严格核验完整性后生成零偏差巡检报告。'}
          </p>
        </div>

        <div className={styles.engineSwitcher} role="tablist" aria-label="巡检引擎模式切换">
          <button
            type="button"
            role="tab"
            aria-selected={isBuiltin}
            disabled={engineSwitchDisabled}
            className={`${styles.engineCard} ${isBuiltin ? styles.engineCardActiveCobalt : ''}`}
            onClick={() => onWorkflowChange('builtin')}
          >
            <span className={`${styles.engineIcon} ${isBuiltin ? styles.engineIconCobalt : ''}`}>
              <ClusterOutlined />
            </span>
            <span className={styles.engineBody}>
              <span className={styles.engineTitleRow}>
                <span className={styles.engineName}>内置系统智能巡检</span>
                <span
                  className={`${styles.engineBadge} ${isBuiltin ? styles.engineBadgeCobalt : ''}`}
                >
                  10 系统
                </span>
              </span>
              <span className={styles.engineDesc}>ZIP / 目录智能归类 · 容错按需编排</span>
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={!isBuiltin}
            disabled={engineSwitchDisabled}
            className={`${styles.engineCard} ${!isBuiltin ? styles.engineCardActiveCyan : ''}`}
            onClick={() => onWorkflowChange('verified')}
          >
            <span className={`${styles.engineIcon} ${!isBuiltin ? styles.engineIconCyan : ''}`}>
              <SafetyCertificateOutlined />
            </span>
            <span className={styles.engineBody}>
              <span className={styles.engineTitleRow}>
                <span className={styles.engineName}>动态系统严格批次</span>
                <span
                  className={`${styles.engineBadge} ${!isBuiltin ? styles.engineBadgeCyan : ''}`}
                >
                  {availableCount} 已发布
                </span>
              </span>
              <span className={styles.engineDesc}>模板驱动锁版本 · 清单级阻断校验</span>
            </span>
          </button>
        </div>
      </div>

      <div className={styles.stepperTrack} role="list" aria-label="三步巡检流程导引">
        {stepsMeta.map((step) => {
          const isCurrent = stepIndex === step.idx
          const isDone = stepIndex > step.idx
          const clickable = step.idx === 0 && canBackToStep1

          const nodeClass = [
            styles.stepNode,
            clickable ? styles.stepNodeClickable : '',
            isCurrent ? (isBuiltin ? styles.stepNodeActive : styles.stepNodeActiveCyan) : '',
            isDone ? styles.stepNodeDone : '',
          ]
            .filter(Boolean)
            .join(' ')

          const badgeClass = [
            styles.stepBadge,
            isCurrent ? (isBuiltin ? styles.stepBadgeActive : styles.stepBadgeActiveCyan) : '',
            isDone ? styles.stepBadgeDone : '',
          ]
            .filter(Boolean)
            .join(' ')

          const badgeContent =
            step.idx === 2 && step3Loading ? (
              <LoadingOutlined />
            ) : isDone ? (
              <CheckOutlined />
            ) : (
              step.num
            )

          const inner = (
            <>
              <span className={badgeClass}>{badgeContent}</span>
              <span className={styles.stepText}>
                <span className={styles.stepTitleRow}>
                  <span
                    className={`${styles.stepTitle} ${isCurrent || isDone ? styles.stepTitleActive : ''}`}
                  >
                    {step.title}
                  </span>
                  {clickable && <span className={styles.stepBackHint}>点击重选</span>}
                </span>
                <span className={styles.stepSub} title={step.subtitle}>
                  {step.subtitle}
                </span>
              </span>
            </>
          )

          if (clickable) {
            return (
              <button
                key={step.num}
                type="button"
                role="listitem"
                className={nodeClass}
                onClick={onBackToStep1}
                title="返回第一步重新选择或增减采集文件"
              >
                {inner}
              </button>
            )
          }

          return (
            <div
              key={step.num}
              role="listitem"
              aria-current={isCurrent ? 'step' : undefined}
              className={nodeClass}
            >
              {inner}
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ================================================================ 引擎一 · Step 1：采集包导入工作台

type BuiltinUploadStepProps = {
  mode: UploadMode
  onModeChange: (next: UploadMode) => void
  files: File[]
  onAddFiles: (picked: File[]) => void
  onRemoveFile: (entryKey: string) => void
  onRemoveGroup: (group: StagedFileGroup) => void
  onClearFiles: () => void
  stage: Stage
  progress: UploadProgress | null
  onStartUpload: () => void
  onAbortUpload: () => void
  onDropError: (msg: string) => void
}

function BuiltinUploadStep({
  mode,
  onModeChange,
  files,
  onAddFiles,
  onRemoveFile,
  onRemoveGroup,
  onClearFiles,
  stage,
  progress,
  onStartUpload,
  onAbortUpload,
  onDropError,
}: BuiltinUploadStepProps) {
  const [dragging, setDragging] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [expandedLargeGroups, setExpandedLargeGroups] = useState<Set<string>>(() => new Set())

  const filesRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)

  const busy = stage === 'uploading' || stage === 'analyzing'
  const activeInputRef = mode === 'zip' ? filesRef : folderRef

  const totalBytes = useMemo(() => sumFileBytes(files), [files])
  const groups = useMemo(() => groupFilesByTopDir(files), [files])

  const isOverLimit = totalBytes > MAX_UPLOAD_BYTES
  const isWarnLimit = !isOverLimit && totalBytes >= WARN_UPLOAD_BYTES
  const quotaRatio = Math.min(100, (totalBytes / MAX_UPLOAD_BYTES) * 100)

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? [])
    // 立即清空 input value，根除删除后再次选择同名文件不触发 onChange 的顽疾
    event.target.value = ''
    if (picked.length === 0) return
    onAddFiles(picked)
  }

  const handleDrop = async (event: React.DragEvent<HTMLButtonElement>) => {
    event.preventDefault()
    setDragging(false)
    const dropped = await filesFromDrop(event.dataTransfer, mode)
    if (dropped.length === 0) {
      onDropError(mode === 'zip' ? '未检测到可上传的采集文件' : '请拖入日志目录或目录中的日志文件')
      return
    }
    onAddFiles(dropped)
  }

  const toggleGroupCollapse = (groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }

  const expandAllInGroup = (groupKey: string) => {
    setExpandedLargeGroups((prev) => {
      const next = new Set(prev)
      next.add(groupKey)
      return next
    })
  }

  const handleClearAll = () => {
    setCollapsedGroups(new Set())
    setExpandedLargeGroups(new Set())
    onClearFiles()
  }

  const loadedBytes = progress?.loaded ?? 0
  const expectedTotal = progress?.total && progress.total > 0 ? progress.total : totalBytes
  const percent = stage === 'analyzing' ? 100 : (progress?.percent ?? 0)

  const quotaBoxClass = [
    styles.quotaBox,
    isWarnLimit ? styles.quotaBoxWarn : '',
    isOverLimit ? styles.quotaBoxError : '',
  ]
    .filter(Boolean)
    .join(' ')

  const quotaBytesClass = [
    styles.quotaBytes,
    isWarnLimit ? styles.quotaBytesWarn : '',
    isOverLimit ? styles.quotaBytesError : '',
  ]
    .filter(Boolean)
    .join(' ')

  const quotaFillClass = [
    styles.quotaFill,
    files.length > 0 && !isWarnLimit && !isOverLimit ? styles.quotaFillOk : '',
    isWarnLimit ? styles.quotaFillWarn : '',
    isOverLimit ? styles.quotaFillError : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={styles.workbenchGrid}>
      <div className={styles.mainCol}>
        <section className={styles.surfacePanel}>
          <div className={styles.panelHeader}>
            <div className={styles.panelTitleGroup}>
              <h2 className={styles.panelTitle}>
                <CloudUploadOutlined /> 交互式采集包导入舱
              </h2>
              <p className={styles.panelSubtitle}>
                支持单次或分次增量拖入文件，平台将自动去重并按顶层目录归档预检
              </p>
            </div>
            {files.length > 0 && (
              <Tag color="processing" variant="filled">
                已暂存 {files.length} 项 · 可继续追加
              </Tag>
            )}
          </div>

          <div className={styles.modeSwitchGrid} role="radiogroup" aria-label="文件导入方式">
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'zip'}
              disabled={busy}
              className={`${styles.modeCard} ${mode === 'zip' ? styles.modeCardActive : ''}`}
              onClick={() => onModeChange('zip')}
            >
              <span className={`${styles.modeIcon} ${mode === 'zip' ? styles.modeIconActive : ''}`}>
                <FileZipOutlined />
              </span>
              <span className={styles.modeCopy}>
                <span className={styles.modeTitle}>ZIP 压缩包 / 多日志文件</span>
                <span className={styles.modeHint}>支持 .zip 整包或多个散落 .log 混合投递</span>
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={mode === 'folder'}
              disabled={busy}
              className={`${styles.modeCard} ${mode === 'folder' ? styles.modeCardActive : ''}`}
              onClick={() => onModeChange('folder')}
            >
              <span
                className={`${styles.modeIcon} ${mode === 'folder' ? styles.modeIconActive : ''}`}
              >
                <FolderOpenOutlined />
              </span>
              <span className={styles.modeCopy}>
                <span className={styles.modeTitle}>完整日志目录（保留层级）</span>
                <span className={styles.modeHint}>直接选取日期总目录，自动递归保留系统子目录</span>
              </span>
            </button>
          </div>

          <input
            ref={filesRef}
            type="file"
            multiple
            accept=".zip,.log,application/zip,application/x-zip-compressed"
            onChange={handleInputChange}
            className={styles.hiddenInput}
          />
          <input
            ref={folderRef}
            type="file"
            multiple
            onChange={handleInputChange}
            className={styles.hiddenInput}
            {...({ webkitdirectory: 'true', directory: 'true' } as Record<string, string>)}
          />

          {busy ? (
            <div
              className={`${styles.telemetryPod} ${
                stage === 'analyzing' ? styles.telemetryPodAnalyzing : ''
              }`}
              role="status"
              aria-live="polite"
            >
              <div className={styles.telemetryTopRow}>
                {stage === 'analyzing' ? (
                  <LiveIndicator active label="拓扑预匹配脉冲运行中" />
                ) : (
                  <Tag color="processing" variant="filled">
                    正在高速传输 {files.length} 个采集文件
                  </Tag>
                )}
                <span
                  className={`${styles.telemetryReadout} ${
                    stage === 'analyzing' ? styles.telemetryPercentCyan : styles.telemetryPercent
                  }`}
                >
                  {stage === 'analyzing'
                    ? `${formatBytes(expectedTotal)} / ${formatBytes(expectedTotal)} (100%)`
                    : `${formatBytes(loadedBytes)} / ${formatBytes(expectedTotal)} (${percent}%)`}
                </span>
              </div>

              <Progress
                percent={percent}
                status="active"
                showInfo={false}
                strokeColor={
                  stage === 'analyzing' ? 'var(--app-accent-cyan)' : 'var(--app-primary)'
                }
              />

              <div className={styles.telemetryFooter}>
                <div>
                  <div className={styles.telemetryStatusCopy}>
                    {stage === 'analyzing'
                      ? '已上传完毕，服务端正在解压与预匹配设备拓扑…'
                      : '正在通过流式通道上传采集包至暂存沙箱…'}
                  </div>
                  <div className={styles.telemetrySubCopy}>
                    {stage === 'analyzing'
                      ? '正在扫描各系统目录、提取 CLI 提示符与管理 IP 交叉核对实到及缺失主机'
                      : '上传达 100% 后将自动进入服务端解压与 10 大系统完整度扫描阶段'}
                  </div>
                </div>
                <Button size="small" onClick={onAbortUpload}>
                  取消上传
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className={`${styles.dropzoneWell} ${dragging ? styles.dropzoneWellActive : ''}`}
              onClick={() => activeInputRef.current?.click()}
              onDragEnter={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragOver={(e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDragging(false)
                }
              }}
              onDrop={(e) => void handleDrop(e)}
            >
              <span className={styles.dropzoneOrb}>
                {mode === 'zip' ? <FileZipOutlined /> : <FolderOpenOutlined />}
              </span>
              <span className={styles.dropzoneMainTitle}>
                {mode === 'zip'
                  ? '拖拽 ZIP 压缩包或 .log 日志至此，或点击浏览文件'
                  : '拖拽整个日期日志目录至此，或点击选择文件夹'}
              </span>
              <span className={styles.dropzoneSubHint}>
                {mode === 'zip'
                  ? '支持将全网采集 ZIP 包与补充单机 .log 文件一并投入，系统将自动解压并归入对应网元目录'
                  : '浏览器将完整读取所选目录下的全部层级子文件夹（自动突破单批 100 文件读取限制）'}
              </span>
              <span className={styles.dropzonePills}>
                <span className={styles.specBadge}>
                  格式支持 <span className={styles.specBadgeMono}>.zip / .log</span>
                </span>
                <span className={styles.specBadge}>
                  单次限额 <span className={styles.specBadgeMono}>200 MB</span>
                </span>
                <span className={styles.specBadge}>
                  智能归类{' '}
                  <span className={styles.specBadgeMono}>
                    TOC / GPRS / 5GTob月巡检 / NetMgmt1~3 / Config_*
                  </span>
                </span>
              </span>
            </button>
          )}
        </section>
      </div>

      <aside className={styles.sideCol}>
        <section className={styles.surfacePanel} aria-label="待传文件清单舱">
          <div className={styles.panelHeader}>
            <div className={styles.panelTitleGroup}>
              <h2 className={styles.panelTitle}>待传文件清单</h2>
              <p className={styles.panelSubtitle}>按顶层目录聚合预览与容量阈值监控</p>
            </div>
            {files.length > 0 && (
              <Button
                type="text"
                size="small"
                danger
                icon={<ClearOutlined />}
                disabled={busy}
                onClick={handleClearAll}
              >
                清空全部
              </Button>
            )}
          </div>

          <div className={quotaBoxClass}>
            <div className={styles.quotaHeader}>
              <span className={styles.quotaCount}>共 {files.length} 个待传文件</span>
              <span className={quotaBytesClass}>
                {formatBytes(totalBytes)} / {formatBytes(MAX_UPLOAD_BYTES, 0)}
              </span>
            </div>
            <div className={styles.quotaTrack} aria-hidden="true">
              <div className={quotaFillClass} style={{ width: `${quotaRatio}%` }} />
            </div>
            <span
              className={
                isOverLimit
                  ? `${styles.quotaHint} ${styles.quotaHintError}`
                  : isWarnLimit
                    ? `${styles.quotaHint} ${styles.quotaHintWarn}`
                    : styles.quotaHint
              }
            >
              {isOverLimit
                ? '已超出单次 200 MB 上传上限，请移除部分文件或拆分为多次任务'
                : isWarnLimit
                  ? '容量已超 160 MB 预警线，接近单次 200 MB 限额'
                  : files.length === 0
                    ? '单次上传容量上限 200 MB'
                    : '容量处于健康区间，可直接上传扫描'}
            </span>
          </div>

          {isOverLimit && (
            <Alert
              type="error"
              showIcon
              title="待传总容量超出 200 MB 限制"
              description={`当前已选 ${formatBytes(totalBytes)}，请移除多余压缩包或子目录后再发起扫描。`}
            />
          )}

          {groups.length === 0 ? (
            <EmptyState
              title="尚未添加采集文件"
              description="从左侧拖入或选择 ZIP 采集包、散落日志或整个日志目录"
            />
          ) : (
            <div className={styles.groupList}>
              {groups.map((group) => {
                const isCollapsed = collapsedGroups.has(group.groupKey)
                const showAll = expandedLargeGroups.has(group.groupKey)
                const visibleEntries = showAll
                  ? group.files
                  : group.files.slice(0, GROUP_PREVIEW_LIMIT)
                const hiddenCount = group.files.length - visibleEntries.length

                return (
                  <div key={group.groupKey} className={styles.dirGroup}>
                    <div className={styles.dirGroupHeader}>
                      <button
                        type="button"
                        className={styles.dirToggleBtn}
                        onClick={() => toggleGroupCollapse(group.groupKey)}
                        aria-expanded={!isCollapsed}
                      >
                        <span className={styles.dirCaret}>
                          {isCollapsed ? <CaretRightOutlined /> : <CaretDownOutlined />}
                        </span>
                        <span className={styles.dirFolderIcon}>
                          {group.isRoot ? <FileTextOutlined /> : <FolderOpenOutlined />}
                        </span>
                        <span className={styles.dirName} title={group.label}>
                          {group.label}
                        </span>
                      </button>

                      <span className={styles.dirMeta}>
                        <span className={styles.dirMetaText}>
                          {group.fileCount} 项 · {formatBytes(group.totalBytes)}
                        </span>
                        <Tooltip title={`移除「${group.label}」整组文件`}>
                          <Button
                            type="text"
                            size="small"
                            danger
                            disabled={busy}
                            icon={<DeleteOutlined />}
                            aria-label={`移除目录组 ${group.label}`}
                            onClick={() => onRemoveGroup(group)}
                          />
                        </Tooltip>
                      </span>
                    </div>

                    {!isCollapsed && (
                      <div className={styles.dirFilesBody}>
                        {visibleEntries.map((entry) => (
                          <div key={entry.key} className={styles.fileRow}>
                            <div className={styles.filePathWrap}>
                              <MonoText ellipsis title={entry.relativePath}>
                                {entry.subPath}
                              </MonoText>
                            </div>
                            <span className={styles.fileRowRight}>
                              <span className={styles.fileSize}>
                                {formatBytes(entry.file.size)}
                              </span>
                              <Button
                                type="text"
                                size="small"
                                disabled={busy}
                                icon={<DeleteOutlined />}
                                aria-label={`移除文件 ${entry.relativePath}`}
                                onClick={() => onRemoveFile(entry.key)}
                              />
                            </span>
                          </div>
                        ))}
                        {hiddenCount > 0 && (
                          <button
                            type="button"
                            className={styles.moreFilesBtn}
                            onClick={() => expandAllInGroup(group.groupKey)}
                          >
                            展开该组剩余 {hiddenCount} 个文件…
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          <Button
            type="primary"
            size="large"
            block
            icon={<RocketOutlined />}
            loading={busy}
            disabled={files.length === 0 || isOverLimit || busy}
            onClick={onStartUpload}
          >
            上传并智能扫描设备
          </Button>
        </section>
      </aside>
    </div>
  )
}

// ================================================================ 引擎一 · Step 2：系统完整度矩阵与编排台

type SystemReadinessCardProps = {
  row: SystemStat
  selected: boolean
  dateText: string
  expandedMissing: boolean
  onToggleSelect: (key: string) => void
  onToggleExpandMissing: (key: string) => void
}

function SystemReadinessCard({
  row,
  selected,
  dateText,
  expandedMissing,
  onToggleSelect,
  onToggleExpandMissing,
}: SystemReadinessCardProps) {
  const missingHosts = row.missing_hosts ?? []
  const missingCount = getMissingCount(row)
  const incomplete = isSystemIncomplete(row)
  const outputFileName = fillOutputName(row.output_name_template, dateText)
  const weeklyFileName = getTobWeeklyFileName(row.key, dateText, row.monthly)

  const cardClass = [
    styles.sysCard,
    row.has_logs ? styles.sysCardInteractive : styles.sysCardDisabled,
    selected ? (row.monthly ? styles.sysCardSelectedViolet : styles.sysCardSelected) : '',
  ]
    .filter(Boolean)
    .join(' ')

  const handleCardClick = () => {
    if (!row.has_logs) return
    onToggleSelect(row.key)
  }

  return (
    <div
      className={cardClass}
      onClick={handleCardClick}
      role="checkbox"
      aria-checked={selected}
      aria-disabled={!row.has_logs}
      tabIndex={row.has_logs ? 0 : -1}
      title={row.has_logs ? undefined : '未检测到该系统日志，无法勾选生成空报告'}
      onKeyDown={(e) => {
        if (!row.has_logs) return
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          onToggleSelect(row.key)
        }
      }}
    >
      <div className={styles.sysCardTop}>
        <div className={styles.sysCardIdentity}>
          <Checkbox
            checked={selected}
            disabled={!row.has_logs}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleSelect(row.key)}
          />
          <div className={styles.sysCardNames}>
            <span className={styles.sysDisplayName}>
              <CompletenessIcon
                actual={row.actual}
                expected={row.expected}
                hasLogs={row.has_logs}
                unconfigured={row.unconfigured_hosts}
                missing={missingCount}
              />
              <span>{row.display_name}</span>
            </span>
            <span className={styles.sysKeyMono}>{row.key}</span>
          </div>
        </div>
        {renderPeriodBadge(row)}
      </div>

      {row.unconfigured_hosts ? (
        <div
          className={`${styles.sysCardMeterBox} ${
            row.has_logs ? styles.sysCardMeterCyan : ''
          }`}
        >
          <div className={styles.unconfiguredBanner}>
            <div className={styles.unconfiguredTitle}>
              <span>
                实到 <span className={styles.unconfiguredCount}>{row.actual}</span> 份日志 ·
                无固定主机清单
              </span>
              <span className={row.has_logs ? styles.stateLabelOk : styles.stateLabelMuted}>
                {row.has_logs ? '按实到生成' : '无日志'}
              </span>
            </div>
            <Progress
              percent={row.has_logs ? 100 : 0}
              size={['100%', 5]}
              showInfo={false}
              strokeColor="var(--app-accent-cyan)"
            />
            <span className={styles.unconfiguredHint}>
              {row.has_logs
                ? '网管动态池系统，将自动汇总全部实到日志文件写入报告'
                : '本次采集包未包含该网管目录日志'}
            </span>
          </div>
        </div>
      ) : (
        <div className={styles.sysCardMeterBox}>
          <CompletenessBar
            actual={row.actual}
            expected={row.expected}
            hasLogs={row.has_logs}
            monthly={row.monthly}
            missing={missingCount}
            width={168}
          />
          {!row.has_logs ? (
            <span className={styles.stateLabelMuted}>未检测到日志</span>
          ) : incomplete ? (
            <span className={styles.stateLabelWarn}>缺失 {missingCount} 台</span>
          ) : (
            <span className={styles.stateLabelOk}>完整就绪</span>
          )}
        </div>
      )}

      {missingHosts.length > 0 && (
        <div className={styles.missingAlertBox} onClick={(e) => e.stopPropagation()}>
          <div className={styles.missingAlertHeader}>
            <span className={styles.missingAlertTitle}>
              <ExclamationCircleFilled /> 缺失 {missingHosts.length} 台设备警示
            </span>
            <span className={styles.missingAlertActions}>
              <CopyTextButton
                text={missingHosts.join('\n')}
                label="复制名单"
                tooltip="一键复制全部缺失主机名"
              />
              <button
                type="button"
                className={styles.expandToggleBtn}
                onClick={() => onToggleExpandMissing(row.key)}
              >
                {expandedMissing ? (
                  <>
                    收起 <CaretDownOutlined />
                  </>
                ) : (
                  <>
                    展开主机 ({missingHosts.length}) <CaretRightOutlined />
                  </>
                )}
              </button>
            </span>
          </div>

          {expandedMissing && (
            <div className={styles.hostChipGrid}>
              {missingHosts.map((host) => (
                <span key={host} className={styles.hostChip}>
                  {host}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className={styles.sysCardFooterStack}>
        <div className={styles.sysCardFooter}>
          <WordDocIcon size={16} monthly={row.monthly} />
          <MonoText ellipsis title={outputFileName}>
            {outputFileName}
          </MonoText>
        </div>
        {weeklyFileName && (
          <div className={styles.sysCardFooterWeekly}>
            <WordDocIcon size={16} />
            <MonoText ellipsis title={weeklyFileName}>
              {weeklyFileName}
            </MonoText>
            <Tag color="geekblue" variant="filled">
              周巡检
            </Tag>
          </div>
        )}
      </div>
    </div>
  )
}

type BuiltinPreviewStepProps = {
  preview: UploadPreview
  selected: string[]
  onSelectedChange: (next: string[]) => void
  reportDate: Dayjs | null
  onReportDateChange: (next: Dayjs | null) => void
  submitting: boolean
  onResetToIdle: () => void
  onSubmit: () => void
}

function BuiltinPreviewStep({
  preview,
  selected,
  onSelectedChange,
  reportDate,
  onReportDateChange,
  submitting,
  onResetToIdle,
  onSubmit,
}: BuiltinPreviewStepProps) {
  const [viewMode, setViewMode] = useState<MatrixViewMode>('table')
  const [filter, setFilter] = useState<SystemFilter>('all')
  const [expandedMissingKeys, setExpandedMissingKeys] = useState<Set<string>>(() => new Set())

  const withLogsSystems = useMemo(
    () => preview.systems.filter((s) => s.has_logs),
    [preview.systems],
  )
  const incompleteSystems = useMemo(
    () => preview.systems.filter((s) => isSystemIncomplete(s)),
    [preview.systems],
  )
  const withoutLogsSystems = useMemo(
    () => preview.systems.filter((s) => !s.has_logs),
    [preview.systems],
  )
  const completeSystems = useMemo(
    () => preview.systems.filter((s) => isSystemCompleteReady(s)),
    [preview.systems],
  )

  const visibleSystems = useMemo(() => {
    if (filter === 'with') return withLogsSystems
    if (filter === 'incomplete') return incompleteSystems
    if (filter === 'without') return withoutLogsSystems
    return preview.systems
  }, [preview.systems, filter, withLogsSystems, incompleteSystems, withoutLogsSystems])

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const selectedStats = useMemo(
    () => preview.systems.filter((s) => selectedSet.has(s.key)),
    [preview.systems, selectedSet],
  )
  const selectedDevices = useMemo(
    () => selectedStats.reduce((sum, s) => sum + s.actual, 0),
    [selectedStats],
  )
  const selectedIncompleteCount = useMemo(
    () => selectedStats.filter((s) => isSystemIncomplete(s)).length,
    [selectedStats],
  )

  const dateText = reportDate?.format('YYYY-MM-DD') ?? preview.suggested_report_date
  const fridayActive = isFridayDate(dateText)
  const plannedOutputs = useMemo(() => {
    const items: {
      key: string
      name: string
      actual: number
      monthly?: boolean
      weekly?: boolean
    }[] = []
    for (const sys of selectedStats) {
      items.push({
        key: `${sys.key}:primary`,
        name: fillOutputName(sys.output_name_template, dateText),
        actual: sys.actual,
        monthly: sys.monthly,
      })
      const weeklyName = getTobWeeklyFileName(sys.key, dateText, sys.monthly)
      if (weeklyName) {
        items.push({
          key: `${sys.key}:weekly`,
          name: weeklyName,
          actual: sys.actual,
          weekly: true,
        })
      }
    }
    return items
  }, [selectedStats, dateText])
  const plannedDocCount = plannedOutputs.length
  const hasSelectedTobWeekly = useMemo(
    () => plannedOutputs.some((item) => item.weekly),
    [plannedOutputs],
  )
  const suggestedDay = dayjs(preview.suggested_report_date)
  const yesterday = dayjs().subtract(1, 'day')
  const today = dayjs()

  const toggleSelectKey = (key: string) => {
    if (selectedSet.has(key)) {
      onSelectedChange(selected.filter((item) => item !== key))
    } else {
      onSelectedChange([...selected, key])
    }
  }

  const toggleExpandMissing = (key: string) => {
    setExpandedMissingKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const columns: ColumnsType<SystemStat> = [
    {
      title: '系统与周期',
      dataIndex: 'display_name',
      width: 270,
      render: (name: string, row) => (
        <div className={styles.sysCardIdentity}>
          <CompletenessIcon
            actual={row.actual}
            expected={row.expected}
            hasLogs={row.has_logs}
            unconfigured={row.unconfigured_hosts}
            missing={getMissingCount(row)}
          />
          <div className={styles.sysCardNames}>
            <span className={styles.sysDisplayName}>
              <span>{name}</span>
              {renderPeriodBadge(row)}
            </span>
            <span className={styles.sysKeyMono}>{row.key}</span>
          </div>
        </div>
      ),
    },
    {
      title: '设备完整度',
      key: 'completeness',
      width: 220,
      render: (_: unknown, row) => (
        <CompletenessBar
          actual={row.actual}
          expected={row.expected}
          hasLogs={row.has_logs}
          unconfigured={row.unconfigured_hosts}
          monthly={row.monthly}
          missing={getMissingCount(row)}
          width={176}
        />
      ),
    },
    {
      title: '诊断状态',
      key: 'diagnosis',
      width: 180,
      render: (_: unknown, row) => {
        if (!row.has_logs) {
          return <span className={styles.stateLabelMuted}>无日志</span>
        }
        if (row.unconfigured_hosts) {
          return <Tag color="cyan" variant="filled">实到 {row.actual} 份</Tag>
        }
        const missingHosts = row.missing_hosts ?? []
        const missingCount = getMissingCount(row)
        if (missingHosts.length > 0) {
          const isExpanded = expandedMissingKeys.has(row.key)
          return (
            <Popover
              trigger="hover"
              content={
                <div className={styles.popoverMissingWrap}>
                  <div className={styles.popoverHeader}>
                    <span>{row.display_name} · 缺失主机明细</span>
                    <CopyTextButton text={missingHosts.join('\n')} label="复制全部" />
                  </div>
                  <div className={styles.hostChipGrid}>
                    {missingHosts.map((host) => (
                      <span key={host} className={styles.hostChip}>
                        {host}
                      </span>
                    ))}
                  </div>
                </div>
              }
            >
              <button
                type="button"
                className={`${styles.missingTriggerBtn} ${
                  isExpanded ? styles.missingTriggerBtnActive : ''
                }`}
                aria-expanded={isExpanded}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleExpandMissing(row.key)
                }}
              >
                <ExclamationCircleFilled />
                <span>
                  缺 {missingHosts.length} 台 · {isExpanded ? '收起' : '查看'}
                </span>
                <span className={styles.missingTriggerCaret}>
                  {isExpanded ? <CaretDownOutlined /> : <CaretRightOutlined />}
                </span>
              </button>
            </Popover>
          )
        }
        if (missingCount > 0 || row.actual < row.expected) {
          return <Tag color="warning" variant="filled">缺 {missingCount} 台</Tag>
        }
        return <Tag color="success" variant="filled">完整就绪</Tag>
      },
    },
    {
      title: '预计产出 Word 报告',
      key: 'output',
      render: (_: unknown, row) => {
        const outName = fillOutputName(row.output_name_template, dateText)
        const weeklyName = getTobWeeklyFileName(row.key, dateText, row.monthly)
        return (
          <div className={styles.outputCellStack}>
            <div className={styles.sysCardIdentity}>
              <WordDocIcon size={18} monthly={row.monthly} />
              <MonoText ellipsis title={outName}>
                {outName}
              </MonoText>
            </div>
            {weeklyName && (
              <div className={styles.sysCardIdentity}>
                <WordDocIcon size={18} />
                <MonoText ellipsis title={weeklyName}>
                  {weeklyName}
                </MonoText>
                <Tag color="geekblue" variant="filled">
                  周巡检
                </Tag>
              </div>
            )}
          </div>
        )
      },
    },
  ]

  const docxPopoverContent = (
    <div className={styles.docxPopoverWrap}>
      <div className={styles.popoverHeader}>
        <span>预计产出 Word 报告（{plannedDocCount} 份）</span>
        <MonoText>{dateText}</MonoText>
      </div>
      {plannedOutputs.length === 0 ? (
        <EmptyState title="尚未勾选巡检系统" description="请在下方列表中勾选至少 1 个有日志的系统" />
      ) : (
        <div className={styles.docxPreviewList}>
          {plannedOutputs.map((item) => (
            <div key={item.key} className={styles.docxPreviewItem}>
              <WordDocIcon size={20} monthly={item.monthly} />
              <div className={styles.docxPreviewName}>
                <MonoText ellipsis title={item.name}>
                  {item.name}
                </MonoText>
              </div>
              {item.weekly && (
                <Tag color="geekblue" variant="filled">
                  周巡检
                </Tag>
              )}
              <span className={styles.docxPreviewMeta}>{item.actual} 台</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )

  return (
    <div className={styles.previewStack}>
      <section className={styles.scanBanner} aria-label="扫描遥测汇总横幅">
        <div className={styles.scanMetrics}>
          <span className={styles.scanMetricItem}>
            <span>日志根目录</span>
            <span className={styles.scanRootPill}>{preview.log_root_label}</span>
          </span>
          <span className={styles.scanDivider} aria-hidden="true" />
          <span className={styles.scanMetricItem}>
            <span>命中系统</span>
            <span className={styles.scanMetricValue}>
              {withLogsSystems.length} / {preview.systems.length}
            </span>
          </span>
          <span className={styles.scanDivider} aria-hidden="true" />
          <span className={styles.scanMetricItem}>
            <span>实到设备日志</span>
            <span className={styles.scanMetricValue}>{preview.log_file_count}</span>
            <span>份</span>
          </span>
          {incompleteSystems.length > 0 ? (
            <Tag color="warning" variant="filled" icon={<ExclamationCircleFilled />}>
              {incompleteSystems.length} 个系统存在缺漏主机
            </Tag>
          ) : withLogsSystems.length > 0 ? (
            <Tag color="success" variant="filled" icon={<CheckCircleFilled />}>
              已命中系统设备全部齐全
            </Tag>
          ) : null}
          {withoutLogsSystems.length > 0 && (
            <Tag variant="filled">{withoutLogsSystems.length} 个系统本次无日志</Tag>
          )}
        </div>

        <Button icon={<ReloadOutlined />} disabled={submitting} onClick={onResetToIdle}>
          重新选择采集包
        </Button>
      </section>

      {!preview.detected && (
        <Alert
          type="warning"
          showIcon
          title="未能识别出标准系统子目录结构"
          description="当前已按上传根目录回退统计设备日志，请核对下方各系统实到台数是否符合预期；如需重新整理目录可点击右上角「重新选择采集包」。"
        />
      )}

      <section className={styles.orchestratorBar} aria-label="报告日期与生成编排控制条">
        <div className={styles.orchestratorDateGroup}>
          <span className={styles.fieldLabel}>报告归档日期</span>
          <DatePicker
            className={styles.datePickerCompact}
            value={reportDate}
            onChange={onReportDateChange}
            allowClear={false}
            format="YYYY-MM-DD"
            suffixIcon={<CalendarOutlined />}
            disabledDate={(d) => d.isAfter(dayjs(), 'day')}
          />
          <div className={styles.datePills}>
            <button
              type="button"
              className={`${styles.datePill} ${
                reportDate && reportDate.isSame(suggestedDay, 'day') ? styles.datePillActive : ''
              }`}
              onClick={() => onReportDateChange(suggestedDay)}
            >
              日志推断日 ({suggestedDay.format('MM-DD')})
            </button>
            <button
              type="button"
              className={`${styles.datePill} ${
                reportDate && reportDate.isSame(yesterday, 'day') ? styles.datePillActive : ''
              }`}
              onClick={() => onReportDateChange(yesterday)}
            >
              昨天
            </button>
            <button
              type="button"
              className={`${styles.datePill} ${
                reportDate && reportDate.isSame(today, 'day') ? styles.datePillActive : ''
              }`}
              onClick={() => onReportDateChange(today)}
            >
              今天
            </button>
          </div>
          {fridayActive && (
            <Tooltip title="所选报告日为周五：TOB 将同时生成周五日巡检报告与本周一至周五的周巡检报告，收件人白名单与 TOB 一致。">
              <Tag color="geekblue" variant="filled">
                周五 · TOB 附带周巡检
              </Tag>
            </Tooltip>
          )}
        </div>

        <div className={styles.orchestratorActionGroup}>
          <div className={styles.orchestratorSummary}>
            <span className={styles.scanMetricItem}>
              <span>已选</span>
              <span className={styles.scanMetricValue}>
                {selectedStats.length} / {preview.systems.length}
              </span>
              <span>系统</span>
            </span>
            <span className={styles.scanDivider} aria-hidden="true" />
            <span className={styles.scanMetricItem}>
              <span>覆盖</span>
              <span className={styles.scanMetricValue}>{selectedDevices}</span>
              <span>台设备</span>
            </span>
            {selectedIncompleteCount > 0 && (
              <Tooltip title="缺失主机的巡检表格将保留空白，其余实到网元按日志正常回填产出。">
                <Tag color="warning" variant="filled" icon={<ExclamationCircleFilled />}>
                  含 {selectedIncompleteCount} 个缺漏系统
                </Tag>
              </Tooltip>
            )}
          </div>

          <Popover trigger="click" placement="bottomRight" content={docxPopoverContent}>
            <Button icon={<FileTextOutlined />} disabled={selectedStats.length === 0}>
              产出清单 ({plannedDocCount})
            </Button>
          </Popover>

          <Button
            type="primary"
            icon={<RocketOutlined />}
            loading={submitting}
            disabled={selectedStats.length === 0 || !reportDate}
            onClick={onSubmit}
          >
            开始生成 {plannedDocCount} 份报告
          </Button>
        </div>
      </section>

      <section className={styles.surfacePanel} aria-label="系统完整度矩阵">
        <div className={styles.matrixToolbar}>
          <div className={styles.toolbarLeft}>
            <Segmented
              value={viewMode}
              onChange={(val) => setViewMode(val as MatrixViewMode)}
              options={[
                { label: '紧凑表格', value: 'table', icon: <BarsOutlined /> },
                { label: '卡片矩阵', value: 'card', icon: <AppstoreOutlined /> },
              ]}
            />
            <Segmented
              value={filter}
              onChange={(val) => setFilter(val as SystemFilter)}
              options={[
                { label: `全部 ${preview.systems.length}`, value: 'all' },
                { label: `有日志 ${withLogsSystems.length}`, value: 'with' },
                { label: `存在缺漏 ${incompleteSystems.length}`, value: 'incomplete' },
                { label: `无日志 ${withoutLogsSystems.length}`, value: 'without' },
              ]}
            />
          </div>

          <div className={styles.toolbarRight}>
            <Button
              size="small"
              type="text"
              onClick={() => onSelectedChange(withLogsSystems.map((s) => s.key))}
            >
              全选有日志
            </Button>
            <Button
              size="small"
              type="text"
              onClick={() => onSelectedChange(completeSystems.map((s) => s.key))}
            >
              仅选完整就绪
            </Button>
            <Button size="small" type="text" onClick={() => onSelectedChange([])}>
              清空选择
            </Button>
          </div>
        </div>

        {visibleSystems.length === 0 ? (
          <EmptyState
            title="当前筛选条件下没有系统"
            description="可切换上方筛选胶囊查看全部内置巡检系统"
          />
        ) : viewMode === 'card' ? (
          <div className={styles.cardsGrid}>
            {visibleSystems.map((row) => (
              <SystemReadinessCard
                key={row.key}
                row={row}
                selected={selectedSet.has(row.key)}
                dateText={dateText}
                expandedMissing={expandedMissingKeys.has(row.key)}
                onToggleSelect={toggleSelectKey}
                onToggleExpandMissing={toggleExpandMissing}
              />
            ))}
          </div>
        ) : (
          <Table
            rowKey="key"
            size="middle"
            dataSource={visibleSystems}
            columns={columns}
            pagination={false}
            scroll={{ x: 960 }}
            rowClassName={(row) => (row.has_logs ? '' : styles.rowMuted)}
            rowSelection={{
              selectedRowKeys: selected,
              onChange: (keys) => onSelectedChange(keys as string[]),
              getCheckboxProps: (row) => ({
                disabled: !row.has_logs,
                title: row.has_logs ? undefined : '该系统未检测到日志，无法勾选生成空报告',
              }),
              columnWidth: 48,
            }}
            expandable={{
              expandedRowKeys: Array.from(expandedMissingKeys),
              onExpand: (_expanded, row) => toggleExpandMissing(row.key),
              rowExpandable: (row) => (row.missing_hosts?.length ?? 0) > 0,
              expandedRowRender: (row) => {
                const missingHosts = row.missing_hosts ?? []
                return (
                  <div className={styles.missingAlertBox}>
                    <div className={styles.missingAlertHeader}>
                      <span className={styles.missingAlertTitle}>
                        <ExclamationCircleFilled /> 缺失 {missingHosts.length} 台配置主机明细
                      </span>
                      <CopyTextButton
                        text={missingHosts.join('\n')}
                        label="一键复制缺失名单"
                      />
                    </div>
                    <div className={styles.hostChipGrid}>
                      {missingHosts.map((host) => (
                        <span key={host} className={styles.hostChip}>
                          {host}
                        </span>
                      ))}
                    </div>
                  </div>
                )
              },
            }}
          />
        )}
      </section>

      <footer className={styles.stickySubmitBar} aria-label="底部快捷提交栏">
        <div className={styles.stickySubmitMeta}>
          <span>
            将生成 <span className={styles.scanMetricValue}>{plannedDocCount}</span> 份 Word
            报告
          </span>
          {hasSelectedTobWeekly && (
            <Tag color="geekblue" variant="filled">
              含 TOB 周巡检
            </Tag>
          )}
          <span className={styles.scanDivider} aria-hidden="true" />
          <span>
            归档日期 <MonoText>{dateText}</MonoText>
          </span>
          <span className={styles.scanDivider} aria-hidden="true" />
          <span>
            覆盖 <span className={styles.scanMetricValue}>{selectedDevices}</span> 台设备
          </span>
          {selectedIncompleteCount > 0 && (
            <Tag color="warning" variant="filled">
              含 {selectedIncompleteCount} 个缺漏系统（未到主机留空）
            </Tag>
          )}
        </div>
        <div className={styles.stickySubmitActions}>
          <Popover trigger="click" placement="topRight" content={docxPopoverContent}>
            <Button icon={<FileTextOutlined />} disabled={selectedStats.length === 0}>
              预览产出文件名
            </Button>
          </Popover>
          <Button
            type="primary"
            size="large"
            icon={<RocketOutlined />}
            loading={submitting}
            disabled={selectedStats.length === 0 || !reportDate}
            onClick={onSubmit}
          >
            创建任务并生成 {plannedDocCount} 份报告
          </Button>
        </div>
      </footer>
    </div>
  )
}

// ================================================================ 引擎二：动态巡检严格批次 2.0

type VerifiedBatchWorkbenchProps = {
  availableSystems: AvailableSystemOption[]
  systemsLoading: boolean
  isAdmin: boolean
  versionId: number | null
  onVersionIdChange: (next: number | null) => void
  stagedFiles: File[]
  onAddStagedFiles: (picked: File[]) => void
  onRemoveStagedFile: (entryKey: string) => void
  onClearStagedFiles: () => void
  batch: ExtendedLogBatch | null
  validatedBatches: ExtendedLogBatch[]
  onRemoveValidatedBatch: (batchId: string) => void
  batchUploading: boolean
  batchSubmitting: boolean
  batchDate: Dayjs
  onBatchDateChange: (next: Dayjs) => void
  onUploadBatch: () => void
  onSubmitBatch: () => void
  onSwitchToBuiltin: () => void
  onNavigateAdminSystems: () => void
  onDropError: (msg: string) => void
}

function VerifiedBatchWorkbench({
  availableSystems,
  systemsLoading,
  isAdmin,
  versionId,
  onVersionIdChange,
  stagedFiles,
  onAddStagedFiles,
  onRemoveStagedFile,
  onClearStagedFiles,
  batch,
  validatedBatches,
  onRemoveValidatedBatch,
  batchUploading,
  batchSubmitting,
  batchDate,
  onBatchDateChange,
  onUploadBatch,
  onSubmitBatch,
  onSwitchToBuiltin,
  onNavigateAdminSystems,
  onDropError,
}: VerifiedBatchWorkbenchProps) {
  const [dragging, setDragging] = useState(false)
  const batchInputRef = useRef<HTMLInputElement>(null)

  const selectedSystem = useMemo(
    () => availableSystems.find((item) => item.version_id === versionId) ?? null,
    [availableSystems, versionId],
  )

  const systemMap = useMemo(() => {
    const map = new Map<string, AvailableSystemOption>()
    for (const item of availableSystems) {
      map.set(item.system_key, item)
    }
    return map
  }, [availableSystems])

  const stagedBytes = useMemo(() => sumFileBytes(stagedFiles), [stagedFiles])
  const isOverLimit = stagedBytes > MAX_UPLOAD_BYTES

  const totalValidatedDevices = useMemo(
    () =>
      validatedBatches.reduce(
        (sum, item) => sum + (item.validation.devices?.length ?? 0),
        0,
      ),
    [validatedBatches],
  )

  const filterBatchFiles = (raw: File[]): File[] =>
    raw.filter((file) => {
      const lower = file.name.toLowerCase()
      return BATCH_ALLOWED_EXTS.some((ext) => lower.endsWith(ext))
    })

  const handleBatchInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (picked.length === 0) return
    const valid = filterBatchFiles(picked)
    if (valid.length === 0) {
      onDropError('仅支持上传 .zip、.log 或 inspection-manifest.tsv 文件')
      return
    }
    onAddStagedFiles(valid)
  }

  const handleBatchDrop = async (event: React.DragEvent<HTMLButtonElement>) => {
    event.preventDefault()
    setDragging(false)
    const dropped = await filesFromDrop(event.dataTransfer, 'zip')
    const valid = filterBatchFiles(dropped)
    if (valid.length === 0) {
      onDropError('请拖入 .zip、.log 或 inspection-manifest.tsv 严格采集文件')
      return
    }
    onAddStagedFiles(valid)
  }

  const yesterday = dayjs().subtract(1, 'day')
  const today = dayjs()

  const batchDevices = batch?.validation.devices ?? []
  const batchIssues = batch?.validation.issues ?? []
  const completeDevCount = batchDevices.filter(
    (d) => d.complete && d.actual_commands >= d.expected_commands,
  ).length
  const validationStatusLabel =
    batch?.validation.status ?? (batch?.status === 'validated' ? 'validated' : batch?.status)

  return (
    <div className={styles.workbenchGrid}>
      <div className={styles.mainCol}>
        {!systemsLoading && availableSystems.length === 0 && (
          <section className={styles.surfacePanel}>
            <EmptyState
              icon={<SafetyCertificateOutlined />}
              title="当前尚无已发布上线的动态巡检系统"
              description={
                isAdmin
                  ? '动态巡检严格批次需要先在「动态巡检工坊」导入 DOCX 模板、构建 .vbs 脚本并通过试运行验证后发布上线；日常 10 大网元巡检可直接使用内置系统引擎。'
                  : '请联系平台管理员在「动态巡检工坊」发布系统版本后再使用严格批次校验，或切换至「内置系统智能巡检（10 系统）」。'
              }
              action={
                <div className={styles.toolbarRight}>
                  {isAdmin && (
                    <Button
                      type="primary"
                      icon={<SettingOutlined />}
                      onClick={onNavigateAdminSystems}
                    >
                      前往动态巡检工坊导入模板
                    </Button>
                  )}
                  <Button onClick={onSwitchToBuiltin}>切换至内置系统智能巡检</Button>
                </div>
              }
            />
          </section>
        )}

        <section className={styles.surfacePanel} aria-label="动态系统严格批次校验舱">
          <div className={styles.panelHeader}>
            <div className={styles.panelTitleGroup}>
              <h2 className={styles.panelTitle}>
                <SafetyCertificateOutlined /> 动态巡检采集批次严格校验
              </h2>
              <p className={styles.panelSubtitle}>
                核验 SHA-256 脚本摘要、设备管理 IP、CLI 命令执行状态及输出报错，零容忍阻断缺漏
              </p>
            </div>
            {isAdmin && availableSystems.length > 0 && (
              <Button
                size="small"
                type="link"
                icon={<SettingOutlined />}
                onClick={onNavigateAdminSystems}
              >
                管理动态系统版本
              </Button>
            )}
          </div>

          <div className={styles.systemSelectBox}>
            <div className={styles.fieldLabelRow}>
              <span className={styles.fieldLabel}>目标已发布动态系统（可选）</span>
              <span className={styles.fieldSubHint}>
                带 inspection-manifest.tsv 的 ZIP 可自动识别锁定版本
              </span>
            </div>
            <Select
              className={styles.fullWidthControl}
              allowClear
              loading={systemsLoading}
              disabled={batchUploading || batchSubmitting}
              placeholder="单 LOG 上传时指定已发布系统版本；上传含清单 ZIP 时可留空自动识别"
              value={versionId}
              onChange={(val) => onVersionIdChange(val ?? null)}
              options={availableSystems.map((item) => {
                const updatedPart = item.updated_at
                  ? ` · 更新于 ${formatTime(item.updated_at)}`
                  : ' · 已发布锁定版'
                return {
                  value: item.version_id,
                  label: `${item.display_name} (${item.system_key}) · v${item.version}${updatedPart}`,
                }
              })}
            />

            {selectedSystem && (
              <div className={styles.selectedSysBanner}>
                <span>
                  当前指定系统：<strong>{selectedSystem.display_name}</strong>（
                  <MonoText>{selectedSystem.system_key}</MonoText>）
                </span>
                <span>
                  <Tag color="cyan" variant="filled">
                    锁定版本 v{selectedSystem.version}
                  </Tag>
                  <span className={styles.fieldSubHint}>
                    {selectedSystem.updated_at
                      ? `发布更新 ${formatRelativeTime(selectedSystem.updated_at)}`
                      : '状态：已发布激活'}
                  </span>
                </span>
              </div>
            )}
          </div>

          <input
            ref={batchInputRef}
            type="file"
            multiple
            accept=".zip,.log,.tsv"
            onChange={handleBatchInputChange}
            className={styles.hiddenInput}
          />

          <button
            type="button"
            disabled={batchUploading || batchSubmitting}
            className={`${styles.dropzoneWell} ${styles.dropzoneWellCyan} ${
              dragging ? styles.dropzoneWellCyanActive : ''
            }`}
            onClick={() => batchInputRef.current?.click()}
            onDragEnter={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragging(false)
              }
            }}
            onDrop={(e) => void handleBatchDrop(e)}
          >
            <span className={`${styles.dropzoneOrb} ${styles.dropzoneOrbCyan}`}>
              <VbsScriptIcon size={28} />
            </span>
            <span className={styles.dropzoneMainTitle}>
              拖入 SecureCRT 严格采集 ZIP、LOG 或 inspection-manifest.tsv
            </span>
            <span className={styles.dropzoneSubHint}>
              由平台生成的锁定版 .vbs 脚本在执行完毕后会自动产出设备日志与 TSV 执行摘要清单
            </span>
            <span className={styles.dropzonePills}>
              <span className={styles.specBadge}>
                清单契约 <span className={styles.specBadgeMono}>inspection-manifest.tsv</span>
              </span>
              <span className={styles.specBadge}>
                摘要锁死 <span className={styles.specBadgeMono}>SHA-256 × IP × CLI</span>
              </span>
              <span className={styles.specBadge}>
                容量上限 <span className={styles.specBadgeMono}>200 MB</span>
              </span>
            </span>
          </button>

          {stagedFiles.length > 0 && (
            <div className={styles.dirGroup}>
              <div className={styles.dirGroupHeader}>
                <span className={styles.quotaCount}>
                  已选 {stagedFiles.length} 个待校验文件 ·{' '}
                  <MonoText>{formatBytes(stagedBytes)}</MonoText>
                </span>
                <Button
                  type="text"
                  size="small"
                  danger
                  disabled={batchUploading}
                  icon={<ClearOutlined />}
                  onClick={onClearStagedFiles}
                >
                  清空
                </Button>
              </div>
              <div className={styles.dirFilesBody}>
                {stagedFiles.map((file) => {
                  const key = getFileKey(file)
                  return (
                    <div key={key} className={styles.fileRow}>
                      <div className={styles.filePathWrap}>
                        <MonoText ellipsis title={file.name}>
                          {file.name}
                        </MonoText>
                      </div>
                      <span className={styles.fileRowRight}>
                        <span className={styles.fileSize}>{formatBytes(file.size)}</span>
                        <Button
                          type="text"
                          size="small"
                          disabled={batchUploading}
                          icon={<DeleteOutlined />}
                          aria-label={`移除文件 ${file.name}`}
                          onClick={() => onRemoveStagedFile(key)}
                        />
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {isOverLimit && (
            <Alert
              type="error"
              showIcon
              title="待校验文件总体积超出 200 MB 上限"
              description="请精简文件后再执行严格校验。"
            />
          )}

          <Button
            type="primary"
            size="large"
            loading={batchUploading}
            disabled={stagedFiles.length === 0 || isOverLimit || batchSubmitting}
            icon={<SafetyCertificateOutlined />}
            onClick={onUploadBatch}
          >
            上传并执行严格批次校验
          </Button>

          {batch && (
            <div
              className={`${styles.diagnosticPanel} ${
                batch.status === 'validated'
                  ? styles.diagnosticPanelValid
                  : styles.diagnosticPanelInvalid
              }`}
              role="region"
              aria-label="逐设备命令完整度诊断面板"
            >
              <div className={styles.diagnosticHeader}>
                <div className={styles.diagnosticMetaGroup}>
                  <StatusTag status={validationStatusLabel || batch.status} />
                  {batch.system_key && (
                    <Tag color="cyan" variant="filled">
                      {batch.system_key} {batch.version !== null ? `v${batch.version}` : ''}
                    </Tag>
                  )}
                  <span className={styles.fieldSubHint}>
                    批次 <MonoText>{batch.id}</MonoText>
                  </span>
                </div>
                <span className={styles.fieldSubHint}>
                  校验时间 <MonoText>{formatTime(batch.updated_at)}</MonoText>
                </span>
              </div>

              {batchIssues.length > 0 && (
                <ul className={styles.issueList}>
                  {batchIssues.map((issue, idx) => (
                    <li key={`${idx}-${issue}`} className={styles.issueItem}>
                      <span className={styles.issueIndex}>
                        [{String(idx + 1).padStart(2, '0')}]
                      </span>
                      <span>{issue}</span>
                    </li>
                  ))}
                </ul>
              )}

              {batchDevices.length > 0 && (
                <div className={styles.deviceDiagList}>
                  <div className={styles.fieldLabelRow}>
                    <span className={styles.fieldLabel}>
                      逐设备命令完整度诊断（{completeDevCount} / {batchDevices.length} 台完整）
                    </span>
                  </div>

                  {batchDevices.map((dev) => {
                    const devName = dev.device_name || dev.name
                    const expectedCmds = dev.expected_commands
                    const actualCmds = dev.actual_commands
                    const ratio =
                      expectedCmds > 0
                        ? Math.min(100, Math.round((actualCmds / expectedCmds) * 100))
                        : dev.complete
                          ? 100
                          : 0
                    const isDevOk = dev.complete && actualCmds >= expectedCmds

                    return (
                      <div
                        key={devName}
                        className={`${styles.deviceDiagRow} ${
                          !isDevOk ? styles.deviceDiagRowError : ''
                        }`}
                      >
                        <div>
                          <MonoText ellipsis title={devName}>
                            {devName}
                          </MonoText>
                        </div>

                        <div className={styles.deviceCmdMeter}>
                          <span className={styles.deviceCmdCount}>
                            已核验命令 <strong>{actualCmds}</strong> / {expectedCmds} 条
                          </span>
                          <Progress
                            percent={ratio}
                            size={['100%', 5]}
                            showInfo={false}
                            strokeColor={
                              isDevOk ? 'var(--app-success)' : 'var(--app-error)'
                            }
                          />
                        </div>

                        <div>
                          {isDevOk ? (
                            <Tag color="success" variant="filled">
                              命令完整
                            </Tag>
                          ) : (
                            <Tag color="error" variant="filled">
                              存在缺漏
                            </Tag>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      <aside className={styles.sideCol}>
        <section className={styles.surfacePanel} aria-label="已锁定批次编排舱">
          <div className={styles.panelHeader}>
            <div className={styles.panelTitleGroup}>
              <h2 className={styles.panelTitle}>已锁定批次编排舱</h2>
              <p className={styles.panelSubtitle}>支持合并多个已验证动态系统批次统一出表</p>
            </div>
          </div>

          <div className={styles.statPairGrid}>
            <div className={styles.miniStatBox}>
              <span className={styles.miniStatLabel}>已入列系统批次</span>
              <span className={styles.miniStatValue}>
                {validatedBatches.length}
                <span className={styles.miniStatUnit}>个</span>
              </span>
            </div>
            <div className={styles.miniStatBox}>
              <span className={styles.miniStatLabel}>锁定网元总数</span>
              <span className={styles.miniStatValue}>
                {totalValidatedDevices}
                <span className={styles.miniStatUnit}>台</span>
              </span>
            </div>
          </div>

          {validatedBatches.length === 0 ? (
            <EmptyState
              title="等待严格批次校验通过"
              description="缺设备、缺命令、超时、CLI 错误或脚本 SHA-256 摘要不符均会阻断入列"
            />
          ) : (
            <div className={styles.lockedQueueList}>
              {validatedBatches.map((item) => {
                const sysMeta = systemMap.get(item.system_key)
                const devCount = item.validation.devices?.length ?? 0
                return (
                  <div key={item.id} className={styles.lockedBatchCard}>
                    <div className={styles.lockedBatchLeft}>
                      <VbsScriptIcon size={24} />
                      <div className={styles.lockedBatchInfo}>
                        <span className={styles.lockedBatchTitle}>
                          <span>{sysMeta?.display_name || item.system_key}</span>
                          <Tag color="cyan" variant="filled">
                            v{item.version ?? '-'}
                          </Tag>
                        </span>
                        <span className={styles.lockedBatchSub}>
                          {item.system_key} · {devCount} 台设备 ·{' '}
                          {formatRelativeTime(item.updated_at)}
                        </span>
                      </div>
                    </div>
                    <Tooltip title="从待生成队列移除此批次">
                      <Button
                        type="text"
                        size="small"
                        danger
                        disabled={batchSubmitting}
                        icon={<DeleteOutlined />}
                        aria-label={`移除批次 ${item.system_key}`}
                        onClick={() => onRemoveValidatedBatch(item.id)}
                      />
                    </Tooltip>
                  </div>
                )
              })}
            </div>
          )}

          <div className={styles.fieldBlock}>
            <div className={styles.fieldLabelRow}>
              <span className={styles.fieldLabel}>报告归档日期</span>
            </div>
            <DatePicker
              className={styles.fullWidthControl}
              value={batchDate}
              onChange={(val) => val && onBatchDateChange(val)}
              allowClear={false}
              format="YYYY-MM-DD"
              suffixIcon={<CalendarOutlined />}
              disabledDate={(d) => d.isAfter(dayjs(), 'day')}
            />
            <div className={styles.datePills}>
              <button
                type="button"
                className={`${styles.datePill} ${
                  batchDate.isSame(yesterday, 'day') ? styles.datePillActive : ''
                }`}
                onClick={() => onBatchDateChange(yesterday)}
              >
                昨天 ({yesterday.format('MM-DD')})
              </button>
              <button
                type="button"
                className={`${styles.datePill} ${
                  batchDate.isSame(today, 'day') ? styles.datePillActive : ''
                }`}
                onClick={() => onBatchDateChange(today)}
              >
                今天
              </button>
            </div>
          </div>

          <Button
            type="primary"
            size="large"
            block
            icon={<RocketOutlined />}
            loading={batchSubmitting}
            disabled={validatedBatches.length === 0 || batchUploading}
            onClick={onSubmitBatch}
          >
            开始生成版本锁定报告
          </Button>
        </section>
      </aside>
    </div>
  )
}

// ================================================================ 页面主容器

export function NewTaskPage() {
  const { message } = AntApp.useApp()
  const navigate = useNavigate()

  // 默认采用「内置系统智能巡检（10 系统）」主工作流，符合日常全网巡检直觉
  const [workflow, setWorkflow] = useState<WorkflowEngine>('builtin')

  // 引擎一（内置系统）状态
  const [stage, setStage] = useState<Stage>('idle')
  const [mode, setMode] = useState<UploadMode>('zip')
  const [files, setFiles] = useState<File[]>([])
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [preview, setPreview] = useState<UploadPreview | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [reportDate, setReportDate] = useState<Dayjs | null>(null)

  // 引擎二（动态巡检严格批次）状态
  const [availableSystems, setAvailableSystems] = useState<AvailableSystemOption[]>([])
  const [systemsLoading, setSystemsLoading] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [versionId, setVersionId] = useState<number | null>(null)
  const [batchFiles, setBatchFiles] = useState<File[]>([])
  const [batch, setBatch] = useState<ExtendedLogBatch | null>(null)
  const [validatedBatches, setValidatedBatches] = useState<ExtendedLogBatch[]>([])
  const [batchUploading, setBatchUploading] = useState(false)
  const [batchSubmitting, setBatchSubmitting] = useState(false)
  const [batchDate, setBatchDate] = useState<Dayjs>(() => dayjs().subtract(1, 'day'))

  const abortRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    void request<{ systems: AvailableSystemOption[] }>('/inspection-systems')
      .then((data) => setAvailableSystems(data.systems))
      .catch((error) => {
        if (!isUnauthorized(error)) {
          message.error(error instanceof Error ? error.message : '加载动态巡检系统列表失败')
        }
      })
      .finally(() => setSystemsLoading(false))

    void request<MeInfo>('/auth/me')
      .then((me) => {
        setIsAdmin(me.auth_mode === 'local' || Boolean(me.is_admin))
      })
      .catch(() => {
        // 忽略权限探测错误，保持非管理员安全默认态
      })
  }, [message])

  // ---------------------------------------------------------------- 引擎一：文件增删与上传扫描

  const addBuiltinFiles = (picked: File[]) => {
    setFiles((prev) => dedupeFiles([...prev, ...picked]))
  }

  const removeSingleFile = (entryKey: string) => {
    setFiles((prev) => prev.filter((file) => getFileKey(file) !== entryKey))
  }

  const removeDirectoryGroup = (group: StagedFileGroup) => {
    const groupKeys = new Set(group.files.map((item) => item.key))
    setFiles((prev) => prev.filter((file) => !groupKeys.has(getFileKey(file))))
  }

  const clearBuiltinFiles = () => {
    setFiles([])
  }

  const resetToIdle = () => {
    setStage('idle')
    setPreview(null)
    setSelected([])
    setReportDate(null)
    setProgress(null)
  }

  const startUpload = async (source: File[] = files) => {
    if (source.length === 0) {
      message.error('请先选择要上传的采集包或目录')
      return
    }
    const bytes = sumFileBytes(source)
    if (bytes > MAX_UPLOAD_BYTES) {
      message.error('待上传总容量超出 200 MB 单次上限，请先移除部分文件')
      return
    }

    setStage('uploading')
    setProgress({ loaded: 0, total: bytes, percent: 0 })

    const { promise, abort } = uploadWithProgress<UploadPreview>(
      '/uploads',
      buildUploadForm(source),
      (p) => {
        setProgress(p)
        if (p.percent >= 100) setStage('analyzing')
      },
    )
    abortRef.current = abort

    try {
      const data = await promise
      setPreview(data)
      setSelected(data.systems.filter((s) => s.has_logs).map((s) => s.key))
      setReportDate(dayjs(data.suggested_report_date))
      setStage('preview')
    } catch (error) {
      if ((error as DOMException)?.name === 'AbortError') {
        resetToIdle()
        return
      }
      if (error instanceof UploadTransportError) {
        message.error(UPLOAD_TRANSPORT_HINT)
      } else if (!isUnauthorized(error)) {
        message.error(error instanceof Error ? error.message : '采集包上传扫描失败')
      }
      setStage('idle')
      setProgress(null)
    } finally {
      abortRef.current = null
    }
  }

  const submitBuiltinJob = async () => {
    if (!preview || !reportDate || selected.length === 0) return
    setStage('submitting')
    try {
      const result = await request<{ ok: boolean; job_id: string }>('/jobs', {
        method: 'POST',
        body: JSON.stringify({
          upload_id: preview.upload_id,
          systems: selected,
          report_date: reportDate.format('YYYY-MM-DD'),
        }),
      })
      message.success(`巡检任务 ${result.job_id} 已创建`)
      navigate(`/tasks/${result.job_id}`)
    } catch (error) {
      // 暂存会话过期（410）时利用内存中仍保有的 files 自动无感重传
      if (error instanceof ApiError && error.status === 410) {
        if (files.length > 0) {
          message.warning('暂存扫描会话已过期，正在使用已选采集包自动重新扫描…')
          void startUpload(files)
        } else {
          message.warning('暂存扫描会话已过期，请重新选择采集文件')
          resetToIdle()
        }
        return
      }
      if (!isUnauthorized(error)) {
        message.error(error instanceof Error ? error.message : '创建巡检任务失败')
      }
      setStage('preview')
    }
  }

  // ---------------------------------------------------------------- 引擎二：严格日志批次上传与提交

  const addBatchStagedFiles = (picked: File[]) => {
    setBatchFiles((prev) => dedupeFiles([...prev, ...picked]))
    setBatch(null)
  }

  const removeBatchStagedFile = (entryKey: string) => {
    setBatchFiles((prev) => prev.filter((file) => getFileKey(file) !== entryKey))
  }

  const uploadBatch = async () => {
    if (batchFiles.length === 0) return
    if (sumFileBytes(batchFiles) > MAX_UPLOAD_BYTES) {
      message.error('文件总大小超出 200 MB 上限')
      return
    }
    setBatchUploading(true)
    try {
      const created = await request<ExtendedLogBatch>('/log-batches', {
        method: 'POST',
        body: JSON.stringify({ system_version_id: versionId ?? 0 }),
      })
      const form = new FormData()
      for (const file of batchFiles) {
        form.append('files', file, file.name)
      }
      const result = await request<ExtendedLogBatch>(`/log-batches/${created.id}/files`, {
        method: 'POST',
        body: form,
      })
      setBatch(result)
      if (result.status === 'validated') {
        if (validatedBatches.some((item) => item.system_key === result.system_key)) {
          message.error('同一巡检任务不能同时包含同一系统的多个批次版本')
        } else {
          setValidatedBatches((prev) => [...prev, result])
          setBatchFiles([])
          setVersionId(null)
          message.success(`${result.system_key} v${result.version ?? '-'} 校验通过并已加入待生成队列`)
        }
      } else {
        message.error(result.validation.issues?.[0] || '日志批次未通过严格完整度校验')
      }
    } catch (error) {
      if (!isUnauthorized(error)) {
        message.error(error instanceof Error ? error.message : '日志批次上传校验失败')
      }
    } finally {
      setBatchUploading(false)
    }
  }

  const submitBatchJob = async () => {
    if (validatedBatches.length === 0) return
    setBatchSubmitting(true)
    try {
      const result = await request<{ job_id: string }>('/jobs', {
        method: 'POST',
        body: JSON.stringify({
          log_batch_ids: validatedBatches.map((item) => item.id),
          report_date: batchDate.format('YYYY-MM-DD'),
        }),
      })
      message.success(`版本锁定任务 ${result.job_id} 已创建`)
      navigate(`/tasks/${result.job_id}`)
    } catch (error) {
      if (!isUnauthorized(error)) {
        message.error(error instanceof Error ? error.message : '创建版本锁定任务失败')
      }
    } finally {
      setBatchSubmitting(false)
    }
  }

  // ---------------------------------------------------------------- 计算顶部三步向导状态与动态副标题

  const totalBuiltinBytes = useMemo(() => sumFileBytes(files), [files])
  const selectedBuiltinDevices = useMemo(() => {
    if (!preview) return 0
    const sel = new Set(selected)
    return preview.systems.filter((s) => sel.has(s.key)).reduce((sum, s) => sum + s.actual, 0)
  }, [preview, selected])

  const stepIndex: 0 | 1 | 2 =
    workflow === 'builtin'
      ? stage === 'submitting'
        ? 2
        : stage === 'preview'
          ? 1
          : 0
      : batchSubmitting
        ? 2
        : validatedBatches.length > 0
          ? 1
          : 0

  const step3Loading =
    (workflow === 'builtin' && stage === 'submitting') ||
    (workflow === 'verified' && batchSubmitting)

  const engineSwitchDisabled =
    stage === 'uploading' ||
    stage === 'analyzing' ||
    stage === 'submitting' ||
    batchUploading ||
    batchSubmitting

  const stepSubtitles: [string, string, string] =
    workflow === 'builtin'
      ? [
          stage === 'uploading'
            ? `正在上传采集包 (${progress?.percent ?? 0}%)`
            : stage === 'analyzing'
              ? '服务端解压与设备拓扑预匹配中…'
              : stage === 'preview' || stage === 'submitting'
                ? `根目录 ${preview?.log_root_label ?? '-'} · ${preview?.log_file_count ?? 0} 份日志`
                : files.length > 0
                  ? `已暂存 ${files.length} 个文件 (${formatBytes(totalBuiltinBytes)})`
                  : '导入 ZIP 压缩包、多日志或完整目录',
          stage === 'preview' || stage === 'submitting'
            ? `已勾选 ${selected.length} 个系统 · 覆盖 ${selectedBuiltinDevices} 台设备`
            : '双视图核验设备完整度并设定报告日期',
          stage === 'submitting'
            ? '正在下发巡检任务，即将跳转实时诊断台…'
            : '异步生成 Word 报告整包并追踪进度',
        ]
      : [
          batchUploading
            ? '正在上传批次并逐设备核验 CLI 清单…'
            : validatedBatches.length > 0
              ? `已通过 ${validatedBatches.length} 个批次校验，可继续追加系统`
              : '选择已发布系统并校验 ZIP / LOG / TSV',
          validatedBatches.length > 0
            ? `队列 ${validatedBatches.length} 个版本批次 · 日期 ${batchDate.format('YYYY-MM-DD')}`
            : '等待至少 1 个严格批次验证入列',
          batchSubmitting
            ? '正在创建版本锁定任务，即将跳转追踪…'
            : '输出 SHA-256 版本锁定的零偏差巡检报告',
        ]

  return (
    <div className={styles.page}>
      <WizardHeader
        workflow={workflow}
        onWorkflowChange={setWorkflow}
        engineSwitchDisabled={engineSwitchDisabled}
        availableCount={availableSystems.length}
        stepIndex={stepIndex}
        step3Loading={step3Loading}
        canBackToStep1={workflow === 'builtin' && stage === 'preview'}
        onBackToStep1={resetToIdle}
        stepSubtitles={stepSubtitles}
      />

      {workflow === 'verified' ? (
        <VerifiedBatchWorkbench
          availableSystems={availableSystems}
          systemsLoading={systemsLoading}
          isAdmin={isAdmin}
          versionId={versionId}
          onVersionIdChange={setVersionId}
          stagedFiles={batchFiles}
          onAddStagedFiles={addBatchStagedFiles}
          onRemoveStagedFile={removeBatchStagedFile}
          onClearStagedFiles={() => setBatchFiles([])}
          batch={batch}
          validatedBatches={validatedBatches}
          onRemoveValidatedBatch={(id) =>
            setValidatedBatches((prev) => prev.filter((item) => item.id !== id))
          }
          batchUploading={batchUploading}
          batchSubmitting={batchSubmitting}
          batchDate={batchDate}
          onBatchDateChange={setBatchDate}
          onUploadBatch={() => void uploadBatch()}
          onSubmitBatch={() => void submitBatchJob()}
          onSwitchToBuiltin={() => setWorkflow('builtin')}
          onNavigateAdminSystems={() => navigate('/admin?tab=systems')}
          onDropError={(msg) => message.error(msg)}
        />
      ) : stage === 'preview' || stage === 'submitting' ? (
        preview ? (
          <BuiltinPreviewStep
            preview={preview}
            selected={selected}
            onSelectedChange={setSelected}
            reportDate={reportDate}
            onReportDateChange={setReportDate}
            submitting={stage === 'submitting'}
            onResetToIdle={resetToIdle}
            onSubmit={() => void submitBuiltinJob()}
          />
        ) : null
      ) : (
        <BuiltinUploadStep
          mode={mode}
          onModeChange={setMode}
          files={files}
          onAddFiles={addBuiltinFiles}
          onRemoveFile={removeSingleFile}
          onRemoveGroup={removeDirectoryGroup}
          onClearFiles={clearBuiltinFiles}
          stage={stage}
          progress={progress}
          onStartUpload={() => void startUpload()}
          onAbortUpload={() => abortRef.current?.()}
          onDropError={(msg) => message.error(msg)}
        />
      )}
    </div>
  )
}
