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
  const [submitting, setSubmitting] = useState(false)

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
    } catch {
      // 错误提示由调用方统一弹出，此处保持弹窗打开以便修正重试
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title="创建平台操作账号"
      width={460}
      open={open}
      footer={null}
      onCancel={onCancel}
      destroyOnHidden
    >
      <div className={styles.modalHintBox}>
        <UserAddOutlined />
        <span>
          普通操作员可执行日常日志上传、巡检报告生成与邮件投递；管理员额外拥有模板编排、归档删除与安全审计权限。
        </span>
      </div>

      <Form
        layout="vertical"
        initialValues={{ is_admin: false }}
        onFinish={(values) => void handleFinish(values)}
      >
        <Form.Item
          name="username"
          label="登录用户名"
          rules={[
            { required: true, whitespace: true, message: '请输入登录用户名' },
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
          rules={[
            { required: true, message: '请输入初始登录密码' },
            { min: 8, message: '密码长度不能少于 8 位字符' },
          ]}
        >
          <Input.Password
            prefix={<LockOutlined />}
            placeholder="至少 8 位字符，创建后用户可自行修改"
            autoComplete="new-password"
          />
        </Form.Item>

        <Form.Item name="is_admin" label="账号权限角色">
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
