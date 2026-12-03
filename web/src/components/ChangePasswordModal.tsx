import { KeyOutlined, LockOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { App as AntApp, Button, Form, Input, Modal } from 'antd'
import { useState } from 'react'

import { request } from '../lib/api'
import styles from './AppShell.module.css'

type PasswordFormValues = {
  old_password: string
  new_password: string
  confirm_password: string
}

export type ChangePasswordModalProps = {
  open: boolean
  username?: string
  onClose: () => void
}

export function ChangePasswordModal({ open, username, onClose }: ChangePasswordModalProps) {
  const [form] = Form.useForm<PasswordFormValues>()
  const { message } = AntApp.useApp()
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const handleClose = () => {
    if (submitting) return
    form.resetFields()
    setErrorText(null)
    onClose()
  }

  const handleFinish = async (values: PasswordFormValues) => {
    setSubmitting(true)
    setErrorText(null)
    try {
      await request<{ ok: boolean }>('/auth/password', {
        method: 'PUT',
        body: JSON.stringify({
          old_password: values.old_password,
          new_password: values.new_password,
        }),
      })
      message.success('登录密码已更新')
      form.resetFields()
      setErrorText(null)
      onClose()
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : '修改密码失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      footer={null}
      width={440}
      centered
      closable={!submitting}
      maskClosable={!submitting}
      destroyOnHidden
      title={
        <span className={styles.modalTitleWrap}>
          <span className={styles.modalTitleIcon}>
            <SafetyCertificateOutlined />
          </span>
          <span>修改登录密码</span>
        </span>
      }
    >
      <div className={styles.passwordHintBox}>
        <span>
          正在更新账号 <strong className={styles.monoCode}>{username ?? '当前用户'}</strong>{' '}
          的认证凭据；修改成功后将自动注销其他设备会话，当前浏览器保持在线。
        </span>
      </div>

      {errorText && (
        <div className={styles.modalErrorBanner} role="alert">
          {errorText}
        </div>
      )}

      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        onValuesChange={() => {
          if (errorText) setErrorText(null)
        }}
        onFinish={(values) => void handleFinish(values)}
      >
        <Form.Item
          name="old_password"
          label="当前密码"
          rules={[{ required: true, message: '请输入当前登录密码' }]}
        >
          <Input.Password
            size="large"
            prefix={<LockOutlined className={styles.fieldIcon} />}
            placeholder="输入正在使用的密码"
            autoComplete="current-password"
          />
        </Form.Item>

        <Form.Item
          name="new_password"
          label="新密码"
          dependencies={['old_password']}
          rules={[
            { required: true, message: '请输入新密码' },
            ({ getFieldValue }) => ({
              validator(_, value: string | undefined) {
                if (!value) return Promise.resolve()
                if (value.trim().length < 8) {
                  return Promise.reject(new Error('新密码有效长度不能少于 8 位'))
                }
                if (value === getFieldValue('old_password')) {
                  return Promise.reject(new Error('新密码不能与当前密码相同'))
                }
                return Promise.resolve()
              },
            }),
          ]}
        >
          <Input.Password
            size="large"
            prefix={<KeyOutlined className={styles.fieldIcon} />}
            placeholder="至少 8 位字符，不可与当前密码相同"
            autoComplete="new-password"
          />
        </Form.Item>

        <Form.Item
          name="confirm_password"
          label="确认新密码"
          dependencies={['new_password']}
          rules={[
            { required: true, message: '请再次输入新密码' },
            ({ getFieldValue }) => ({
              validator(_, value: string | undefined) {
                if (!value || getFieldValue('new_password') === value) {
                  return Promise.resolve()
                }
                return Promise.reject(new Error('两次输入的新密码不一致'))
              },
            }),
          ]}
        >
          <Input.Password
            size="large"
            prefix={<SafetyCertificateOutlined className={styles.fieldIcon} />}
            placeholder="再次输入新密码进行核验"
            autoComplete="new-password"
          />
        </Form.Item>

        <div className={styles.modalActions}>
          <Button onClick={handleClose} disabled={submitting}>
            取消
          </Button>
          <Button type="primary" htmlType="submit" loading={submitting}>
            确认更新密码
          </Button>
        </div>
      </Form>
    </Modal>
  )
}
