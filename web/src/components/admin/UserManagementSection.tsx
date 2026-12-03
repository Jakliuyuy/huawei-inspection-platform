import {
  EyeOutlined,
  KeyOutlined,
  NotificationOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SendOutlined,
  TeamOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import { App as AntApp, Button, Form, Input, Table, Tag } from 'antd'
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
    <div className={styles.panelCard}>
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
              rows={5}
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
  loading,
  announcement,
  onOpenCreateUser,
  onOpenResetPassword,
  onAnnouncementSaved,
}: {
  users: User[]
  loading: boolean
  announcement: string
  onOpenCreateUser: () => void
  onOpenResetPassword: (user: User) => void
  onAnnouncementSaved: (content: string) => void
}) {
  const [keyword, setKeyword] = useState('')

  const adminCount = useMemo(
    () => users.filter((item) => item.is_admin).length,
    [users],
  )

  const filteredUsers = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return users
    return users.filter(
      (item) =>
        item.username.toLowerCase().includes(q) ||
        item.role_label.toLowerCase().includes(q),
    )
  }, [users, keyword])

  const columns: ColumnsType<User> = [
    {
      title: '平台账号',
      dataIndex: 'username',
      width: 175,
      render: (username: string, record) => (
        <span className={styles.userRowLabel}>
          <span
            className={`${styles.avatarBadge} ${
              record.is_admin ? '' : styles.avatarBadgeNeutral
            }`}
          >
            {username.slice(0, 1).toUpperCase()}
          </span>
          <strong>{username}</strong>
        </span>
      ),
    },
    {
      title: '权限角色',
      dataIndex: 'role_label',
      width: 120,
      render: (roleLabel: string, record) =>
        record.is_admin ? (
          <Tag variant="filled" color="blue" icon={<SafetyCertificateOutlined />}>
            {roleLabel}
          </Tag>
        ) : (
          <Tag variant="filled">{roleLabel}</Tag>
        ),
    },
    {
      title: '创建时间',
      width: 165,
      render: (_, record) => <TimeText value={record.created_at} />,
    },
    {
      title: '最近登录',
      width: 185,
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
      width: 115,
      render: (_, record) => (
        <Button
          type="link"
          size="small"
          icon={<KeyOutlined />}
          onClick={() => onOpenResetPassword(record)}
        >
          重置密码
        </Button>
      ),
    },
  ]

  return (
    <div className={styles.userGrid}>
      {/* 左栏：账号权限表 */}
      <div className={styles.panelCard}>
        <div className={styles.cardHeaderBar}>
          <div className={styles.cardTitleGroup}>
            <h3 className={styles.cardTitle}>
              <TeamOutlined />
              平台账号与权限目录
            </h3>
            <span className={styles.cardSubtitle}>
              共 <MonoText>{users.length}</MonoText> 个账号 · 管理员{' '}
              <MonoText>{adminCount}</MonoText> 名 · 普通操作员{' '}
              <MonoText>{Math.max(0, users.length - adminCount)}</MonoText> 名
            </span>
          </div>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={onOpenCreateUser}
          >
            新增用户
          </Button>
        </div>

        <div className={styles.panelToolbar}>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索账号用户名或角色…"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            className={styles.searchInput}
          />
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
            scroll={{ x: 720 }}
            locale={{
              emptyText: <EmptyState title="未找到匹配的平台账号" />,
            }}
          />
        </div>
      </div>

      {/* 右栏：系统置顶公告广播台（随 announcement 变更自动同步初始值） */}
      <AnnouncementBroadcastCard
        key={announcement}
        announcement={announcement}
        onSaved={onAnnouncementSaved}
      />
    </div>
  )
}
