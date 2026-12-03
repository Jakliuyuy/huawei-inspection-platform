import {
  ClearOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { Button, Input, Select, Table, Tag, Tooltip } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useEffectEvent, useMemo, useState } from 'react'

import { EmptyState, MonoText, TimeText } from '../common'
import type { LoadAuditsParams } from '../../hooks/useAdminPageData'
import {
  AUDIT_ACTION_META,
  formatAuditActionLabel,
  resolveAuditActionMeta,
  type AuditActionCategory,
} from '../../lib/format'
import type { AuditPage, AuditRecord } from '../../lib/types'
import styles from './admin.module.css'

const CATEGORY_DOT_CLASS: Record<AuditActionCategory, string> = {
  auth: styles.dotAuth,
  task: styles.dotTask,
  delivery: styles.dotDelivery,
  config: styles.dotConfig,
  danger: styles.dotDanger,
}

const columns: ColumnsType<AuditRecord> = [
  {
    title: '记录时间',
    dataIndex: 'created_at',
    width: 170,
    render: (val: string) => <TimeText value={val} />,
  },
  {
    title: '操作账号',
    dataIndex: 'username',
    width: 135,
    render: (val: string) => <strong>{val || '-'}</strong>,
  },
  {
    title: '安全动作',
    dataIndex: 'action',
    width: 175,
    render: (action: string) => {
      const meta = resolveAuditActionMeta(action)
      return (
        <Tooltip title={`动作代码: ${action}`}>
          <Tag variant="filled" color={meta.tagColor}>
            {meta.label}
          </Tag>
        </Tooltip>
      )
    },
  },
  {
    title: '来源 IP',
    dataIndex: 'ip_address',
    width: 140,
    render: (val: string) => <MonoText>{val || '-'}</MonoText>,
  },
  {
    title: '审计事件详情',
    dataIndex: 'detail',
    ellipsis: { showTitle: false },
    render: (val: string) => (
      <Tooltip title={val} placement="topLeft">
        <span>{val || '-'}</span>
      </Tooltip>
    ),
  },
]

export function AuditManagementSection({
  auditPage,
  loading,
  actionFilter,
  query,
  onFilterChange,
}: {
  auditPage: AuditPage | null
  loading: boolean
  actionFilter: string
  query: string
  onFilterChange: (next: LoadAuditsParams) => void | Promise<void>
}) {
  const [searchDraft, setSearchDraft] = useState(query)

  const emitDebouncedSearch = useEffectEvent((nextQ: string) => {
    if (nextQ !== query) {
      void onFilterChange({ page: 1, q: nextQ })
    }
  })

  useEffect(() => {
    const timer = window.setTimeout(() => {
      emitDebouncedSearch(searchDraft)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchDraft])

  const actionOptions = useMemo(() => {
    const merged = Array.from(
      new Set([
        ...(auditPage?.actions ?? []),
        ...Object.keys(AUDIT_ACTION_META),
      ]),
    )
    return merged.map((code) => {
      const meta = resolveAuditActionMeta(code)
      const labelText = formatAuditActionLabel(code)
      return {
        value: code,
        searchText: `${labelText} ${code}`,
        label: (
          <span className={styles.actionOptionRow}>
            <span className={styles.legendItem}>
              <span
                className={`${styles.legendDot} ${CATEGORY_DOT_CLASS[meta.category]}`}
              />
              <span>{labelText}</span>
            </span>
            <span className={styles.monoMeta}>{code}</span>
          </span>
        ),
      }
    })
  }, [auditPage?.actions])

  const hasActiveFilter = Boolean(actionFilter || searchDraft.trim())

  return (
    <div className={styles.panelCard}>
      <div className={styles.panelToolbar}>
        <div className={styles.toolbarLeft}>
          <Select
            allowClear
            showSearch
            optionFilterProp="searchText"
            placeholder="按审计动作类型筛选…"
            value={actionFilter || undefined}
            options={actionOptions}
            className={styles.actionSelect}
            onChange={(val) =>
              void onFilterChange({ page: 1, action: val ?? '' })
            }
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索操作账号 / 来源 IP / 事件详情…"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            onPressEnter={() =>
              void onFilterChange({ page: 1, q: searchDraft })
            }
            className={styles.searchInputWide}
          />
          {hasActiveFilter && (
            <Button
              type="text"
              size="small"
              icon={<ClearOutlined />}
              onClick={() => {
                setSearchDraft('')
                void onFilterChange({ page: 1, action: '', q: '' })
              }}
            >
              重置筛选
            </Button>
          )}
        </div>

        <div className={styles.toolbarRight}>
          <div className={styles.auditLegend} aria-label="动作语义图例">
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.dotAuth}`} />
              认证会话
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.dotTask}`} />
              任务构建
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.dotDelivery}`} />
              报告投递
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.dotConfig}`} />
              配置治理
            </span>
            <span className={styles.legendItem}>
              <span className={`${styles.legendDot} ${styles.dotDanger}`} />
              高危/异常
            </span>
          </div>
          <span className={styles.mutedMeta}>
            共 <MonoText>{auditPage?.total ?? 0}</MonoText> 条记录
          </span>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() =>
              void onFilterChange({ page: auditPage?.page ?? 1 })
            }
          >
            刷新
          </Button>
        </div>
      </div>

      <div className={styles.panelBody}>
        <Table<AuditRecord>
          rowKey="id"
          size="small"
          dataSource={auditPage?.items ?? []}
          loading={loading}
          columns={columns}
          sticky
          scroll={{ x: 860 }}
          locale={{
            emptyText: (
              <EmptyState
                title="暂无匹配的安全审计记录"
                description="可尝试清空动作筛选或检索关键词"
              />
            ),
          }}
          pagination={{
            current: auditPage?.page ?? 1,
            pageSize: auditPage?.page_size ?? 20,
            total: auditPage?.total ?? 0,
            showSizeChanger: false,
            onChange: (nextPage) => {
              void onFilterChange({ page: nextPage })
            },
          }}
        />
      </div>
    </div>
  )
}
