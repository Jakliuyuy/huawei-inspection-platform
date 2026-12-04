import {
  LockOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  UserAddOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { Button, Form, Input, Modal, Segmented } from 'antd'
import { useState } from 'react'

import styles from './admin.module.css'

export function CreateUserModal({
  open,
  onCancel,
  onSubmit,
}: {
  open: boolean
  onCancel: () => void
  onSubmit: (values: {
    username: string
    password: string
    is_admin: boolean
  }) => void | Promise<void>
}) {
  const [form] = Form.useForm<{
    username: string
    password: string
    is_admin: boolean
  }>()
  const [submitting, setSubmitting] = useState(false)
  const watchedIsAdmin = Form.useWatch('is_admin', form) ?? false

  const handleFinish = async (values: {
    username: string
    password: string
    is_admin: boolean
  }) => {
    setSubmitting(true)
    try {
      await onSubmit({
        username: values.username.trim(),
        password: values.password,
        is_admin: values.is_admin,
      })
      form.resetFields()
    } catch {
      // 错误提示由调用方统一弹出，此处保持弹窗打开以便修正重试
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title="创建平台操作账号"
      width={480}
      centered
      open={open}
      footer={null}
      onCancel={onCancel}
      destroyOnHidden
    >
      <div className={styles.modalHintBox}>
        <UserAddOutlined />
        <span>
          普通操作员仅可执行日常日志上传、巡检报告生成与从管理员预设白名单内删减发信；平台管理员额外拥有 SMTP 发件配置、系统白名单维护、账号治理、模板编排与安全审计权限。
        </span>
      </div>

      <Form
        form={form}
        layout="vertical"
        initialValues={{ is_admin: false }}
        onFinish={(values) => void handleFinish(values)}
      >
        <Form.Item
          name="username"
          label="登录用户名"
          rules={[
            { required: true, whitespace: true, message: '请输入登录用户名' },
            { min: 2, max: 32, message: '用户名长度须在 2 - 32 位字符之间' },
          ]}
        >
          <Input
            prefix={<UserOutlined />}
            placeholder="例如 zhangsan 或 noc_operator"
            autoComplete="off"
          />
        </Form.Item>

        <Form.Item
          name="password"
          label="初始登录密码"
          extra="密码至少 8 位字符，不可全为空格；创建后用户可登录后自行修改密码。"
          rules={[
            { required: true, whitespace: true, message: '请输入初始登录密码' },
            { min: 8, message: '密码长度不能少于 8 位字符' },
          ]}
        >
          <Input.Password
            prefix={<LockOutlined />}
            placeholder="至少 8 位字符，建议包含字母与数字"
            autoComplete="new-password"
          />
        </Form.Item>

        <Form.Item
          name="is_admin"
          label="账号权限角色"
          extra={
            watchedIsAdmin
              ? '平台管理员：可访问「系统治理与配置全景中心」，维护 SMTP 授权码、白名单与全部账号。'
              : '普通操作员：仅能操作本人巡检任务，发信时无法向白名单外邮箱投递。'
          }
        >
          <Segmented
            block
            options={[
              {
                label: '普通操作员',
                value: false,
                icon: <TeamOutlined />,
              },
              {
                label: '平台管理员',
                value: true,
                icon: <SafetyCertificateOutlined />,
              },
            ]}
          />
        </Form.Item>

        <div className={styles.modalFooter}>
          <Button onClick={onCancel} disabled={submitting}>
            取消
          </Button>
          <Button htmlType="submit" type="primary" loading={submitting}>
            创建账号
          </Button>
        </div>
      </Form>
    </Modal>
  )
}
