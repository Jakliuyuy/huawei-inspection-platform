import {
  CalendarOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FileWordOutlined,
  LinkOutlined,
  ReloadOutlined,
  SearchOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { Button, Input, Popconfirm, Space, Table } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import { WordDocIcon } from '../brand/BrandGraphics'
import { EmptyState, MonoText, SelectableList } from '../common'
import type { ReportDate, ReportFile, ReportUser } from '../../lib/types'
import styles from './admin.module.css'

export function ReportManagementSection({
  loading,
  subLoading,
  reportDates,
  reportUsers,
  reportFiles,
  selectedDate,
  selectedUser,
  onSelectDate,
  onSelectUser,
  onDeleteReport,
  onRefresh,
}: {
  loading: boolean
  subLoading?: { users: boolean; files: boolean }
  reportDates: ReportDate[]
  reportUsers: ReportUser[]
  reportFiles: ReportFile[]
  selectedDate: string | null
  selectedUser: string | null
  onSelectDate: (value: string | null) => void
  onSelectUser: (value: string | null) => void
  onDeleteReport: (jobId: string, fileName: string) => void | Promise<void>
  onRefresh?: () => void | Promise<void>
}) {
  const [dateKeyword, setDateKeyword] = useState('')
  const [fileKeyword, setFileKeyword] = useState('')

  const totalReports = useMemo(
    () => reportDates.reduce((acc, item) => acc + item.count, 0),
    [reportDates],
  )

  const filteredDates = useMemo(() => {
    const q = dateKeyword.trim().toLowerCase()
    if (!q) return reportDates
    return reportDates.filter((item) => item.report_date.toLowerCase().includes(q))
  }, [reportDates, dateKeyword])

  const filteredFiles = useMemo(() => {
    const q = fileKeyword.trim().toLowerCase()
    if (!q) return reportFiles
    return reportFiles.filter(
      (item) =>
        item.name.toLowerCase().includes(q) || item.job_id.toLowerCase().includes(q),
    )
  }, [reportFiles, fileKeyword])

  const columns: ColumnsType<ReportFile> = [
    {
      title: 'Word 巡检报告文档',
      dataIndex: 'name',
      render: (name: string, record) => (
        <div className={styles.reportDocCell}>
          <WordDocIcon size={28} monthly={name.includes('月')} />
          <div className={styles.reportDocInfo}>
            <span className={styles.reportDocName}>{name}</span>
            <span className={styles.monoMeta}>归档时间 {record.modified_at}</span>
          </div>
        </div>
      ),
    },
    {
      title: '关联任务',
      dataIndex: 'job_id',
      width: 185,
      render: (jobId: string) => (
        <Link to={`/tasks/${jobId}`} className={styles.taskLink} title="跳转任务诊断详情">
          <LinkOutlined />
          <span>{jobId}</span>
        </Link>
      ),
    },
    {
      title: '体积',
      dataIndex: 'size',
      width: 95,
      render: (val: string) => <MonoText>{val}</MonoText>,
    },
    {
      title: '操作',
      width: 145,
      render: (_, record) => (
        <Space size={4}>
          <Button
            type="link"
            size="small"
            icon={<DownloadOutlined />}
            href={record.download_url}
          >
            下载
          </Button>
          <Popconfirm
            title="确认永久删除该份归档报告？"
            description={`删除「${record.name}」后无法恢复，关联任务 ZIP 整包将同步更新。`}
            okText="确认删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => onDeleteReport(record.job_id, record.name)}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <div className={styles.sectionStack}>
      {/* 顶部归档路径面包屑栏 */}
      <div className={styles.finderBreadcrumbBar}>
        <nav aria-label="归档目录路径" className={styles.crumbTrail}>
          <button
            type="button"
            className={`${styles.crumbBtn} ${
              !selectedDate ? styles.crumbBtnCurrent : ''
            }`}
            onClick={() => onSelectDate(null)}
          >
            <DatabaseOutlined />
            <span>归档总库</span>
          </button>

          {selectedDate && (
            <>
              <span className={styles.crumbSep}>/</span>
              <button
                type="button"
                className={`${styles.crumbBtn} ${
                  selectedDate && !selectedUser ? styles.crumbBtnCurrent : ''
                }`}
                onClick={() => onSelectUser(null)}
              >
                <CalendarOutlined />
                <MonoText>{selectedDate}</MonoText>
              </button>
            </>
          )}

          {selectedDate && selectedUser && (
            <>
              <span className={styles.crumbSep}>/</span>
              <span className={`${styles.crumbBtn} ${styles.crumbBtnCurrent}`}>
                <UserOutlined />
                <span>{selectedUser}</span>
              </span>
            </>
          )}
        </nav>

        <div className={styles.toolbarRight}>
          <span className={styles.mutedMeta}>
            共 <MonoText>{reportDates.length}</MonoText> 个归档日 ·{' '}
            <MonoText>{totalReports}</MonoText> 份报告
          </span>
          {onRefresh && (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void onRefresh()}
            >
              刷新
            </Button>
          )}
        </div>
      </div>

      {/* Finder 式三栏联动浏览器 */}
      <div className={styles.finderGrid}>
        {/* 左栏：日期列表 */}
        <div className={styles.finderPane}>
          <div className={styles.finderPaneHeader}>
            <div className={styles.finderPaneTitleRow}>
              <span className={styles.finderPaneTitle}>
                <CalendarOutlined />
                归档日期
              </span>
              <span className={styles.countPill}>{filteredDates.length}</span>
            </div>
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder="过滤日期 (YYYY-MM-DD)…"
              value={dateKeyword}
              onChange={(event) => setDateKeyword(event.target.value)}
            />
          </div>
          <div className={styles.finderPaneBody}>
            <SelectableList
              items={filteredDates}
              selectedKey={selectedDate}
              getKey={(item) => item.report_date}
              renderLabel={(item) => <MonoText>{item.report_date}</MonoText>}
              renderExtra={(item) => (
                <span className={styles.countPill}>{item.count}</span>
              )}
              onSelect={(date) => onSelectDate(date)}
              emptyText={loading ? '正在加载归档日期…' : '暂无归档报告'}
            />
          </div>
        </div>

        {/* 中栏：用户列表 */}
        <div className={styles.finderPane}>
          <div className={styles.finderPaneHeader}>
            <div className={styles.finderPaneTitleRow}>
              <span className={styles.finderPaneTitle}>
                <UserOutlined />
                {selectedDate ? `${selectedDate} · 用户` : '归档用户'}
              </span>
              <span className={styles.countPill}>{reportUsers.length}</span>
            </div>
          </div>
          <div className={styles.finderPaneBody}>
            {!selectedDate ? (
              <EmptyState
                title="请先选择归档日期"
                description="在左侧栏点选日期以查看当日产出报告的操作员"
              />
            ) : (
              <SelectableList
                items={reportUsers}
                selectedKey={selectedUser}
                getKey={(item) => item.username}
                renderLabel={(item) => (
                  <span className={styles.userRowLabel}>
                    <span className={styles.avatarBadge}>
                      {item.username.slice(0, 1).toUpperCase()}
                    </span>
                    <span>{item.username}</span>
                  </span>
                )}
                renderExtra={(item) => (
                  <span className={styles.countPill}>{item.count}</span>
                )}
                onSelect={(user) => onSelectUser(user)}
                emptyText={
                  subLoading?.users ? '正在加载用户列表…' : '该日期暂无归档用户'
                }
              />
            )}
          </div>
        </div>

        {/* 右栏：Word 文档卡片表 */}
        <div className={styles.finderPane}>
          <div className={styles.finderPaneHeader}>
            <div className={styles.finderPaneTitleRow}>
              <span className={styles.finderPaneTitle}>
                <FileWordOutlined />
                {selectedUser ? `${selectedUser} · 归档文档` : 'Word 报告文档'}
              </span>
              {selectedUser && (
                <Input
                  size="small"
                  allowClear
                  prefix={<SearchOutlined />}
                  placeholder="过滤报告文件名或任务 ID…"
                  value={fileKeyword}
                  onChange={(event) => setFileKeyword(event.target.value)}
                  className={styles.searchInput}
                />
              )}
            </div>
          </div>
          <div className={styles.finderTableBody}>
            <Table<ReportFile>
              rowKey={(record) => `${record.job_id}-${record.name}`}
              size="small"
              loading={loading || Boolean(subLoading?.files)}
              columns={columns}
              dataSource={selectedUser ? filteredFiles : []}
              pagination={false}
              scroll={{ x: 680 }}
              locale={{
                emptyText: (
                  <EmptyState
                    title={
                      !selectedDate
                        ? '尚未选择归档日期'
                        : !selectedUser
                          ? '请从中间栏选择用户'
                          : '未找到匹配的 Word 归档文档'
                    }
                  />
                ),
              }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
