import {
  CheckCircleFilled,
  CloseCircleFilled,
  DownloadOutlined,
  ExclamationCircleFilled,
  LockOutlined,
  MailOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import {
  App as AntApp,
  Breadcrumb,
  Button,
  Grid,
  Input,
  Progress,
  Result,
  Segmented,
  Steps,
  Tag,
  Tooltip,
} from 'antd'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { WordDocIcon } from '../components/brand/BrandGraphics'
import {
  CopyTextButton,
  EmptyState,
  LiveIndicator,
  PageSkeleton,
  StatusTag,
  TimeText,
} from '../components/common'
import { SendEmailModal } from '../components/SendEmailModal'
import { usePolling } from '../hooks/usePolling'
import { ApiError, isUnauthorized, request } from '../lib/api'
import { formatBytes, formatDuration } from '../lib/format'
import {
  isActiveStatus,
  isWeeklyReportFileName,
  resolveJobSystemLabels,
  resolveSystemPeriodBadge,
} from '../lib/job'
import type { AuditDeviceItem, Job, SystemAuditGroup } from '../lib/types'
import styles from './TaskDetailPage.module.css'

type AuditFilterMode = 'all' | 'failed'

function isMonthlyReportFile(fileName: string, matchedGroup?: SystemAuditGroup): boolean {
  if (matchedGroup?.system_key === '5GTob月巡检') return true
  return fileName.includes('月巡检') || fileName.includes('5GToB')
}

/**
 * 将生成的 .docx 报告文件名与 audit_summary 中的对应系统分组精确关联：
 * 优先匹配月巡检与 5GToB（防止其大写子串被 TOB 误截获），其次按中文名/英文 Key 前缀与包含关系匹配。
 */
function matchFileAuditGroup(
  fileName: string,
  groups: SystemAuditGroup[] | null | undefined,
): SystemAuditGroup | undefined {
  if (!groups || groups.length === 0) return undefined
  const baseName = fileName.replace(/\.docx?$/i, '')
  const upperBase = baseName.toUpperCase()

  if (baseName.includes('月巡检') || upperBase.includes('5GTOB')) {
    const monthlyHit = groups.find(
      (g) =>
        g.system_key === '5GTob月巡检' ||
        g.display_name.includes('5GToB') ||
        g.display_name.includes('月巡检'),
    )
    if (monthlyHit) return monthlyHit
  }

  // 1. 中文显示名前缀或完整包含（按长度降序优先匹配更具体的系统名）
  const byDisplayLength = [...groups].sort(
    (a, b) => b.display_name.length - a.display_name.length,
  )
  for (const group of byDisplayLength) {
    if (group.display_name && baseName.startsWith(group.display_name)) {
      return group
    }
  }
  for (const group of byDisplayLength) {
    if (group.display_name && baseName.includes(group.display_name)) {
      return group
    }
  }

  // 2. 系统英文 Key 前缀匹配（如 TOC2026-12-03日巡检报告.docx / TOB2026-12-03日巡检报告.docx）
  const byKeyLength = [...groups].sort((a, b) => b.system_key.length - a.system_key.length)
  for (const group of byKeyLength) {
    const keyUpper = group.system_key.toUpperCase()
    if (keyUpper && upperBase.startsWith(keyUpper)) {
      return group
    }
  }

  return undefined
}

function resolveViaColor(via: string): 'cyan' | 'blue' | 'green' | 'purple' | 'default' {
  const lower = via.toLowerCase()
  if (lower.includes('ip')) return 'cyan'
  if (lower.includes('prompt') || lower.includes('提示符')) return 'blue'
  if (lower.includes('host') || lower.includes('主机') || lower.includes('名')) return 'green'
  if (via) return 'purple'
  return 'default'
}

function formatFailureReason(item: AuditDeviceItem): string {
  if (item.status === 'error') {
    return item.raw || '报告构建或保存阶段异常'
  }
  if (item.raw) {
    // 提炼更易读的说明并保留原始线索
    return `未匹配到采集日志 · ${item.raw.replace(/^×\s*\[\d+\]\s*/, '')}`
  }
  return '未在采集包中匹配到对应主机或管理 IP 的日志文件'
}

export function TaskDetailPage() {
  const { jobId = '' } = useParams()
  const navigate = useNavigate()
  const { message } = AntApp.useApp()
  const screens = Grid.useBreakpoint()

  const [job, setJob] = useState<Job | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [emailModalOpen, setEmailModalOpen] = useState(false)
  const [loadStopped, setLoadStopped] = useState(false)
  const [auditFilter, setAuditFilter] = useState<AuditFilterMode>('all')
  const [auditSearch, setAuditSearch] = useState('')
  const [manualExpandedKeys, setManualExpandedKeys] = useState<string[] | null>(null)
  const [, setDurationTick] = useState(0)

  const failureCount = useRef(0)
  const errorNotified = useRef(false)

  const load = async (options?: { manual?: boolean }) => {
    if (options?.manual) {
      setRefreshing(true)
    }
    try {
      const data = await request<Job>(`/jobs/${jobId}`)
      failureCount.current = 0
      errorNotified.current = false
      setJob(data)
      setLoadStopped(false)
    } catch (error) {
      if (isUnauthorized(error)) {
        setLoadStopped(true)
        return
      }
      failureCount.current += 1
      const terminal = error instanceof ApiError && [403, 404].includes(error.status)
      if (terminal || failureCount.current >= 3) {
        setLoadStopped(true)
      }
      if (!errorNotified.current) {
        errorNotified.current = true
        message.error(error instanceof Error ? error.message : '加载任务详情失败')
      }
    } finally {
      setLoading(false)
      if (options?.manual) {
        setRefreshing(false)
      }
    }
  }

  const jobIsActive = Boolean(job && isActiveStatus(job.status))
  usePolling(load, !loadStopped && (!job || jobIsActive), 3000)

  // 运行中任务实时跳秒刷新执行耗时
  useEffect(() => {
    if (!jobIsActive) return
    const timer = window.setInterval(() => {
      setDurationTick((prev) => prev + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [jobIsActive])

  // 排序后的审计分组（failed_count > 0 的异常系统排在最前）
  const sortedAuditGroups = useMemo<SystemAuditGroup[]>(() => {
    if (!job?.audit_summary || job.audit_summary.length === 0) return []
    return [...job.audit_summary].sort((a, b) => {
      const aHasFail = a.failed_count > 0 ? 1 : 0
      const bHasFail = b.failed_count > 0 ? 1 : 0
      if (aHasFail !== bHasFail) return bHasFail - aHasFail
      if (b.failed_count !== a.failed_count) return b.failed_count - a.failed_count
      return 0
    })
  }, [job?.audit_summary])

  const auditTotals = useMemo(() => {
    let matched = 0
    let failed = 0
    for (const group of sortedAuditGroups) {
      matched += group.matched_count
      failed += group.failed_count
    }
    const total = matched + failed
    const hitRate = total > 0 ? Math.round((matched / total) * 100) : 100
    return {
      systems: sortedAuditGroups.length,
      matched,
      failed,
      total,
      hitRate,
    }
  }, [sortedAuditGroups])

  // 默认展开前 3 个存在失败项的异常系统；若零异常则默认展开首个有设备明细的系统
  const defaultExpandedKeys = useMemo(() => {
    const failedKeys = sortedAuditGroups
      .filter((g) => g.failed_count > 0)
      .slice(0, 3)
      .map((g) => g.system_key)
    if (failedKeys.length > 0) return failedKeys
    const firstWithItems = sortedAuditGroups.find((g) => g.items.length > 0)
    return firstWithItems ? [firstWithItems.system_key] : []
  }, [sortedAuditGroups])

  const normalizedSearch = auditSearch.trim().toLowerCase()

  const filteredAuditGroups = useMemo(() => {
    return sortedAuditGroups
      .map((group) => {
        // 先按异常态置顶排序明细（status !== 'matched' 置顶，同状态按槽位升序）
        const orderedItems = [...group.items].sort((a, b) => {
          const aAbnormal = a.status !== 'matched' ? 1 : 0
          const bAbnormal = b.status !== 'matched' ? 1 : 0
          if (aAbnormal !== bAbnormal) return bAbnormal - aAbnormal
          return a.index - b.index
        })

        const visibleItems = orderedItems.filter((item) => {
          if (auditFilter === 'failed' && item.status === 'matched') {
            return false
          }
          if (!normalizedSearch) return true
          const haystack = [
            item.host,
            item.template_host,
            item.ip,
            item.log_file,
            item.via,
            item.raw,
            group.display_name,
            group.system_key,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          return haystack.includes(normalizedSearch)
        })

        return {
          group,
          visibleItems,
        }
      })
      .filter(({ group, visibleItems }) => {
        if (auditFilter === 'failed') {
          return visibleItems.length > 0 || (group.failed_count > 0 && !normalizedSearch)
        }
        if (normalizedSearch) {
          const groupMatch =
            group.display_name.toLowerCase().includes(normalizedSearch) ||
            group.system_key.toLowerCase().includes(normalizedSearch)
          return visibleItems.length > 0 || (groupMatch && group.items.length === 0)
        }
        return true
      })
  }, [sortedAuditGroups, auditFilter, normalizedSearch])

  const effectiveExpandedSet = useMemo(() => {
    // 搜索词激活或仅看异常项时，若用户未主动折叠则自动展开所有匹配分组方便排障
    if (manualExpandedKeys !== null) {
      return new Set(manualExpandedKeys)
    }
    if (normalizedSearch || auditFilter === 'failed') {
      return new Set(filteredAuditGroups.map((entry) => entry.group.system_key))
    }
    return new Set(defaultExpandedKeys)
  }, [manualExpandedKeys, normalizedSearch, auditFilter, filteredAuditGroups, defaultExpandedKeys])

  const toggleGroupExpand = (systemKey: string) => {
    const next = new Set(effectiveExpandedSet)
    if (next.has(systemKey)) {
      next.delete(systemKey)
    } else {
      next.add(systemKey)
    }
    setManualExpandedKeys(Array.from(next))
  }

  if (loading && !job) {
    return <PageSkeleton cards={4} rows={6} showHero />
  }

  if (!job) {
    return (
      <Result
        status="404"
        title="巡检任务不存在或无权访问"
        subTitle={`未能找到编号为 ${jobId} 的任务记录，可能已被管理员清理。`}
        extra={
          <Button type="primary" onClick={() => navigate('/dashboard')}>
            返回态势工作台
          </Button>
        }
      />
    )
  }

  const canSendEmail = job.status === 'completed' && job.generated_files.length > 0
  const reached = job.timeline.filter((item) => item.active).length
  const steps = job.timeline.map((item, index) => ({
    title: item.title,
    content: item.description,
    status:
      index < reached - 1
        ? ('finish' as const)
        : index === reached - 1
          ? job.status === 'failed'
            ? ('error' as const)
            : job.status === 'completed'
              ? ('finish' as const)
              : ('process' as const)
          : ('wait' as const),
  }))

  const scopeLabels = resolveJobSystemLabels(job)
  const hasAuditSummary = sortedAuditGroups.length > 0

  const rateToneClass =
    auditTotals.failed === 0
      ? styles.metaRateOk
      : auditTotals.hitRate >= 80
        ? styles.metaRateWarn
        : styles.metaRateFail

  const auditStrokeColor =
    auditTotals.failed === 0
      ? 'var(--app-success)'
      : auditTotals.hitRate >= 80
        ? 'var(--app-warning)'
        : 'var(--app-error)'

  return (
    <div className={styles.pageStack}>
      {/* 1. 顶部任务英雄状态舱（Job Hero Pod）+ 六步流水线 */}
      <section className={styles.heroPod}>
        <div className={styles.heroTop}>
          <div className={styles.heroHeaderBar}>
            <div className={styles.heroHeaderLeft}>
              <Breadcrumb
                items={[
                  { title: <Link to="/dashboard">态势工作台</Link> },
                  { title: '任务诊断与交付中心' },
                ]}
              />

              <div className={styles.heroIdentity}>
                <div className={styles.heroTitleRow}>
                  <h1 className={styles.heroJobId}>{job.id}</h1>
                  <CopyTextButton text={job.id} tooltip="复制任务 ID" />
                  <StatusTag status={job.status} label={job.status_label} />
                  {jobIsActive && <LiveIndicator active label="3s 实时追踪" />}
                </div>
                <p className={styles.heroStageText}>
                  {job.status_detail || '巡检任务已载入'}
                </p>
              </div>
            </div>

            <div className={styles.heroActionRow}>
              <Button
                type="primary"
                icon={<DownloadOutlined />}
                href={job.bundle_download_url ?? undefined}
                disabled={!job.bundle_available || !job.bundle_download_url}
              >
                下载 ZIP 整包
              </Button>
              <Button
                icon={<MailOutlined />}
                disabled={!canSendEmail}
                onClick={() => setEmailModalOpen(true)}
              >
                邮件白名单分发
              </Button>
              <Tooltip title="手动刷新任务状态">
                <Button
                  icon={<ReloadOutlined spin={refreshing} />}
                  aria-label="刷新任务详情"
                  onClick={() => void load({ manual: true })}
                >
                  刷新
                </Button>
              </Tooltip>
            </div>
          </div>

          <div className={styles.metaGrid}>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>提交人</span>
              <span className={styles.metaValue}>{job.username || '本地工作站'}</span>
            </div>

            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>报告日期</span>
              <span className={`${styles.metaValue} ${styles.metaMono}`}>
                {job.report_date || '—'}
              </span>
            </div>

            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>执行耗时</span>
              <div className={styles.metaValue}>
                <span className={styles.metaMono}>
                  {formatDuration(job.started_at, job.finished_at)}
                </span>
                <span className={styles.metaSubtle}>
                  (<TimeText value={job.finished_at ?? job.created_at} />)
                </span>
              </div>
            </div>

            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>交付报告</span>
              <span className={`${styles.metaValue} ${styles.metaMono}`}>
                {job.generated_files.length} 份 DOCX
              </span>
            </div>

            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>设备匹配命中率</span>
              {jobIsActive ? (
                <div className={styles.metaValue}>
                  <span className={`${styles.metaMono} ${styles.metaRateActive}`}>
                    {job.progress}%
                  </span>
                  <span className={styles.metaSubtle}>执行中</span>
                </div>
              ) : hasAuditSummary && auditTotals.total > 0 ? (
                <div className={styles.metaValue}>
                  <span className={`${styles.metaMono} ${rateToneClass}`}>
                    {auditTotals.hitRate}% ({auditTotals.matched}/{auditTotals.total})
                  </span>
                  {auditTotals.failed > 0 ? (
                    <span
                      className={`${styles.metaRateBadge} ${
                        auditTotals.hitRate >= 80
                          ? styles.metaRateBadgeWarn
                          : styles.metaRateBadgeFail
                      }`}
                    >
                      缺 {auditTotals.failed}
                    </span>
                  ) : (
                    <span className={`${styles.metaRateBadge} ${styles.metaRateBadgeOk}`}>
                      全命中
                    </span>
                  )}
                </div>
              ) : hasAuditSummary ? (
                <span className={`${styles.metaValue} ${styles.metaRateDynamic}`}>
                  按实到生成
                </span>
              ) : job.status === 'failed' ? (
                <span className={`${styles.metaValue} ${styles.metaMono} ${styles.metaRateFail}`}>
                  中断 ({job.progress}%)
                </span>
              ) : (
                <span className={`${styles.metaValue} ${styles.metaSubtle}`}>暂无审计</span>
              )}
            </div>

            <div className={`${styles.metaItemFull} ${styles.metaSplitRow}`}>
              <div className={styles.metaScopeCol}>
                <span className={styles.metaLabel}>巡检生成范围</span>
                <div className={styles.scopeCapsules}>
                  {job.locked_versions && job.locked_versions.length > 0
                    ? job.locked_versions.map((lv) => (
                        <span
                          key={`${lv.system_key}-${lv.version}`}
                          className={`${styles.scopeTag} ${styles.scopeTagLocked}`}
                        >
                          <LockOutlined />
                          <span>{lv.display_name || lv.system_key}</span>
                          <span className={styles.lockedVerCode}>v{lv.version}</span>
                        </span>
                      ))
                    : scopeLabels.map((label) => {
                        const isAll = job.selected_systems.length === 0
                        const isMonthly =
                          label.includes('5GToB') || label.includes('月巡检')
                        const tagClass = isAll
                          ? `${styles.scopeTag} ${styles.scopeTagAll}`
                          : isMonthly
                            ? `${styles.scopeTag} ${styles.scopeTagMonthly}`
                            : styles.scopeTag
                        return (
                          <span key={label} className={tagClass}>
                            {label}
                          </span>
                        )
                      })}
                </div>
              </div>

              <div className={styles.metaLogRootCol}>
                <span className={styles.metaLabel}>日志根目录</span>
                {job.log_root ? (
                  <div className={styles.logRootRow}>
                    <Tooltip title={job.log_root}>
                      <span className={styles.logRootText}>{job.log_root}</span>
                    </Tooltip>
                    <CopyTextButton text={job.log_root} tooltip="复制日志根目录路径" />
                  </div>
                ) : (
                  <span className={styles.metaSubtle}>—</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {(steps.length > 0 || jobIsActive) && (
          <div className={styles.pipelineDock}>
            {jobIsActive && (
              <div className={styles.pipelineProgressWrap}>
                <Progress percent={job.progress} size="small" status="active" />
              </div>
            )}
            {steps.length > 0 && (
              <Steps
                size="small"
                orientation={screens.xl ? 'horizontal' : 'vertical'}
                items={steps}
              />
            )}
          </div>
        )}

        {(job.status === 'failed' || Boolean(job.error_message)) && (
          <div className={styles.errorBanner} role="alert">
            <div className={styles.errorBannerMain}>
              <ExclamationCircleFilled className={styles.errorBannerIcon} />
              <div className={styles.errorBannerContent}>
                <span className={styles.errorBannerTitle}>任务执行异常阻断诊断</span>
                <span className={styles.errorBannerDetail}>
                  {job.error_message || job.status_detail || '执行过程中发生未预期错误'}
                </span>
              </div>
            </div>
            {(job.error_message || job.status_detail) && (
              <CopyTextButton
                text={job.error_message || job.status_detail}
                label="复制错误"
                tooltip="复制完整错误诊断文本"
              />
            )}
          </div>
        )}
      </section>

      {/* 2. 报告交付物画廊（Deliverables Gallery） */}
      <section className={styles.sectionCard}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitleGroup}>
            <h2 className={styles.sectionTitle}>报告交付物画廊</h2>
            <span className={styles.sectionCountPill}>
              {job.generated_files.length} 份 DOCX
            </span>
          </div>
        </div>

        <div className={styles.sectionBody}>
          {job.generated_files.length === 0 ? (
            <EmptyState
              icon={jobIsActive ? <SyncOutlined spin /> : undefined}
              title={jobIsActive ? '正在生成巡检报告文档…' : '尚未生成报告交付物'}
              description={
                jobIsActive
                  ? '报告构建完成后将在此展示各系统 .docx 文档卡片与单份下载入口。'
                  : '当前任务无可用输出文档，请检查任务执行状态或审计日志。'
              }
            />
          ) : (
            <div className={styles.deliverableGrid}>
              {job.generated_files.map((item) => {
                const matchedGroup = matchFileAuditGroup(item.name, job.audit_summary)
                const monthly = isMonthlyReportFile(item.name, matchedGroup)
                const weekly = isWeeklyReportFileName(item.name)
                const sizeLabel =
                  item.size ||
                  (typeof item.size_bytes === 'number'
                    ? formatBytes(item.size_bytes)
                    : 'Word 报告')

                let auditBadgeNode = null
                if (matchedGroup) {
                  const groupTotal =
                    matchedGroup.matched_count + matchedGroup.failed_count
                  if (groupTotal === 0) {
                    auditBadgeNode = (
                      <span
                        className={`${styles.auditMatchBadge} ${styles.badgeDynamic}`}
                      >
                        按实到生成
                      </span>
                    )
                  } else if (matchedGroup.failed_count === 0) {
                    auditBadgeNode = (
                      <span
                        className={`${styles.auditMatchBadge} ${styles.badgeAllHit}`}
                      >
                        {matchedGroup.matched_count}/{groupTotal} 命中
                      </span>
                    )
                  } else {
                    auditBadgeNode = (
                      <span
                        className={`${styles.auditMatchBadge} ${styles.badgeHasMiss}`}
                      >
                        {matchedGroup.matched_count}/{groupTotal} · 缺{' '}
                        {matchedGroup.failed_count} 台
                      </span>
                    )
                  }
                }

                return (
                  <div key={item.name} className={styles.docCard}>
                    <div className={styles.docCardLeft}>
                      <span className={styles.docIconBox}>
                        <WordDocIcon size={28} monthly={monthly} />
                      </span>
                      <div className={styles.docMeta}>
                        <Tooltip title={item.name}>
                          <span className={styles.docName}>{item.name}</span>
                        </Tooltip>
                        <div className={styles.docSubRow}>
                          <span className={styles.docSizeText}>{sizeLabel}</span>
                          {weekly && (
                            <Tag color="geekblue" variant="filled">
                              周巡检
                            </Tag>
                          )}
                          {auditBadgeNode}
                        </div>
                      </div>
                    </div>
                    <Button
                      size="small"
                      icon={<DownloadOutlined />}
                      href={item.download_url}
                    >
                      下载
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* 3. 设备匹配审计诊断台（Device Match Audit Console） */}
      <section className={styles.sectionCard}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitleGroup}>
            <h2 className={styles.sectionTitle}>设备匹配审计诊断台</h2>
            {hasAuditSummary &&
              (auditTotals.total > 0 ? (
                <>
                  <span className={styles.sectionCountPill}>
                    命中 {auditTotals.matched} / {auditTotals.total} 台 ({auditTotals.hitRate}%)
                  </span>
                  <div className={styles.auditHeaderProgress}>
                    <Progress
                      percent={auditTotals.hitRate}
                      size={[108, 6]}
                      showInfo={false}
                      strokeColor={auditStrokeColor}
                    />
                  </div>
                  {auditTotals.failed > 0 ? (
                    <Tag
                      color={auditTotals.hitRate >= 80 ? 'warning' : 'error'}
                      variant="filled"
                    >
                      缺 {auditTotals.failed} 台
                    </Tag>
                  ) : (
                    <Tag color="success" variant="filled">
                      全部命中
                    </Tag>
                  )}
                </>
              ) : (
                <span className={styles.sectionCountPill}>按实到日志动态匹配</span>
              ))}
          </div>
          {hasAuditSummary && (
            <div>
              <Button
                type="text"
                size="small"
                onClick={() =>
                  setManualExpandedKeys(
                    effectiveExpandedSet.size === filteredAuditGroups.length
                      ? []
                      : filteredAuditGroups.map((g) => g.group.system_key),
                  )
                }
              >
                {effectiveExpandedSet.size === filteredAuditGroups.length &&
                filteredAuditGroups.length > 0
                  ? '全部收起'
                  : '全部展开'}
              </Button>
            </div>
          )}
        </div>

        {!hasAuditSummary ? (
          <div className={styles.sectionBody}>
            <EmptyState
              icon={jobIsActive ? <SyncOutlined spin /> : undefined}
              title={
                jobIsActive
                  ? '等待设备交叉审计引擎输出明细…'
                  : '暂无逐设备匹配审计记录'
              }
              description={
                jobIsActive
                  ? '巡检引擎正在对设备 IP、模板表头与 CLI 提示符进行交叉比对，完成后将自动刷新。'
                  : '该任务为无固定设备清单系统或早期历史归档记录，未保存结构化设备匹配明细。'
              }
            />
          </div>
        ) : (
          <>
            <div className={styles.auditToolbar}>
              <div className={styles.auditSummaryPills}>
                <span className={styles.summaryStatPill}>
                  <span>审计系统数</span>
                  <span className={styles.summaryStatNum}>{auditTotals.systems}</span>
                </span>
                <span className={styles.summaryStatPill}>
                  <span>命中设备数</span>
                  <span className={`${styles.summaryStatNum} ${styles.summaryStatOk}`}>
                    {auditTotals.matched}
                  </span>
                </span>
                <span className={styles.summaryStatPill}>
                  <span>匹配失败数</span>
                  <span
                    className={`${styles.summaryStatNum} ${
                      auditTotals.failed > 0 ? styles.summaryStatFail : ''
                    }`}
                  >
                    {auditTotals.failed}
                  </span>
                </span>
              </div>

              <div className={styles.auditControls}>
                <Segmented
                  value={auditFilter}
                  onChange={(val) => {
                    setAuditFilter(val as AuditFilterMode)
                    setManualExpandedKeys(null)
                  }}
                  options={[
                    { value: 'all', label: '全部明细' },
                    {
                      value: 'failed',
                      label: (
                        <span className={styles.failedSegLabel}>
                          <span>仅看异常项</span>
                          <span className={styles.failedSegCount}>
                            {auditTotals.failed}
                          </span>
                        </span>
                      ),
                    },
                  ]}
                />
                <Input
                  allowClear
                  className={styles.auditSearch}
                  prefix={<SearchOutlined />}
                  placeholder="过滤主机名、IP 或日志名…"
                  value={auditSearch}
                  onChange={(e) => {
                    setAuditSearch(e.target.value)
                    setManualExpandedKeys(null)
                  }}
                />
              </div>
            </div>

            {filteredAuditGroups.length === 0 ? (
              <div className={styles.sectionBody}>
                <EmptyState
                  title={
                    auditFilter === 'failed' && !normalizedSearch
                      ? '全部设备均已成功匹配，零异常项'
                      : '未找到匹配的设备审计项'
                  }
                  description={
                    auditFilter === 'failed' && !normalizedSearch
                      ? '当前任务所有受检设备日志均已精准命中，无需排障。'
                      : '请尝试清空过滤关键词或切回「全部明细」视图。'
                  }
                  action={
                    (auditFilter === 'failed' || Boolean(normalizedSearch)) && (
                      <Button
                        size="small"
                        onClick={() => {
                          setAuditFilter('all')
                          setAuditSearch('')
                          setManualExpandedKeys(null)
                        }}
                      >
                        显示全部审计明细
                      </Button>
                    )
                  }
                />
              </div>
            ) : (
              <div className={styles.auditGroupStack}>
                {filteredAuditGroups.map(({ group, visibleItems }) => {
                  const expanded = effectiveExpandedSet.has(group.system_key)
                  const groupTotal = group.matched_count + group.failed_count
                  const hitWidth =
                    groupTotal > 0 ? (group.matched_count / groupTotal) * 100 : 100
                  const failWidth =
                    groupTotal > 0 ? (group.failed_count / groupTotal) * 100 : 0
                  const periodBadge = resolveSystemPeriodBadge({
                    key: group.system_key,
                    unconfigured_hosts: groupTotal === 0 && group.items.length === 0,
                  })
                  const cardClass =
                    group.failed_count > 0
                      ? `${styles.auditGroupCard} ${styles.auditGroupCardAlert}`
                      : styles.auditGroupCard

                  return (
                    <div key={group.system_key} className={cardClass}>
                      <button
                        type="button"
                        className={styles.auditGroupHeader}
                        aria-expanded={expanded}
                        onClick={() => toggleGroupExpand(group.system_key)}
                      >
                        <div className={styles.groupHeaderLeft}>
                          <RightOutlined
                            className={`${styles.chevronIcon} ${
                              expanded ? styles.chevronExpanded : ''
                            }`}
                          />
                          <span className={styles.groupDisplayName}>
                            {group.display_name || group.system_key}
                          </span>
                          <span className={styles.groupSysKey}>{group.system_key}</span>
                          <Tag
                            variant="filled"
                            color={
                              periodBadge.tone === 'violet'
                                ? 'purple'
                                : periodBadge.tone === 'cyan'
                                  ? 'cyan'
                                  : 'blue'
                            }
                          >
                            {periodBadge.label}
                          </Tag>
                        </div>

                        <div className={styles.groupHeaderRight}>
                          <span className={styles.groupCountHit}>
                            √ 命中 {group.matched_count}
                          </span>
                          {group.failed_count > 0 ? (
                            <span className={styles.groupCountMiss}>
                              × 失败 {group.failed_count}
                            </span>
                          ) : (
                            <span className={styles.groupCountZero}>0 异常</span>
                          )}
                          <span className={styles.miniRatioTrack} aria-hidden="true">
                            <span
                              className={styles.miniRatioHit}
                              style={{ width: `${hitWidth}%` }}
                            />
                            {failWidth > 0 && (
                              <span
                                className={styles.miniRatioFail}
                                style={{ width: `${failWidth}%` }}
                              />
                            )}
                          </span>
                        </div>
                      </button>

                      {expanded &&
                        (group.items.length === 0 ? (
                          <div className={styles.dynamicAuditNote}>
                            该系统无固定主机槽位配置，已根据采集包内实到日志文件动态填充并输出巡检报告。
                          </div>
                        ) : (
                          <div className={styles.auditItemList}>
                            {visibleItems.map((item, idx) => {
                              const isMatched = item.status === 'matched'
                              const slotText =
                                item.index > 0
                                  ? `[${String(item.index).padStart(2, '0')}]`
                                  : '[SYS]'
                              const primaryHost =
                                item.host || item.template_host || '未命名网元'
                              const showTemplateSub =
                                Boolean(item.template_host) &&
                                Boolean(item.host) &&
                                item.template_host !== item.host

                              return (
                                <div
                                  key={`${group.system_key}-${item.index}-${idx}`}
                                  className={`${styles.auditItemRow} ${
                                    !isMatched ? styles.auditItemFailed : ''
                                  }`}
                                >
                                  <div
                                    className={`${styles.slotCell} ${
                                      isMatched ? styles.slotOk : styles.slotFail
                                    }`}
                                  >
                                    {isMatched ? (
                                      <CheckCircleFilled />
                                    ) : (
                                      <CloseCircleFilled />
                                    )}
                                    <span>{slotText}</span>
                                  </div>

                                  <div className={styles.hostCell}>
                                    <span className={styles.hostPrimary}>
                                      {primaryHost}
                                    </span>
                                    {showTemplateSub && (
                                      <span className={styles.hostSecondary}>
                                        模板标识：{item.template_host}
                                      </span>
                                    )}
                                  </div>

                                  <div className={styles.ipCell}>
                                    {item.ip ? (
                                      <>
                                        <span>{item.ip}</span>
                                        <CopyTextButton
                                          text={item.ip}
                                          tooltip={`复制管理 IP ${item.ip}`}
                                        />
                                      </>
                                    ) : (
                                      <span className={styles.ipEmpty}>未记录 IP</span>
                                    )}
                                  </div>

                                  <div className={styles.evidenceCell}>
                                    {isMatched ? (
                                      <>
                                        <Tooltip title={item.log_file}>
                                          <span className={styles.logFileText}>
                                            {item.log_file || '已匹配日志文件'}
                                          </span>
                                        </Tooltip>
                                        <Tag
                                          variant="filled"
                                          color={resolveViaColor(item.via)}
                                        >
                                          {item.via || '交叉命中'}
                                        </Tag>
                                      </>
                                    ) : (
                                      <span className={styles.failReasonText}>
                                        {formatFailureReason(item)}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        ))}
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </section>

      <SendEmailModal
        open={emailModalOpen}
        jobId={job.id}
        files={job.generated_files}
        onCancel={() => setEmailModalOpen(false)}
      />
    </div>
  )
}
