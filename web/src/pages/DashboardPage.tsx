import {
  AppstoreOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FilterOutlined,
  LockOutlined,
  NotificationOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import {
  App as AntApp,
  Button,
  Input,
  Progress,
  Segmented,
  Table,
  Tooltip,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { WordDocIcon } from '../components/brand/BrandGraphics'
import {
  BentoStatCard,
  EmptyState,
  LiveIndicator,
  StatusTag,
  TimeText,
} from '../components/common'
import { usePolling } from '../hooks/usePolling'
import { isUnauthorized, request } from '../lib/api'
import { formatDuration } from '../lib/format'
import {
  canDeleteJob,
  isActiveStatus,
  resolveJobSystemLabels,
  resolveProgressStatus,
} from '../lib/job'
import type { Announcement, Job, JobPage, JobStats, User } from '../lib/types'
import styles from './DashboardPage.module.css'

const PAGE_SIZE = 12
const ANNOUNCEMENT_DISMISSED_KEY = 'inspection.announcement.dismissed'

type StatusFilter = '' | 'active' | 'completed' | 'failed'

function readDismissedAnnouncement(): string {
  try {
    return window.localStorage.getItem(ANNOUNCEMENT_DISMISSED_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeDismissedAnnouncement(value: string): void {
  try {
    if (value) {
      window.localStorage.setItem(ANNOUNCEMENT_DISMISSED_KEY, value)
    } else {
      window.localStorage.removeItem(ANNOUNCEMENT_DISMISSED_KEY)
    }
  } catch {
    /* 忽略受限环境下的 localStorage 写入异常 */
  }
}

function renderScopeCapsules(job: Job, maxVisible = 3) {
  if (job.locked_versions && job.locked_versions.length > 0) {
    const visible = job.locked_versions.slice(0, maxVisible)
    const rest = job.locked_versions.slice(maxVisible)
    const fullText = job.locked_versions
      .map((v) => `${v.display_name || v.system_key} v${v.version}`)
      .join('、')

    return (
      <div className={styles.scopeGroup}>
        {visible.map((item) => (
          <Tooltip
            key={`${item.system_key}-${item.version}`}
            title={`严格校验批次 · ${item.display_name || item.system_key} (v${item.version})`}
          >
            <span className={`${styles.scopePill} ${styles.scopePillLocked}`}>
              <LockOutlined />
              <span>{item.display_name || item.system_key}</span>
              <span className={styles.versionTag}>v{item.version}</span>
            </span>
          </Tooltip>
        ))}
        {rest.length > 0 && (
          <Tooltip title={fullText}>
            <span className={styles.scopeMorePill}>+{rest.length}</span>
          </Tooltip>
        )}
      </div>
    )
  }

  const labels = resolveJobSystemLabels(job)
  const isAllSystems = job.selected_systems.length === 0

  if (isAllSystems) {
    return (
      <div className={styles.scopeGroup}>
        <span className={`${styles.scopePill} ${styles.scopePillAll}`}>{labels[0]}</span>
      </div>
    )
  }

  const visible = labels.slice(0, maxVisible)
  const rest = labels.slice(maxVisible)

  return (
    <div className={styles.scopeGroup}>
      {visible.map((label) => {
        const isMonthly = label.includes('5GToB') || label.includes('月巡检')
        const pillClass = isMonthly
          ? `${styles.scopePill} ${styles.scopePillMonthly}`
          : styles.scopePill
        return (
          <Tooltip key={label} title={label}>
            <span className={pillClass}>{label}</span>
          </Tooltip>
        )
      })}
      {rest.length > 0 && (
        <Tooltip title={labels.join('、')}>
          <span className={styles.scopeMorePill}>+{rest.length}</span>
        </Tooltip>
      )}
    </div>
  )
}

export function DashboardPage({
  user,
  localMode,
}: {
  user: User | null
  localMode: boolean
}) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [spotlightJobs, setSpotlightJobs] = useState<Job[]>([])
  const [stats, setStats] = useState<JobStats>({
    total: 0,
    active: 0,
    completed: 0,
    failed: 0,
  })
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('')
  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const [dismissedAnnouncement, setDismissedAnnouncement] = useState<string>(
    readDismissedAnnouncement,
  )
  const [reopenedAnnouncement, setReopenedAnnouncement] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [updatedAt, setUpdatedAt] = useState('')
  const [, setDurationTick] = useState(0)

  const requestSeqRef = useRef(0)
  const lastCompletedAtRef = useRef(0)
  const { message, modal } = AntApp.useApp()
  const navigate = useNavigate()

  const isAdmin = localMode || Boolean(user?.is_admin)

  // 300ms 防抖搜索关键词并重置页码
  useEffect(() => {
    const trimmed = searchInput.trim()
    if (trimmed === debouncedQuery) return
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed)
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput, debouncedQuery])

  const fetchDashboard = useCallback(
    async (
      targetPage: number,
      targetStatus: StatusFilter,
      targetQuery: string,
      options?: { silent?: boolean },
    ) => {
      const reqId = ++requestSeqRef.current
      if (!options?.silent) {
        setLoading(true)
      }

      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          page_size: String(PAGE_SIZE),
        })
        if (targetStatus) params.set('status', targetStatus)
        if (targetQuery) params.set('q', targetQuery)

        const [jobsData, announcementData] = await Promise.all([
          request<JobPage>(`/jobs?${params.toString()}`),
          request<Announcement>('/announcements'),
        ])
        if (reqId !== requestSeqRef.current) return

        setJobs(jobsData.items)
        setStats(jobsData.stats)
        setPage(jobsData.page)
        setTotal(jobsData.total)
        setAnnouncement(announcementData.content ?? '')
        setUpdatedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
        lastCompletedAtRef.current = Date.now()

        // 同步活动任务实时监控舱数据
        const activeInList = jobsData.items.filter((item) => isActiveStatus(item.status))
        if (jobsData.stats.active === 0) {
          setSpotlightJobs([])
        } else if (activeInList.length > 0 || (targetPage === 1 && !targetStatus && !targetQuery)) {
          setSpotlightJobs(activeInList)
        } else {
          try {
            const activePage = await request<JobPage>('/jobs?page=1&page_size=6&status=active')
            if (reqId === requestSeqRef.current) {
              setSpotlightJobs(activePage.items.filter((item) => isActiveStatus(item.status)))
            }
          } catch {
            if (reqId === requestSeqRef.current) {
              setSpotlightJobs(activeInList)
            }
          }
        }
      } catch (error) {
        if (reqId !== requestSeqRef.current) return
        if (!isUnauthorized(error)) {
          message.error(error instanceof Error ? error.message : '加载巡检态势数据失败')
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [message],
  )

  useEffect(() => {
    void fetchDashboard(page, statusFilter, debouncedQuery)
  }, [page, statusFilter, debouncedQuery, fetchDashboard])

  const hasActive = stats.active > 0 || spotlightJobs.length > 0

  usePolling(
    async () => {
      if (Date.now() - lastCompletedAtRef.current < 1500) return
      await fetchDashboard(page, statusFilter, debouncedQuery, { silent: true })
    },
    hasActive,
    5000,
  )

  // 当存在活动任务时，每秒更新一次已运行耗时显示
  useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => {
      setDurationTick((prev) => prev + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasActive])

  const handleToggleCardFilter = (next: StatusFilter) => {
    setStatusFilter((prev) => (prev === next ? '' : next))
    setPage(1)
  }

  const handleResetFilters = () => {
    setStatusFilter('')
    setSearchInput('')
    setDebouncedQuery('')
    setPage(1)
  }

  const handleDeleteJob = async (jobId: string) => {
    try {
      await request<{ ok: boolean }>(`/admin/jobs/${jobId}`, { method: 'DELETE' })
      message.success(`任务 ${jobId} 已删除`)
      await fetchDashboard(page, statusFilter, debouncedQuery)
    } catch (error) {
      if (!isUnauthorized(error)) {
        message.error(error instanceof Error ? error.message : '删除任务失败')
      }
    }
  }

  const handleConfirmDeleteJob = (row: Job) => {
    modal.confirm({
      title: '确认删除该巡检任务？',
      content: `任务 ${row.id} 及其关联归档产物将被永久清理，不可恢复。`,
      okText: '确认删除',
      cancelText: '取消',
      centered: true,
      okButtonProps: { danger: true },
      onOk: () => handleDeleteJob(row.id),
    })
  }

  const trimmedAnnouncement = announcement.trim()
  const isAnnouncementCollapsed =
    Boolean(trimmedAnnouncement) &&
    dismissedAnnouncement === trimmedAnnouncement &&
    reopenedAnnouncement !== trimmedAnnouncement

  const handleDismissAnnouncement = () => {
    if (!trimmedAnnouncement) return
    writeDismissedAnnouncement(trimmedAnnouncement)
    setDismissedAnnouncement(trimmedAnnouncement)
    setReopenedAnnouncement(null)
  }

  const handleReopenAnnouncement = () => {
    writeDismissedAnnouncement('')
    setDismissedAnnouncement('')
    setReopenedAnnouncement(trimmedAnnouncement)
  }

  const finishedCount = stats.completed + stats.failed
  const deliveryRate =
    finishedCount > 0 ? Math.round((stats.completed / finishedCount) * 100) : 0
  const hasFilterActive = statusFilter !== '' || searchInput.trim() !== '' || debouncedQuery !== ''

  const columns: ColumnsType<Job> = [
    {
      title: '任务 ID / 报告期',
      dataIndex: 'id',
      width: 152,
      render: (id: string, row: Job) => (
        <div className={styles.idCell}>
          <button
            type="button"
            className={styles.idLinkBtn}
            onClick={() => navigate(`/tasks/${id}`)}
          >
            {id}
          </button>
          <span className={styles.dateSubtle}>
            报告期：{row.report_date || '自动推断'}
          </span>
        </div>
      ),
    },
    {
      title: '巡检范围',
      key: 'scope',
      render: (_: unknown, row: Job) => renderScopeCapsules(row, 2),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 88,
      render: (status: string, row: Job) => (
        <StatusTag status={status} label={row.status_label} />
      ),
    },
    {
      title: '执行进度与阶段',
      dataIndex: 'progress',
      width: 156,
      render: (progress: number, row: Job) => {
        const detailText = row.error_message || row.status_detail || '—'
        const detailClass =
          row.status === 'failed'
            ? `${styles.progressDetail} ${styles.progressDetailError}`
            : styles.progressDetail
        return (
          <div className={styles.progressCell}>
            <Progress
              percent={progress}
              size="small"
              showInfo={false}
              status={resolveProgressStatus(row.status)}
            />
            <Tooltip title={detailText}>
              <span className={detailClass}>{detailText}</span>
            </Tooltip>
          </div>
        )
      },
    },
    {
      title: '交付份数',
      key: 'deliverables',
      width: 88,
      render: (_: unknown, row: Job) => {
        const count = row.generated_files.length
        if (count > 0) {
          const namesPreview = row.generated_files.map((f) => f.name).join('、')
          return (
            <Tooltip title={namesPreview}>
              <span className={`${styles.deliverableBadge} ${styles.deliverableReady}`}>
                <WordDocIcon size={14} />
                <span>{count} 份</span>
              </span>
            </Tooltip>
          )
        }
        return (
          <span className={styles.deliverableBadge}>
            {isActiveStatus(row.status) ? '生成中' : '0 份'}
          </span>
        )
      },
    },
    {
      title: localMode ? '创建时间 / 耗时' : '提交 / 耗时',
      key: 'timing',
      width: 164,
      render: (_: unknown, row: Job) => (
        <div className={styles.timingCell}>
          <TimeText value={row.created_at} />
          <div className={styles.timingMeta}>
            {!localMode && row.username && (
              <span className={styles.operatorBadge}>{row.username}</span>
            )}
            <span>
              耗时{' '}
              <span className={styles.durationCode}>
                {formatDuration(row.started_at, row.finished_at)}
              </span>
            </span>
          </div>
        </div>
      ),
    },
    {
      title: '快捷操作',
      key: 'actions',
      width: isAdmin ? 226 : 164,
      render: (_: unknown, row: Job) => {
        const deletable = canDeleteJob(row)
        return (
          <div className={styles.rowActions}>
            <Button
              type="link"
              size="small"
              className={styles.actionBtn}
              onClick={() => navigate(`/tasks/${row.id}`)}
            >
              诊断详情
            </Button>
            {row.bundle_available && row.bundle_download_url && (
              <Button
                type="link"
                size="small"
                className={styles.actionBtn}
                icon={<DownloadOutlined />}
                href={row.bundle_download_url}
              >
                下整包
              </Button>
            )}
            {isAdmin &&
              (deletable ? (
                <Button
                  type="link"
                  size="small"
                  danger
                  className={styles.actionBtn}
                  icon={<DeleteOutlined />}
                  onClick={() => handleConfirmDeleteJob(row)}
                >
                  删除
                </Button>
              ) : (
                <Tooltip title="正在排队或运行中的任务不可删除">
                  <Button
                    type="link"
                    size="small"
                    danger
                    disabled
                    className={styles.actionBtn}
                    icon={<DeleteOutlined />}
                  >
                    删除
                  </Button>
                </Tooltip>
              ))}
          </div>
        )
      },
    },
  ]

  return (
    <div className={styles.pageStack}>
      {/* 1. 顶部指挥横幅 */}
      <section className={styles.commandBanner}>
        <div className={styles.bannerMain}>
          <div className={styles.bannerTitleRow}>
            <h1 className={styles.bannerTitle}>巡检态势工作台</h1>
            {hasActive ? (
              <LiveIndicator active lastUpdatedAt={updatedAt} label="实时监控中" />
            ) : (
              updatedAt && <span className={styles.syncBadge}>已同步 · {updatedAt}</span>
            )}
          </div>
          <p className={styles.bannerSummary}>
            {localMode
              ? '本地工作站已就绪 · '
              : user?.username
                ? `操作员 ${user.username} · `
                : ''}
            累计纳管 <span className={styles.bannerMono}>{stats.total}</span> 项巡检作业，
            {stats.active > 0 ? (
              <>
                当前 <span className={styles.bannerMono}>{stats.active}</span> 项任务正在流水线高速执行
              </>
            ) : (
              '当前全网巡检流水线空闲就绪'
            )}
          </p>
        </div>

        <div className={styles.bannerActions}>
          {trimmedAnnouncement && isAnnouncementCollapsed && (
            <button
              type="button"
              className={styles.announcementTrigger}
              onClick={handleReopenAnnouncement}
            >
              <NotificationOutlined />
              <span>查看公告</span>
            </button>
          )}
          <Button
            icon={<ReloadOutlined spin={loading} />}
            onClick={() => void fetchDashboard(page, statusFilter, debouncedQuery)}
          >
            刷新
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => navigate('/tasks/new')}
          >
            新建巡检任务
          </Button>
        </div>
      </section>

      {/* 可记忆系统公告通知条 */}
      {trimmedAnnouncement && !isAnnouncementCollapsed && (
        <div className={styles.announcementBar} role="status">
          <div className={styles.announcementContent}>
            <span className={styles.announcementIcon} aria-hidden="true">
              <NotificationOutlined />
            </span>
            <div className={styles.announcementBody}>
              <span className={styles.announcementLabel}>系统置顶公告</span>
              <span className={styles.announcementText}>{trimmedAnnouncement}</span>
            </div>
          </div>
          <Button
            size="small"
            type="text"
            className={styles.announcementDismiss}
            onClick={handleDismissAnnouncement}
          >
            已知晓收起
          </Button>
        </div>
      )}

      {/* 2. 四维态势 Bento 指标矩阵 */}
      <section className={styles.bentoGrid} aria-label="巡检任务四维态势统计">
        <BentoStatCard
          title="全部任务"
          value={stats.total}
          tone="primary"
          icon={<AppstoreOutlined />}
          subtitle="点击查看全量巡检流水"
          active={statusFilter === ''}
          onClick={() => {
            setStatusFilter('')
            setPage(1)
          }}
        />
        <BentoStatCard
          title="运行 / 排队中"
          value={stats.active}
          tone="cyan"
          icon={
            <span className={styles.activePulseIcon}>
              <SyncOutlined spin={stats.active > 0} />
            </span>
          }
          subtitle={
            stats.active > 0 ? '5s 自动轮询实时遥测中' : '当前无排队或执行中作业'
          }
          active={statusFilter === 'active'}
          onClick={() => handleToggleCardFilter('active')}
        />
        <BentoStatCard
          title="已完成交付"
          value={stats.completed}
          tone="success"
          icon={<CheckCircleOutlined />}
          progressPercent={finishedCount > 0 ? deliveryRate : 0}
          subtitle={
            finishedCount > 0
              ? `交付成功率 ${deliveryRate}%（${stats.completed}/${finishedCount}）`
              : '等待首个巡检任务归档交付'
          }
          active={statusFilter === 'completed'}
          onClick={() => handleToggleCardFilter('completed')}
        />
        <BentoStatCard
          title="异常阻断"
          value={stats.failed}
          tone="error"
          icon={<CloseCircleOutlined />}
          subtitle={
            stats.failed > 0 ? '点击快速筛选异常任务排障' : '当前零异常阻断记录'
          }
          active={statusFilter === 'failed'}
          onClick={() => handleToggleCardFilter('failed')}
        />
      </section>

      {/* 3. 活动任务实时监控舱（Active Jobs Spotlight） */}
      {spotlightJobs.length > 0 && (
        <section className={styles.spotlightSection} aria-label="活动任务实时监控舱">
          <div className={styles.spotlightHeader}>
            <div className={styles.spotlightTitleGroup}>
              <span className={styles.spotlightDot} aria-hidden="true" />
              <span>活动任务实时监控舱</span>
              <span className={styles.spotlightCount}>
                ACTIVE · {Math.max(stats.active, spotlightJobs.length)}
              </span>
            </div>
            <LiveIndicator active lastUpdatedAt={updatedAt} label="5s 串行遥测" />
          </div>

          <div className={styles.spotlightList}>
            {spotlightJobs.map((job) => (
              <div key={job.id} className={styles.spotlightCard}>
                <div className={styles.spotlightIdentity}>
                  <div className={styles.spotlightIdRow}>
                    <StatusTag status={job.status} label={job.status_label} />
                    <button
                      type="button"
                      className={styles.spotlightJobLink}
                      onClick={() => navigate(`/tasks/${job.id}`)}
                    >
                      {job.id}
                    </button>
                  </div>
                  {renderScopeCapsules(job, 4)}
                </div>

                <div className={styles.spotlightProgressWrap}>
                  <Progress
                    percent={job.progress}
                    size="small"
                    status={resolveProgressStatus(job.status)}
                  />
                  <span className={styles.spotlightDetail} title={job.status_detail}>
                    {job.status_detail || '正在等待巡检引擎工作线程分配…'}
                  </span>
                </div>

                <div className={styles.spotlightRight}>
                  <span className={styles.elapsedPill}>
                    <ClockCircleOutlined />
                    <span>
                      {job.started_at ? formatDuration(job.started_at) : '排队等待'}
                    </span>
                  </span>
                  <Button
                    type="primary"
                    size="small"
                    icon={<ArrowRightOutlined />}
                    onClick={() => navigate(`/tasks/${job.id}`)}
                  >
                    进入实时诊断
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. 高密度任务流水工作台 */}
      <section className={styles.workbenchCard}>
        <div className={styles.toolbar}>
          <div className={styles.toolbarLeft}>
            <Segmented
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val as StatusFilter)
                setPage(1)
              }}
              options={[
                {
                  value: '',
                  label: (
                    <span className={styles.segLabel}>
                      <span>全部</span>
                      <span className={styles.segCount}>{stats.total}</span>
                    </span>
                  ),
                },
                {
                  value: 'active',
                  label: (
                    <span className={styles.segLabel}>
                      <span>处理中</span>
                      <span className={styles.segCount}>{stats.active}</span>
                    </span>
                  ),
                },
                {
                  value: 'completed',
                  label: (
                    <span className={styles.segLabel}>
                      <span>已完成</span>
                      <span className={styles.segCount}>{stats.completed}</span>
                    </span>
                  ),
                },
                {
                  value: 'failed',
                  label: (
                    <span className={styles.segLabel}>
                      <span>失败</span>
                      <span className={styles.segCount}>{stats.failed}</span>
                    </span>
                  ),
                },
              ]}
            />
          </div>

          <div className={styles.toolbarRight}>
            <Input
              allowClear
              className={styles.searchInput}
              prefix={<SearchOutlined />}
              placeholder="搜索任务 ID、提交人、日期或巡检系统…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            {hasFilterActive && (
              <Button icon={<FilterOutlined />} onClick={handleResetFilters}>
                重置筛选
              </Button>
            )}
          </div>
        </div>

        <div className={styles.tableContainer}>
          <Table<Job>
            rowKey="id"
            size="small"
            dataSource={jobs}
            columns={columns}
            loading={loading}
            sticky
            scroll={{ x: 1020 }}
            locale={{
              emptyText: hasFilterActive ? (
                <EmptyState
                  title="未找到匹配的巡检任务"
                  description="当前状态或搜索关键词下暂无结果，可重置筛选条件查看全部任务。"
                  action={
                    <Button size="small" onClick={handleResetFilters}>
                      清空筛选条件
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  title="尚未创建巡检任务"
                  description="上传设备采集日志压缩包或目录，即可一键生成标准化 Word 巡检报告。"
                  action={
                    <Button
                      type="primary"
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={() => navigate('/tasks/new')}
                    >
                      新建首个巡检任务
                    </Button>
                  }
                />
              ),
            }}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total,
              showSizeChanger: false,
              showTotal: (count) => `共 ${count} 条作业记录`,
              onChange: (nextPage) => setPage(nextPage),
            }}
          />
        </div>
      </section>
    </div>
  )
}
