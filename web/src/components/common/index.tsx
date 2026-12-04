import {
  CheckCircleFilled,
  CheckOutlined,
  ClockCircleOutlined,
  CloseCircleFilled,
  CopyOutlined,
  DesktopOutlined,
  ExclamationCircleFilled,
  InboxOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  MoonOutlined,
  RadarChartOutlined,
  RocketOutlined,
  StopOutlined,
  SunOutlined,
  ToolOutlined,
} from '@ant-design/icons'
import {
  Breadcrumb,
  Button,
  Card,
  Progress,
  Segmented,
  Skeleton,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'

import { formatTime } from '../../lib/format'
import { useTheme } from '../../theme/ThemeContext'
import type { ThemeMode } from '../../theme/tokens'
import styles from './common.module.css'

dayjs.extend(relativeTime)

// ---------------------------------------------------------------- 版式与排版

export type PageHeaderProps = {
  title: ReactNode
  description?: ReactNode
  breadcrumb?: { title: ReactNode; href?: string }[]
  extra?: ReactNode
  children?: ReactNode
}

export function PageHeader({
  title,
  description,
  breadcrumb,
  extra,
  children,
}: PageHeaderProps) {
  return (
    <div className={styles.pageHeader}>
      {breadcrumb && breadcrumb.length > 0 && <Breadcrumb items={breadcrumb} />}
      <div className={styles.pageHeaderTop}>
        <div>
          <h1 className={styles.pageTitle}>{title}</h1>
          {description && <p className={styles.pageDescription}>{description}</p>}
        </div>
        {extra && <div className={styles.pageExtra}>{extra}</div>}
      </div>
      {children}
    </div>
  )
}

export type MonoTextProps = {
  children: ReactNode
  ellipsis?: boolean
  title?: string
}

/** 任务 ID、路径、主机名、IPv4、SHA-256、时间戳一律用等宽，方便逐位扫读 */
export function MonoText({ children, ellipsis, title }: MonoTextProps) {
  const content = <span className={styles.mono}>{children}</span>
  if (!ellipsis) return content
  return (
    <Typography.Text className={styles.mono} ellipsis={{ tooltip: title ?? String(children) }}>
      {children}
    </Typography.Text>
  )
}

export function TimeText({ value }: { value: string | null | undefined }) {
  if (!value) return <span className={styles.mono}>-</span>
  return (
    <Tooltip title={dayjs(value).fromNow()}>
      <span className={`${styles.mono} ${styles.timeNoWrap}`}>{formatTime(value)}</span>
    </Tooltip>
  )
}

// ---------------------------------------------------------------- 状态与指标

const STATUS_ICON: Record<string, ReactNode> = {
  queued: <ClockCircleOutlined />,
  running: <LoadingOutlined />,
  completed: <CheckCircleFilled />,
  failed: <CloseCircleFilled />,
  draft: <ClockCircleOutlined />,
  built: <ToolOutlined />,
  validating: <LoadingOutlined />,
  validated: <CheckCircleFilled />,
  published: <RocketOutlined />,
  retired: <StopOutlined />,
  collecting: <LoadingOutlined />,
  invalid: <CloseCircleFilled />,
}

const STATUS_COLOR: Record<string, string> = {
  queued: 'default',
  running: 'processing',
  completed: 'success',
  failed: 'error',
  draft: 'default',
  built: 'cyan',
  validating: 'processing',
  validated: 'blue',
  published: 'success',
  retired: 'default',
  collecting: 'processing',
  invalid: 'error',
}

const DEFAULT_STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '处理中',
  completed: '已完成',
  failed: '失败',
  draft: '草稿',
  built: '已构建脚本',
  validating: '验证中',
  validated: '验证通过',
  published: '已发布上线',
  retired: '历史退役',
  collecting: '采集中',
  invalid: '校验未通过',
}

/** 状态三重编码：图标 + 文字 + 颜色（采用 Antd 6 variant="filled"，消除已弃用 bordered={false}） */
export function StatusTag({ status, label }: { status: string; label?: string }) {
  return (
    <Tag
      icon={STATUS_ICON[status]}
      color={STATUS_COLOR[status] ?? 'default'}
      variant="filled"
    >
      {label ?? DEFAULT_STATUS_LABEL[status] ?? status}
    </Tag>
  )
}

export function MetricCard({
  title,
  value,
  tone,
  hint,
}: {
  title: string
  value: number | string
  tone?: 'warning' | 'error'
  hint?: string
}) {
  const valueClass = [
    styles.metricValue,
    tone === 'warning' ? styles.metricValueWarning : '',
    tone === 'error' ? styles.metricValueError : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <Card size="small">
      <div className={styles.metric}>
        <span className={styles.metricTitle}>{title}</span>
        <span className={valueClass}>{value}</span>
        {hint && <span className={styles.metricHint}>{hint}</span>}
      </div>
    </Card>
  )
}

export type BentoTone =
  | 'primary'
  | 'cyan'
  | 'success'
  | 'warning'
  | 'error'
  | 'violet'
  | 'neutral'

export type BentoStatCardProps = {
  title: ReactNode
  value: ReactNode
  subtitle?: ReactNode
  hint?: ReactNode
  icon?: ReactNode
  tone?: BentoTone
  active?: boolean
  onClick?: () => void
  progressPercent?: number
  footer?: ReactNode
}

const TONE_CLASS: Record<BentoTone, string> = {
  primary: styles.tonePrimary,
  cyan: styles.toneCyan,
  success: styles.toneSuccess,
  warning: styles.toneWarning,
  error: styles.toneError,
  violet: styles.toneViolet,
  neutral: '',
}

/** 2.0 态势指标 Bento 卡片（支持点击过滤联动、语义色微光与底部微进度条） */
export function BentoStatCard({
  title,
  value,
  subtitle,
  hint,
  icon,
  tone = 'primary',
  active = false,
  onClick,
  progressPercent,
  footer,
}: BentoStatCardProps) {
  const className = [
    styles.bentoCard,
    TONE_CLASS[tone],
    onClick ? styles.bentoInteractive : '',
    active ? styles.bentoActive : '',
  ]
    .filter(Boolean)
    .join(' ')

  const subText = subtitle ?? hint
  const clampedProgress =
    progressPercent !== undefined ? Math.max(0, Math.min(100, progressPercent)) : undefined

  const inner = (
    <>
      <div className={styles.bentoHeader}>
        <span className={styles.bentoTitle}>{title}</span>
        {icon && <span className={styles.bentoIconWrap}>{icon}</span>}
      </div>
      <div className={styles.bentoValueRow}>
        <span className={styles.bentoValue}>{value}</span>
      </div>
      {(subText !== undefined || clampedProgress !== undefined || footer !== undefined) && (
        <div className={styles.bentoFooter}>
          {clampedProgress !== undefined && (
            <div className={styles.bentoProgressTrack} aria-hidden="true">
              <div
                className={styles.bentoProgressFill}
                style={{ width: `${clampedProgress}%` }}
              />
            </div>
          )}
          {subText !== undefined && <span className={styles.bentoSubtitle}>{subText}</span>}
          {footer}
        </div>
      )}
    </>
  )

  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick} aria-pressed={active}>
        {inner}
      </button>
    )
  }
  return <div className={className}>{inner}</div>
}

export function LiveIndicator({
  active,
  lastUpdatedAt,
  label = '实时遥测中',
}: {
  active: boolean
  lastUpdatedAt?: string
  label?: string
}) {
  if (!active) return null
  return (
    <span className={styles.live}>
      <span className={styles.pulseWrap} aria-hidden="true">
        <span className={styles.pulseRing} />
        <span className={styles.pulseDot} />
      </span>
      <span>
        {label}
        {lastUpdatedAt ? ` · ${lastUpdatedAt}` : ''}
      </span>
    </span>
  )
}

export function EmptyState({
  title,
  description,
  icon,
  action,
}: {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className={styles.emptyState}>
      <span className={styles.emptyIconWrap}>{icon ?? <InboxOutlined />}</span>
      <span className={styles.emptyTitle}>{title}</span>
      {description && <span className={styles.emptyDescription}>{description}</span>}
      {action}
    </div>
  )
}

// ---------------------------------------------------------------- 系统完整度

export function CompletenessIcon({
  actual,
  expected,
  hasLogs,
  unconfigured = false,
  missing = 0,
}: {
  actual: number
  expected: number
  hasLogs: boolean
  unconfigured?: boolean
  missing?: number
}) {
  if (!hasLogs) return <MinusCircleOutlined style={{ color: 'var(--app-text-3)' }} />
  if (unconfigured) return <RadarChartOutlined style={{ color: 'var(--app-accent-cyan)' }} />
  if (missing === 0 && actual >= expected) {
    return <CheckCircleFilled style={{ color: 'var(--app-success)' }} />
  }
  return <ExclamationCircleFilled style={{ color: 'var(--app-warning)' }} />
}

/** 系统设备完整度计量条（兼容固定主机清单与 NM1~NM3 unconfigured 按实到生成模式） */
export function CompletenessBar({
  actual,
  expected,
  hasLogs,
  width = 188,
  unconfigured = false,
  missing = 0,
}: {
  actual: number
  expected: number
  hasLogs: boolean
  width?: number
  unconfigured?: boolean
  monthly?: boolean
  missing?: number
}) {
  if (unconfigured) {
    return (
      <div className={styles.completeness}>
        <div className={styles.dynamicMeta}>
          <span
            className={`${styles.completenessActual} ${
              hasLogs ? styles.actualDynamic : styles.actualNone
            } ${styles.mono}`}
          >
            {actual}
          </span>
          <span>份实到日志</span>
          <span className={styles.dynamicBadge}>无固定主机清单</span>
        </div>
        <Progress
          percent={hasLogs ? 100 : 0}
          size={[width, 5]}
          showInfo={false}
          strokeColor="var(--app-accent-cyan)"
        />
      </div>
    )
  }

  const isComplete = hasLogs && missing === 0 && actual >= expected
  const effectiveMatched = missing > 0 ? Math.max(0, expected - missing) : actual
  const ratio = expected > 0 ? Math.min(effectiveMatched / expected, 1) : 0
  const actualClass = !hasLogs
    ? styles.actualNone
    : isComplete
      ? styles.actualOk
      : styles.actualWarn
  const strokeColor = !hasLogs
    ? 'var(--app-border)'
    : isComplete
      ? 'var(--app-success)'
      : 'var(--app-warning)'

  return (
    <div className={styles.completeness}>
      <span className={styles.completenessCount}>
        <span className={`${styles.completenessActual} ${actualClass}`}>{actual}</span>
        <span>/ {expected} 台</span>
      </span>
      <Progress
        percent={Math.round(ratio * 100)}
        size={[width, 5]}
        showInfo={false}
        strokeColor={strokeColor}
      />
    </div>
  )
}

// ---------------------------------------------------------------- 2.0 新增原语组件

export type PageSkeletonProps = {
  cards?: number
  rows?: number
  showHero?: boolean
}

/** 结构化页面骨架屏（替代卡在 0% 的加载圆环） */
export function PageSkeleton({ cards = 4, rows = 5, showHero = true }: PageSkeletonProps) {
  return (
    <div className={styles.skeletonWrap} aria-busy="true" aria-label="正在加载工作台数据">
      {showHero && (
        <div className={styles.skeletonHero}>
          <Skeleton active title={{ width: '38%' }} paragraph={{ rows: 2, width: ['72%', '48%'] }} />
        </div>
      )}
      {cards > 0 && (
        <div className={styles.skeletonGrid}>
          {Array.from({ length: cards }, (_, idx) => (
            <div key={idx} className={styles.skeletonCard}>
              <Skeleton active title={{ width: '55%' }} paragraph={{ rows: 1, width: ['40%'] }} />
            </div>
          ))}
        </div>
      )}
      <div className={styles.skeletonPanel}>
        <Skeleton active title={{ width: '26%' }} paragraph={{ rows }} />
      </div>
    </div>
  )
}

export type CopyTextButtonProps = {
  text: string
  label?: ReactNode
  copiedLabel?: ReactNode
  tooltip?: string
  size?: 'small' | 'middle'
  type?: 'text' | 'default' | 'link'
}

function fallbackCopyText(value: string): boolean {
  try {
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

/** 一键复制按钮（兼容 HTTPS Clipboard API 与内网 HTTP 降级复制） */
export function CopyTextButton({
  text,
  label,
  copiedLabel = '已复制',
  tooltip = '复制到剪贴板',
  size = 'small',
  type = 'text',
}: CopyTextButtonProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const handleCopy = async () => {
    if (!text) return
    let ok = false
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text)
        ok = true
      } catch {
        ok = fallbackCopyText(text)
      }
    } else {
      ok = fallbackCopyText(text)
    }
    if (!ok) return
    setCopied(true)
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current)
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false)
    }, 1800)
  }

  return (
    <Tooltip title={copied ? '已复制到剪贴板' : tooltip}>
      <Button
        type={type}
        size={size}
        icon={copied ? <CheckOutlined style={{ color: 'var(--app-success)' }} /> : <CopyOutlined />}
        onClick={(e) => {
          e.stopPropagation()
          void handleCopy()
        }}
      >
        {label !== undefined ? (copied ? copiedLabel : label) : null}
      </Button>
    </Tooltip>
  )
}

export type RingGaugeProps = {
  percent: number
  size?: number
  strokeWidth?: number
  label?: ReactNode
  sublabel?: ReactNode
  tone?: Exclude<BentoTone, 'neutral'>
}

const RING_TONE_CLASS: Record<Exclude<BentoTone, 'neutral'>, string> = {
  primary: '',
  cyan: styles.ringArcCyan,
  success: styles.ringArcSuccess,
  warning: styles.ringArcWarning,
  error: styles.ringArcError,
  violet: styles.ringArcViolet,
}

/** SVG 精密圆环仪表盘（用于任务设备命中率、实时进度与配额可视化） */
export function RingGauge({
  percent,
  size = 84,
  strokeWidth = 7,
  label,
  sublabel,
  tone = 'primary',
}: RingGaugeProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)
  const arcClass = [styles.ringArc, RING_TONE_CLASS[tone]].filter(Boolean).join(' ')

  return (
    <div className={styles.ringGauge} style={{ width: size, height: size }}>
      <svg width={size} height={size} className={styles.ringSvg} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className={styles.ringTrack}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={arcClass}
        />
      </svg>
      <div className={styles.ringCenter}>
        <span className={styles.ringValue}>{label ?? `${Math.round(clamped)}%`}</span>
        {sublabel && <span className={styles.ringSublabel}>{sublabel}</span>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- 交互列表与主题切换

export function SelectableList<T>({
  items,
  selectedKey,
  getKey,
  renderLabel,
  renderExtra,
  onSelect,
  emptyText,
}: {
  items: T[]
  selectedKey: string | null
  getKey: (item: T) => string
  renderLabel: (item: T) => ReactNode
  renderExtra?: (item: T) => ReactNode
  onSelect: (key: string) => void
  emptyText: string
}) {
  if (items.length === 0) return <EmptyState title={emptyText} />
  return (
    <div className={styles.selectableList} role="listbox">
      {items.map((item) => {
        const key = getKey(item)
        const active = key === selectedKey
        return (
          <button
            key={key}
            type="button"
            role="option"
            aria-selected={active}
            className={`${styles.selectRow} ${active ? styles.selectRowActive : ''}`}
            onClick={() => onSelect(key)}
          >
            <span>{renderLabel(item)}</span>
            {renderExtra?.(item)}
          </button>
        )
      })}
    </div>
  )
}

export function ThemeToggle() {
  const { mode, setMode } = useTheme()
  return (
    <Segmented
      size="small"
      value={mode}
      onChange={(value) => setMode(value as ThemeMode)}
      options={[
        { value: 'light', icon: <SunOutlined />, title: '浅色模式' },
        { value: 'system', icon: <DesktopOutlined />, title: '跟随系统' },
        { value: 'dark', icon: <MoonOutlined />, title: '深色模式' },
      ]}
    />
  )
}
