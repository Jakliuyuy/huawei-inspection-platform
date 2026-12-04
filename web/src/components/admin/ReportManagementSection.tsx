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
import { App as AntApp, Button, Input, Table } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import { WordDocIcon } from '../brand/BrandGraphics'
import { EmptyState, MonoText } from '../common'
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
  const { modal } = AntApp.useApp()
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

  const handleConfirmDelete = (record: ReportFile) => {
    modal.confirm({
      title: '确认永久删除该份归档报告？',
      content: `删除「${record.name}」后无法恢复，关联任务 ZIP 整包将同步更新。`,
      okText: '确认删除',
      cancelText: '取消',
      centered: true,
      okButtonProps: { danger: true },
      onOk: () => onDeleteReport(record.job_id, record.name),
    })
  }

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
      width: 200,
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
      width: 110,
      render: (val: string) => <MonoText>{val}</MonoText>,
    },
    {
      title: '操作',
      width: 165,
      render: (_, record) => (
        <div className={styles.userActions}>
          <Button
            type="link"
            size="small"
            icon={<DownloadOutlined />}
            href={record.download_url}
          >
            下载
          </Button>
          <Button
            type="link"
            size="small"
            danger
            icon={<DeleteOutlined />}
            onClick={() => handleConfirmDelete(record)}
          >
            删除
          </Button>
        </div>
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

      {/* 全宽紧凑归档日期与操作员筛选舱 */}
      <div className={styles.panelCard}>
        <div className={styles.archiveFilterBody}>
          {/* 归档日期筛选行 */}
          <div className={styles.archiveFilterGroup}>
            <div className={styles.archiveFilterHeader}>
              <span className={styles.finderPaneTitle}>
                <CalendarOutlined />
                归档日期
                <span className={styles.countPill}>{filteredDates.length}</span>
              </span>
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined />}
                placeholder="过滤日期 (YYYY-MM-DD)…"
                value={dateKeyword}
                onChange={(event) => setDateKeyword(event.target.value)}
                className={styles.searchInput}
              />
            </div>

            {filteredDates.length === 0 ? (
              <span className={styles.mutedMeta}>
                {loading ? '正在加载归档日期…' : '暂无归档报告'}
              </span>
            ) : (
              <div className={styles.archiveChipList}>
                {filteredDates.map((item) => {
                  const active = selectedDate === item.report_date
                  return (
                    <button
                      key={item.report_date}
                      type="button"
                      className={`${styles.archiveChip} ${
                        active ? styles.archiveChipActive : ''
                      }`}
                      onClick={() => onSelectDate(item.report_date)}
                    >
                      <MonoText>{item.report_date}</MonoText>
                      <span className={styles.countPill}>{item.count}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* 归档操作员筛选行 */}
          {selectedDate && (
            <div
              className={`${styles.archiveFilterGroup} ${styles.archiveFilterDivider}`}
            >
              <div className={styles.archiveFilterHeader}>
                <span className={styles.finderPaneTitle}>
                  <UserOutlined />
                  {selectedDate} · 归档操作员
                  <span className={styles.countPill}>{reportUsers.length}</span>
                </span>
              </div>

              {subLoading?.users || reportUsers.length === 0 ? (
                <span className={styles.mutedMeta}>
                  {subLoading?.users ? '正在加载用户列表…' : '该日期暂无归档用户'}
                </span>
              ) : (
                <div className={styles.archiveChipList}>
                  {reportUsers.map((item) => {
                    const active = selectedUser === item.username
                    return (
                      <button
                        key={item.username}
                        type="button"
                        className={`${styles.archiveChip} ${
                          active ? styles.archiveChipActive : ''
                        }`}
                        onClick={() => onSelectUser(item.username)}
                      >
                        <span className={styles.avatarBadge}>
                          {item.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span>{item.username}</span>
                        <span className={styles.countPill}>{item.count}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 全宽 Word 报告文档主表格卡片 */}
      <div className={styles.panelCard}>
        <div className={styles.panelToolbar}>
          <span className={styles.finderPaneTitle}>
            <FileWordOutlined />
            {selectedUser
              ? `${selectedDate} / ${selectedUser} · 归档文档`
              : 'Word 报告文档'}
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
        <div className={styles.panelBody}>
          <Table<ReportFile>
            rowKey={(record) => `${record.job_id}-${record.name}`}
            size="small"
            loading={loading || Boolean(subLoading?.files)}
            columns={columns}
            dataSource={selectedUser ? filteredFiles : []}
            pagination={false}
            scroll={{ x: 860 }}
            locale={{
              emptyText: (
                <EmptyState
                  title={
                    !selectedDate
                      ? '请先在上方选择归档日期'
                      : !selectedUser
                        ? '请在上方选择归档操作员'
                        : '未找到匹配的 Word 归档文档'
                  }
                />
              ),
            }}
          />
        </div>
      </div>
    </div>
  )
}
