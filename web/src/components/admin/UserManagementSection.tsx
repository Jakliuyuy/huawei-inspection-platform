import {
  CheckCircleOutlined,
  DeleteOutlined,
  EyeOutlined,
  KeyOutlined,
  NotificationOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SendOutlined,
  StopOutlined,
  SwapOutlined,
  TeamOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import {
  App as AntApp,
  Button,
  Form,
  Input,
  Popconfirm,
  Table,
  Tag,
  Tooltip,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useMemo, useState } from 'react'

import { EmptyState, MonoText, TimeText } from '../common'
import { request } from '../../lib/api'
import { formatRelativeTime } from '../../lib/format'
import type { User } from '../../lib/types'
import styles from './admin.module.css'

function AnnouncementBroadcastCard({
  announcement,
  onSaved,
}: {
  announcement: string
  onSaved: (content: string) => void
}) {
  const { message } = AntApp.useApp()
  const [form] = Form.useForm<{ content: string }>()
  const [saving, setSaving] = useState(false)
  const watchedContent = Form.useWatch('content', form)
  const previewText = (watchedContent ?? announcement).trim()

  const handleFinish = async (values: { content: string }) => {
    setSaving(true)
    try {
      const result = await request<{ ok: boolean; content: string }>(
        '/admin/announcement',
        {
          method: 'PUT',
          body: JSON.stringify({ content: values.content.trim() }),
        },
      )
      onSaved(result.content)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存系统公告失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div id="admin-announcement-card" className={styles.panelCard}>
      <div className={styles.cardHeaderBar}>
        <div className={styles.cardTitleGroup}>
          <h3 className={styles.cardTitle}>
            <NotificationOutlined />
            系统置顶公告广播台
          </h3>
          <span className={styles.cardSubtitle}>
            修改并发布后，全站态势工作台顶部将即时向所有操作员弹出横幅通知
          </span>
        </div>
      </div>

      <div className={styles.panelBodyPadded}>
        <div className={styles.broadcastPreviewWrap}>
          <span className={styles.previewLabel}>
            <EyeOutlined />
            态势工作台通知条实时预览
          </span>
          <div className={styles.broadcastBanner}>
            <span className={styles.broadcastIcon}>
              <NotificationOutlined />
            </span>
            <div className={styles.broadcastContent}>
              {previewText ? (
                previewText
              ) : (
                <span className={styles.broadcastEmpty}>
                  在下方输入公告正文，此处将实时预览工作台置顶通知效果…
                </span>
              )}
            </div>
          </div>
        </div>

        <Form
          form={form}
          layout="vertical"
          initialValues={{ content: announcement }}
          onFinish={(values) => void handleFinish(values)}
        >
          <Form.Item
            name="content"
            label="公告广播正文"
            rules={[
              { required: true, whitespace: true, message: '请输入系统公告内容' },
            ]}
          >
            <Input.TextArea
              rows={3}
              showCount
              maxLength={500}
              placeholder="例如：本周五 22:00 进行月度 5GToB 模板升级维护，请提前归档当日巡检报告…"
            />
          </Form.Item>
          <div className={styles.formFooterRow}>
            <Button
              icon={<UndoOutlined />}
              disabled={watchedContent === undefined || watchedContent === announcement}
              onClick={() => form.setFieldsValue({ content: announcement })}
            >
              还原已发布内容
            </Button>
            <Button
              htmlType="submit"
              type="primary"
              icon={<SendOutlined />}
              loading={saving}
            >
              发布并同步公告
            </Button>
          </div>
        </Form>
      </div>
    </div>
  )
}

export function UserManagementSection({
  users,
  currentUser,
  loading,
  announcement,
  onOpenCreateUser,
  onOpenResetPassword,
  onToggleRole,
  onToggleStatus,
  onDeleteUser,
  onAnnouncementSaved,
}: {
  users: User[]
  currentUser: User | null
  loading: boolean
  announcement: string
  onOpenCreateUser: () => void
  onOpenResetPassword: (user: User) => void
  onToggleRole: (user: User, nextIsAdmin: boolean) => void | Promise<void>
  onToggleStatus: (user: User, nextIsActive: boolean) => void | Promise<void>
  onDeleteUser: (user: User) => void | Promise<void>
  onAnnouncementSaved: (content: string) => void
}) {
  const [keyword, setKeyword] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const stats = useMemo(() => {
    const adminCount = users.filter((item) => item.is_admin).length
    const disabledCount = users.filter((item) => item.is_active === false).length
    return {
      total: users.length,
      adminCount,
      disabledCount,
    }
  }, [users])

  const filteredUsers = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return users
    return users.filter(
      (item) =>
        item.username.toLowerCase().includes(q) ||
        item.role_label.toLowerCase().includes(q),
    )
  }, [users, keyword])

  const runAction = async (key: string, fn: () => void | Promise<void>) => {
    setBusyAction(key)
    try {
      await fn()
    } finally {
      setBusyAction((prev) => (prev === key ? null : prev))
    }
  }

  const columns: ColumnsType<User> = [
    {
      title: '用户名',
      dataIndex: 'username',
      render: (username: string, record) => {
        const isSelf = currentUser?.id === record.id
        const isActive = record.is_active !== false
        return (
          <span className={styles.userRowLabel}>
            <span
              className={`${styles.avatarBadge} ${
                !isActive
                  ? styles.avatarBadgeDisabled
                  : record.is_admin
                    ? ''
                    : styles.avatarBadgeNeutral
              }`}
            >
              {username.slice(0, 1).toUpperCase()}
            </span>
            <strong className={isActive ? styles.userNameText : styles.userNameMuted}>
              {username}
            </strong>
            {isSelf && (
              <Tag variant="filled" color="cyan">
                当前
              </Tag>
            )}
          </span>
        )
      },
    },
    {
      title: '角色',
      dataIndex: 'role_label',
      width: 130,
      render: (roleLabel: string, record) =>
        record.is_admin ? (
          <Tag variant="filled" color="blue" icon={<SafetyCertificateOutlined />}>
            {roleLabel || '管理员'}
          </Tag>
        ) : (
          <Tag variant="filled">{roleLabel || '普通用户'}</Tag>
        ),
    },
    {
      title: '状态',
      key: 'status',
      width: 100,
      render: (_, record) =>
        record.is_active === false ? (
          <Tag variant="filled" color="error">
            已停用
          </Tag>
        ) : (
          <Tag variant="filled" color="success">
            正常
          </Tag>
        ),
    },
    {
      title: '任务数',
      key: 'job_count',
      width: 90,
      align: 'right',
      render: (_, record) => <MonoText>{record.job_count ?? 0}</MonoText>,
    },
    {
      title: '最后登录',
      width: 210,
      render: (_, record) =>
        record.last_login_at ? (
          <div className={styles.jobCellStack}>
            <span>{formatRelativeTime(record.last_login_at)}</span>
            <TimeText value={record.last_login_at} />
          </div>
        ) : (
          <span className={styles.mutedMeta}>从未登录</span>
        ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 360,
      render: (_, record) => {
        const isSelf = currentUser?.id === record.id
        const isLocal = record.username === 'local'
        const isActive = record.is_active !== false
        const jobCount = record.job_count ?? 0

        const roleDisabledReason = isSelf ? '不能修改当前登录账号的角色' : null
        const statusDisabledReason = isSelf
          ? '不能停用当前登录账号'
          : isLocal
            ? '系统内置 local 账号不可停用'
            : null
        const deleteDisabledReason = isSelf
          ? '不能删除当前登录账号'
          : isLocal
            ? '系统内置 local 账号不可删除'
            : jobCount > 0
              ? '该用户有关联巡检任务，请改用停用账号'
              : null

        const roleActionKey = `${record.id}:role`
        const statusActionKey = `${record.id}:status`
        const deleteActionKey = `${record.id}:delete`

        return (
          <div className={styles.userActions}>
            {roleDisabledReason ? (
              <Tooltip title={roleDisabledReason}>
                <span>
                  <Button type="link" size="small" icon={<SwapOutlined />} disabled>
                    {record.is_admin ? '降为普通用户' : '设为管理员'}
                  </Button>
                </span>
              </Tooltip>
            ) : (
              <Popconfirm
                title={
                  record.is_admin
                    ? `确认将「${record.username}」降为普通用户？`
                    : `确认将「${record.username}」设为管理员？`
                }
                description={
                  record.is_admin
                    ? '降权后该账号将无法访问系统治理中心与 SMTP / 白名单配置。'
                    : '升级后该账号将获得全部治理配置、用户管理与安全审计权限。'
                }
                okText="确认变更"
                cancelText="取消"
                onConfirm={() =>
                  void runAction(roleActionKey, () =>
                    onToggleRole(record, !record.is_admin),
                  )
                }
              >
                <Button
                  type="link"
                  size="small"
                  icon={<SwapOutlined />}
                  loading={busyAction === roleActionKey}
                >
                  {record.is_admin ? '降为普通用户' : '设为管理员'}
                </Button>
              </Popconfirm>
            )}

            {statusDisabledReason ? (
              <Tooltip title={statusDisabledReason}>
                <span>
                  <Button
                    type="link"
                    size="small"
                    icon={isActive ? <StopOutlined /> : <CheckCircleOutlined />}
                    disabled
                  >
                    {isActive ? '停用' : '启用'}
                  </Button>
                </span>
              </Tooltip>
            ) : (
              <Popconfirm
                title={
                  isActive
                    ? `确认停用账号「${record.username}」？`
                    : `确认重新启用账号「${record.username}」？`
                }
                description={
                  isActive
                    ? '停用后该账号将被立即强制下线且无法登录'
                    : '启用后该账号可立即使用原凭据恢复登录'
                }
                okText={isActive ? '确认停用' : '确认启用'}
                cancelText="取消"
                okButtonProps={isActive ? { danger: true } : undefined}
                onConfirm={() =>
                  void runAction(statusActionKey, () =>
                    onToggleStatus(record, !isActive),
                  )
                }
              >
                <Button
                  type="link"
                  size="small"
                  danger={isActive}
                  icon={isActive ? <StopOutlined /> : <CheckCircleOutlined />}
                  loading={busyAction === statusActionKey}
                >
                  {isActive ? '停用' : '启用'}
                </Button>
              </Popconfirm>
            )}

            <Button
              type="link"
              size="small"
              icon={<KeyOutlined />}
              onClick={() => onOpenResetPassword(record)}
            >
              重置密码
            </Button>

            {deleteDisabledReason ? (
              <Tooltip title={deleteDisabledReason}>
                <span>
                  <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled>
                    删除
                  </Button>
                </span>
              </Tooltip>
            ) : (
              <Popconfirm
                title={`确认永久删除账号「${record.username}」？`}
                description="删除操作不可撤销，该账号的所有在线会话与暂存数据将被一并清理。"
                okText="确认删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() =>
                  void runAction(deleteActionKey, () => onDeleteUser(record))
                }
              >
                <Button
                  type="link"
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  loading={busyAction === deleteActionKey}
                >
                  删除
                </Button>
              </Popconfirm>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <div className={styles.sectionStack}>
      {/* 上方全宽卡片：完整账号治理工作台 */}
      <div className={styles.panelCard}>
        <div className={styles.cardHeaderBar}>
          <div className={styles.cardTitleGroup}>
            <h3 className={styles.cardTitle}>
              <TeamOutlined />
              平台账号治理工作台
            </h3>
            <span className={styles.cardSubtitle}>
              支持角色权限升降、即时停用踢下线、密码重置与安全删除防护
            </span>
          </div>
          <div className={styles.toolbarRight}>
            <Button
              icon={<NotificationOutlined />}
              onClick={() =>
                document
                  .getElementById('admin-announcement-card')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }
            >
              置顶公告广播
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={onOpenCreateUser}
            >
              新增用户
            </Button>
          </div>
        </div>

        <div className={styles.panelToolbar}>
          <div className={styles.toolbarLeft}>
            <div className={styles.userSummaryStrip}>
              <span className={styles.summaryChip}>
                总用户 <MonoText>{stats.total}</MonoText>
              </span>
              <span className={`${styles.summaryChip} ${styles.summaryChipPrimary}`}>
                管理员 <MonoText>{stats.adminCount}</MonoText>
              </span>
              <span
                className={`${styles.summaryChip} ${
                  stats.disabledCount > 0 ? styles.summaryChipDanger : ''
                }`}
              >
                已停用 <MonoText>{stats.disabledCount}</MonoText>
              </span>
            </div>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索用户名或角色…"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              className={styles.searchInput}
            />
          </div>
          <span className={styles.mutedMeta}>
            显示 <MonoText>{filteredUsers.length}</MonoText> /{' '}
            <MonoText>{users.length}</MonoText>
          </span>
        </div>

        <div className={styles.panelBody}>
          <Table<User>
            rowKey="id"
            size="small"
            columns={columns}
            dataSource={filteredUsers}
            loading={loading}
            pagination={false}
            scroll={{ x: 1060 }}
            locale={{
              emptyText: <EmptyState title="未找到匹配的平台账号" />,
            }}
          />
        </div>
      </div>

      {/* 下方全宽卡片：系统置顶公告广播台（随 announcement 变更自动同步初始值） */}
      <AnnouncementBroadcastCard
        key={announcement}
        announcement={announcement}
        onSaved={onAnnouncementSaved}
      />
    </div>
  )
}
