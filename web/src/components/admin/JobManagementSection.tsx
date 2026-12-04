import {
  AppstoreOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import { App as AntApp, Button, Input, Segmented, Table, Tag, Tooltip } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useEffectEvent, useState } from 'react'
import { Link } from 'react-router-dom'

import { BentoStatCard, EmptyState, MonoText, StatusTag, TimeText } from '../common'
import type { LoadJobsParams } from '../../hooks/useAdminPageData'
import { formatDuration } from '../../lib/format'
import { canDeleteJob, resolveJobSystemLabels } from '../../lib/job'
import type { Job, JobStats } from '../../lib/types'
import styles from './admin.module.css'

export function JobManagementSection({
  jobs,
  loading,
  page,
  total,
  stats,
  statusFilter,
  query,
  onFilterChange,
  onDeleteJob,
}: {
  jobs: Job[]
  loading: boolean
  page: number
  total: number
  stats: JobStats
  statusFilter: string
  query: string
  onFilterChange: (next: LoadJobsParams) => void | Promise<void>
  onDeleteJob: (jobId: string) => void | Promise<void>
}) {
  const { modal } = AntApp.useApp()
  const [searchDraft, setSearchDraft] = useState(query)

  const emitDebouncedQuery = useEffectEvent((nextQuery: string) => {
    if (nextQuery !== query) {
      void onFilterChange({ page: 1, q: nextQuery })
    }
  })

  useEffect(() => {
    const timer = window.setTimeout(() => {
      emitDebouncedQuery(searchDraft)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchDraft])

  const toggleStatusCard = (target: string) => {
    const next = statusFilter === target && target !== 'all' ? 'all' : target
    void onFilterChange({ page: 1, status: next })
  }

  const handleConfirmDelete = (record: Job) => {
    modal.confirm({
      title: '确认删除该巡检任务？',
      content: `任务 ${record.id} 的本地存储目录与产出报告将被一并清理且不可恢复。`,
      okText: '确认删除',
      cancelText: '取消',
      centered: true,
      okButtonProps: { danger: true },
      onOk: () => onDeleteJob(record.id),
    })
  }

  const successRate =
    stats.total > 0 ? Math.round((stats.completed / stats.total) * 100) : 0

  const columns: ColumnsType<Job> = [
    {
      title: '任务 ID 与报告期',
      dataIndex: 'id',
      width: 158,
      render: (id: string, record) => (
        <div className={styles.jobCellStack}>
          <Link to={`/tasks/${id}`} className={styles.taskLink}>
            <span>{id}</span>
          </Link>
          {record.report_date && (
            <span className={styles.monoMeta}>报告期 {record.report_date}</span>
          )}
        </div>
      ),
    },
    {
      title: '巡检系统范围',
      key: 'scope',
      render: (_, record) => {
        const labels = resolveJobSystemLabels(record)
        const isLocked = record.locked_versions.length > 0
        const visible = labels.slice(0, 2)
        const hiddenCount = labels.length - visible.length
        return (
          <div className={styles.pillRow}>
            {visible.map((label) => (
              <Tag
                key={label}
                variant="filled"
                color={isLocked ? 'cyan' : 'default'}
              >
                {label}
              </Tag>
            ))}
            {hiddenCount > 0 && (
              <Tooltip title={labels.join('、')}>
                <Tag variant="filled" color="blue">
                  +{hiddenCount} 个系统
                </Tag>
              </Tooltip>
            )}
          </div>
        )
      },
    },
    {
      title: '提交人',
      dataIndex: 'username',
      width: 100,
      render: (username: string) => (
        <span className={styles.userRowLabel}>
          <span className={`${styles.avatarBadge} ${styles.avatarBadgeNeutral}`}>
            {(username || '?').slice(0, 1).toUpperCase()}
          </span>
          <span>{username}</span>
        </span>
      ),
    },
    {
      title: '状态与耗时',
      width: 126,
      render: (_, record) => (
        <div className={styles.jobCellStack}>
          <div>
            <StatusTag status={record.status} label={record.status_label} />
          </div>
          <span className={styles.monoMeta}>
            耗时 {formatDuration(record.started_at, record.finished_at)}
          </span>
        </div>
      ),
    },
    {
      title: '产出报告',
      width: 82,
      render: (_, record) => (
        <span className={styles.countPill}>{record.generated_files.length} 份</span>
      ),
    },
    {
      title: '创建时间',
      width: 184,
      render: (_, record) => <TimeText value={record.created_at} />,
    },
    {
      title: '操作',
      width: 174,
      render: (_, record) => {
        const deletable = canDeleteJob(record)
        return (
          <div className={styles.userActions}>
            <Link to={`/tasks/${record.id}`}>
              <Button
                type="link"
                size="small"
                icon={<EyeOutlined />}
                autoInsertSpace={false}
                className={styles.compactActionBtn}
              >
                详情
              </Button>
            </Link>
            {record.bundle_available && record.bundle_download_url && (
              <Button
                type="link"
                size="small"
                icon={<DownloadOutlined />}
                href={record.bundle_download_url}
                autoInsertSpace={false}
                className={styles.compactActionBtn}
              >
                整包
              </Button>
            )}
            {deletable ? (
              <Button
                type="link"
                size="small"
                danger
                icon={<DeleteOutlined />}
                autoInsertSpace={false}
                className={styles.compactActionBtn}
                onClick={() => handleConfirmDelete(record)}
              >
                删除
              </Button>
            ) : (
              <Tooltip title="排队或运行中的任务不可删除">
                <Button
                  type="link"
                  size="small"
                  danger
                  disabled
                  icon={<DeleteOutlined />}
                  autoInsertSpace={false}
                  className={styles.compactActionBtn}
                >
                  删除
                </Button>
              </Tooltip>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <div className={styles.sectionStack}>
      {/* 四态统计筛选 Bento 卡片矩阵 */}
      <div className={styles.bentoGrid4}>
        <BentoStatCard
          title="全平台总任务"
          value={stats.total}
          tone="primary"
          icon={<AppstoreOutlined />}
          active={statusFilter === 'all'}
          onClick={() => toggleStatusCard('all')}
          subtitle="点击查看全量任务流水"
        />
        <BentoStatCard
          title="运行 / 排队中"
          value={stats.active}
          tone="cyan"
          icon={<SyncOutlined spin={stats.active > 0} />}
          active={statusFilter === 'active'}
          onClick={() => toggleStatusCard('active')}
          subtitle="点击筛选正在执行的任务"
        />
        <BentoStatCard
          title="已完成交付"
          value={stats.completed}
          tone="success"
          icon={<CheckCircleOutlined />}
          active={statusFilter === 'completed'}
          onClick={() => toggleStatusCard('completed')}
          progressPercent={successRate}
          subtitle={`累计交付完成率 ${successRate}%`}
        />
        <BentoStatCard
          title="异常阻断"
          value={stats.failed}
          tone="error"
          icon={<CloseCircleOutlined />}
          active={statusFilter === 'failed'}
          onClick={() => toggleStatusCard('failed')}
          subtitle="点击定位失败任务排障"
        />
      </div>

      {/* 工具栏与分页治理表 */}
      <div className={styles.panelCard}>
        <div className={styles.panelToolbar}>
          <div className={styles.toolbarLeft}>
            <Segmented
              value={statusFilter}
              onChange={(val) =>
                void onFilterChange({ page: 1, status: String(val) })
              }
              options={[
                { value: 'all', label: `全部 (${stats.total})` },
                { value: 'active', label: `处理中 (${stats.active})` },
                { value: 'completed', label: `已完成 (${stats.completed})` },
                { value: 'failed', label: `失败 (${stats.failed})` },
              ]}
            />
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索任务 ID / 提交人 / 报告日期 / 系统名…"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onPressEnter={() =>
                void onFilterChange({ page: 1, q: searchDraft })
              }
              className={styles.searchInputWide}
            />
          </div>
          <div className={styles.toolbarRight}>
            <span className={styles.mutedMeta}>
              当前筛选共 <MonoText>{total}</MonoText> 条
            </span>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void onFilterChange({ page })}
            >
              刷新
            </Button>
          </div>
        </div>

        <div className={styles.panelBody}>
          <Table<Job>
            rowKey="id"
            size="small"
            columns={columns}
            dataSource={jobs}
            loading={loading}
            sticky
            scroll={{ x: 960 }}
            locale={{
              emptyText: (
                <EmptyState
                  title="未检索到符合条件的巡检任务"
                  description="可尝试切换状态筛选或清空搜索关键词"
                />
              ),
            }}
            pagination={{
              current: page,
              pageSize: 20,
              total,
              showSizeChanger: false,
              onChange: (nextPage) => void onFilterChange({ page: nextPage }),
            }}
          />
        </div>
      </div>
    </div>
  )
}
