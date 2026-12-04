import { KeyOutlined, LockOutlined } from '@ant-design/icons'
import { Button, Form, Input, Modal } from 'antd'
import { useState } from 'react'

import { MonoText } from '../common'
import type { User } from '../../lib/types'
import styles from './admin.module.css'

export function ResetPasswordModal({
  open,
  user,
  onCancel,
  onSubmit,
}: {
  open: boolean
  user: User | null
  onCancel: () => void
  onSubmit: (values: { new_password: string }) => void | Promise<void>
}) {
  const [form] = Form.useForm<{ new_password: string }>()
  const [submitting, setSubmitting] = useState(false)

  const handleFinish = async (values: { new_password: string }) => {
    setSubmitting(true)
    try {
      await onSubmit({ new_password: values.new_password.trim() })
      form.resetFields()
    } catch {
      // 调用方已弹出错误提示，保持弹窗开启
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancel = () => {
    if (submitting) return
    form.resetFields()
    onCancel()
  }

  return (
    <Modal
      title="管理员重置账号密码"
      width={440}
      centered
      open={open}
      footer={null}
      onCancel={handleCancel}
      destroyOnHidden
    >
      <div className={styles.modalHintBox}>
        <KeyOutlined />
        <span>
          正在为账号 <MonoText>{user?.username ?? '-'}</MonoText>{' '}
          设置新密码；确认重置后，该账号在所有已登录终端上的会话将被立即强制下线。
        </span>
      </div>

      <Form
        form={form}
        layout="vertical"
        onFinish={(values) => void handleFinish(values)}
      >
        <Form.Item
          name="new_password"
          label="新登录密码"
          rules={[
            { required: true, whitespace: true, message: '请输入新密码' },
            { min: 8, message: '密码长度不能少于 8 位字符' },
          ]}
        >
          <Input.Password
            prefix={<LockOutlined />}
            placeholder="请输入不少于 8 位的新密码"
            autoComplete="new-password"
          />
        </Form.Item>

        <div className={styles.modalFooter}>
          <Button onClick={handleCancel} disabled={submitting}>
            取消
          </Button>
          <Button htmlType="submit" type="primary" loading={submitting}>
            确认重置并清理会话
          </Button>
        </div>
      </Form>
    </Modal>
  )
}
