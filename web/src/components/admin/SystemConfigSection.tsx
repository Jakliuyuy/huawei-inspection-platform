import {
  ApiOutlined,
  CheckCircleOutlined,
  ClusterOutlined,
  DownOutlined,
  EditOutlined,
  EyeOutlined,
  FileTextOutlined,
  HddOutlined,
  LockOutlined,
  MailOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  SearchOutlined,
  SendOutlined,
  UndoOutlined,
  UpOutlined,
} from '@ant-design/icons'
import {
  App as AntApp,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Table,
  Tag,
  Tooltip,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useMemo, useState } from 'react'

import { WordDocIcon } from '../brand/BrandGraphics'
import { BentoStatCard, CopyTextButton, EmptyState, MonoText, PageSkeleton } from '../common'
import { request } from '../../lib/api'
import { formatTime } from '../../lib/format'
import { resolveSystemPeriodBadge } from '../../lib/job'
import type {
  EmailSettingsResponse,
  SystemConfigItem,
  SystemConfigsResponse,
} from '../../lib/types'
import styles from './admin.module.css'

type ConfigScopeFilter = 'all' | 'daily' | 'monthly' | 'dynamic'

type SmtpFormValues = {
  host: string
  port: number
  username: string
  from_name: string
  password?: string
}

const MAX_RECIPIENTS = 20
const DEFAULT_EMAIL_BODY_TEMPLATE = '尊敬的领导，{M}月{D}日设备巡检结果无异常，见附件'
const MAX_EMAIL_BODY_LENGTH = 2000
const EMAIL_BODY_DATE_TOKENS = [
  { token: '{M}月{D}日', label: 'M月D日（如 12月3日）' },
  { token: '{YYYY}年{M}月{D}日', label: 'YYYY年M月D日' },
  { token: '{YYYY-MM-DD}', label: 'YYYY-MM-DD' },
] as const
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function renderEmailBodyPreview(template: string): string {
  const now = new Date()
  const year = String(now.getFullYear())
  const month = String(now.getMonth() + 1)
  const day = String(now.getDate())
  const mm = month.padStart(2, '0')
  const dd = day.padStart(2, '0')
  return template
    .replaceAll('{YYYY-MM-DD}', `${year}-${mm}-${dd}`)
    .replaceAll('{YYYY}', year)
    .replaceAll('{MM}', mm)
    .replaceAll('{M}', month)
    .replaceAll('{DD}', dd)
    .replaceAll('{D}', day)
}

function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim())
}

function normalizeRecipientList(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const cleaned = raw.trim()
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(cleaned)
  }
  return result
}

function renderSourceTag(settings: EmailSettingsResponse | null) {
  if (!settings || settings.source === 'unconfigured' || !settings.configured) {
    return (
      <Tag variant="filled" color="warning">
        未配置发件箱
      </Tag>
    )
  }
  if (settings.source === 'database') {
    return (
      <Tag variant="filled" color="success">
        后台配置生效
      </Tag>
    )
  }
  return (
    <Tag variant="filled" color="blue">
      环境变量生效
    </Tag>
  )
}

function SmtpSettingsCard({
  emailSettings,
  loading,
  onRefresh,
}: {
  emailSettings: EmailSettingsResponse | null
  loading: boolean
  onRefresh: () => void | Promise<void>
}) {
  const { message } = AntApp.useApp()
  const [form] = Form.useForm<SmtpFormValues>()
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null)
  const defaultExpanded = Boolean(emailSettings && !emailSettings.configured)
  const expanded = manualExpanded ?? defaultExpanded
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)

  const [testModalOpen, setTestModalOpen] = useState(false)
  const [testRecipient, setTestRecipient] = useState('')
  const [testing, setTesting] = useState(false)
  const [testFeedback, setTestFeedback] = useState<{
    ok: boolean
    text: string
  } | null>(null)

  useEffect(() => {
    if (!emailSettings || !expanded) return
    form.setFieldsValue({
      host: emailSettings.host || '',
      port: emailSettings.port || 465,
      username: emailSettings.username || '',
      from_name: emailSettings.from_name || '',
      password: '',
    })
  }, [emailSettings, expanded, form])

  const handleSave = async (values: SmtpFormValues) => {
    setSaving(true)
    try {
      await request<EmailSettingsResponse>('/admin/email-settings', {
        method: 'PUT',
        body: JSON.stringify({
          host: values.host.trim(),
          port: Number(values.port) || 465,
          username: values.username.trim(),
          from_name: (values.from_name ?? '').trim(),
          password: values.password ?? '',
        }),
      })
      form.setFieldValue('password', '')
      message.success('SMTP 发件配置已保存并立即生效')
      await onRefresh()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存 SMTP 配置失败')
    } finally {
      setSaving(false)
    }
  }

  const handleResetToEnv = async () => {
    setResetting(true)
    try {
      await request<EmailSettingsResponse>('/admin/email-settings', {
        method: 'PUT',
        body: JSON.stringify({ reset_to_env: true }),
      })
      form.setFieldValue('password', '')
      message.success('已恢复环境变量默认 SMTP 配置')
      await onRefresh()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '恢复默认 SMTP 配置失败')
    } finally {
      setResetting(false)
    }
  }

  const openTestModal = () => {
    setTestFeedback(null)
    setTestModalOpen(true)
  }

  const handleRunTest = async () => {
    const recipient = testRecipient.trim()
    if (recipient && !isValidEmail(recipient)) {
      setTestFeedback({ ok: false, text: '测试收件邮箱格式不正确，请检查后重试' })
      return
    }

    const currentValues = expanded ? form.getFieldsValue() : ({} as Partial<SmtpFormValues>)
    const payload: Record<string, unknown> = {}
    if (currentValues.host?.trim()) payload.host = currentValues.host.trim()
    if (currentValues.port) payload.port = Number(currentValues.port)
    if (currentValues.username?.trim()) payload.username = currentValues.username.trim()
    if (currentValues.from_name !== undefined) payload.from_name = currentValues.from_name.trim()
    if (currentValues.password) payload.password = currentValues.password
    if (recipient) payload.test_recipient = recipient

    setTesting(true)
    setTestFeedback(null)
    try {
      const result = await request<{ ok: boolean; message?: string }>(
        '/admin/email-settings/test',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      )
      const tip =
        result.message ||
        (recipient ? `测试邮件已投递至 ${recipient}` : 'SMTP SSL 登录认证测试通过')
      setTestFeedback({ ok: true, text: tip })
      message.success(tip)
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'SMTP 连通测试失败'
      setTestFeedback({ ok: false, text: detail })
      message.error(detail)
    } finally {
      setTesting(false)
    }
  }

  const previewHost =
    (expanded ? form.getFieldValue('host') : undefined) || emailSettings?.host || '未填写'
  const previewPort =
    (expanded ? form.getFieldValue('port') : undefined) || emailSettings?.port || 465
  const previewUser =
    (expanded ? form.getFieldValue('username') : undefined) || emailSettings?.username || '未填写'

  return (
    <div className={styles.panelCard}>
      <div
        className={`${styles.cardHeaderBar} ${
          !expanded ? styles.cardHeaderBarCollapsed : ''
        }`}
      >
        <div className={styles.cardTitleGroup}>
          <div className={styles.smtpHeaderTitleRow}>
            <h3 className={styles.cardTitle}>
              <MailOutlined />
              SMTP 发件邮箱与授权码配置
            </h3>
            {renderSourceTag(emailSettings)}
            {emailSettings?.has_password && (
              <Tag variant="filled" color="cyan" icon={<LockOutlined />}>
                已配置授权码
              </Tag>
            )}
          </div>
          <span className={styles.cardSubtitle}>
            {emailSettings?.updated_at ? (
              <>
                最近由 <MonoText>{emailSettings.updated_by || '管理员'}</MonoText> 更新于{' '}
                <MonoText>{formatTime(emailSettings.updated_at)}</MonoText> · 保存后即刻生效，无需重启服务
              </>
            ) : (
              '仅平台管理员可维护发件凭据；保存后即刻生效，普通用户发信时无权查看或修改授权码'
            )}
          </span>
        </div>

        <div className={styles.toolbarRight}>
          {!expanded && emailSettings?.configured && (
            <span className={styles.monoMeta}>
              {emailSettings.host}:{emailSettings.port} · {emailSettings.username}
            </span>
          )}
          {!expanded && (
            <Button size="small" icon={<ApiOutlined />} onClick={openTestModal}>
              测试连通
            </Button>
          )}
          <Button
            size="small"
            icon={expanded ? <UpOutlined /> : <DownOutlined />}
            onClick={() => setManualExpanded((prev) => !(prev ?? defaultExpanded))}
          >
            {expanded ? '收起配置' : '展开配置'}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className={styles.panelBodyPadded}>
          <Form<SmtpFormValues>
            form={form}
            layout="vertical"
            disabled={loading && !emailSettings}
            initialValues={{
              host: emailSettings?.host ?? '',
              port: emailSettings?.port ?? 465,
              username: emailSettings?.username ?? '',
              from_name: emailSettings?.from_name ?? '华为巡检云平台',
              password: '',
            }}
            onFinish={(values) => void handleSave(values)}
          >
            <div className={styles.smtpFormGrid}>
              <Form.Item
                name="host"
                label="SMTP 服务器"
                rules={[{ required: true, whitespace: true, message: '请输入 SMTP 服务器地址' }]}
              >
                <Input placeholder="例如 smtp.163.com 或 smtp.139.com" autoComplete="off" />
              </Form.Item>

              <Form.Item
                name="port"
                label="SSL 端口"
                rules={[
                  { required: true, message: '请输入端口' },
                  {
                    type: 'number',
                    min: 1,
                    max: 65535,
                    message: '端口须在 1 - 65535 之间',
                  },
                ]}
              >
                <InputNumber
                  min={1}
                  max={65535}
                  placeholder="465"
                  className={styles.fullWidthInput}
                />
              </Form.Item>

              <Form.Item
                name="username"
                label="发件邮箱账号"
                rules={[
                  { required: true, whitespace: true, message: '请输入发件邮箱账号' },
                  {
                    validator: (_, value: string | undefined) => {
                      if (!value || !value.trim() || isValidEmail(value)) {
                        return Promise.resolve()
                      }
                      return Promise.reject(new Error('请输入合法的邮箱地址'))
                    },
                  },
                ]}
              >
                <Input placeholder="例如 noc_report@163.com" autoComplete="off" />
              </Form.Item>

              <Form.Item name="from_name" label="发件人显示名称">
                <Input placeholder="例如 华为巡检云平台" autoComplete="off" />
              </Form.Item>

              <Form.Item
                name="password"
                label="邮箱授权码"
                className={styles.smtpPasswordField}
              >
                <Input.Password
                  prefix={<LockOutlined />}
                  autoComplete="new-password"
                  placeholder={
                    emailSettings?.has_password
                      ? '已保存授权码，留空则保持不变'
                      : '请输入 SMTP 授权码 / 客户端专用密码'
                  }
                />
              </Form.Item>
            </div>

            <div className={styles.smtpFooterBar}>
              <span className={styles.mutedMeta}>
                <SafetyCertificateOutlined /> 授权码仅安全落库且接口永不回显明文；若未修改授权码，留空保存即可。
              </span>
              <div className={styles.toolbarRight}>
                {emailSettings?.source === 'database' && (
                  <Popconfirm
                    title="恢复环境变量默认 SMTP 配置？"
                    description="将清除后台保存的数据库配置，回退至部署环境变量（.env）设置。"
                    okText="确认恢复"
                    cancelText="取消"
                    onConfirm={() => void handleResetToEnv()}
                  >
                    <Button icon={<UndoOutlined />} loading={resetting}>
                      恢复环境变量默认
                    </Button>
                  </Popconfirm>
                )}
                <Button icon={<ApiOutlined />} onClick={openTestModal}>
                  测试连通 / 发测试信
                </Button>
                <Button
                  type="primary"
                  htmlType="submit"
                  icon={<SaveOutlined />}
                  loading={saving}
                >
                  保存 SMTP 配置
                </Button>
              </div>
            </div>
          </Form>
        </div>
      )}

      <Modal
        title="SMTP 连通性测试与发信验证"
        width={480}
        open={testModalOpen}
        centered
        onCancel={() => {
          if (!testing) setTestModalOpen(false)
        }}
        footer={null}
        destroyOnHidden
      >
        <div className={styles.modalHintBox}>
          <ApiOutlined />
          <span>
            将优先使用当前表单中填写的参数进行 SSL 登录验证（授权码留空时自动沿用已保存的生效授权码）。
          </span>
        </div>

        <div className={styles.smtpTestSummary}>
          <div>
            <span className={styles.mutedMeta}>目标网关：</span>
            <MonoText>
              {previewHost}:{previewPort}
            </MonoText>
          </div>
          <div>
            <span className={styles.mutedMeta}>发件账号：</span>
            <MonoText>{previewUser}</MonoText>
          </div>
        </div>

        <div className={styles.whitelistFieldBlock}>
          <label className={styles.fieldLabel} htmlFor="smtp-test-recipient">
            测试收件邮箱（可选）
          </label>
          <Input
            id="smtp-test-recipient"
            allowClear
            prefix={<MailOutlined />}
            placeholder="留空仅验证 SMTP 登录；填入邮箱将发送一封测试信"
            value={testRecipient}
            onChange={(event) => {
              setTestRecipient(event.target.value)
              if (testFeedback) setTestFeedback(null)
            }}
            onPressEnter={() => void handleRunTest()}
          />
        </div>

        {testFeedback && (
          <div
            className={`${styles.feedbackBanner} ${
              testFeedback.ok ? styles.feedbackSuccess : styles.feedbackError
            }`}
          >
            {testFeedback.text}
          </div>
        )}

        <div className={styles.modalFooter}>
          <Button onClick={() => setTestModalOpen(false)} disabled={testing}>
            关闭
          </Button>
          <Button
            type="primary"
            icon={<SendOutlined />}
            loading={testing}
            onClick={() => void handleRunTest()}
          >
            {testRecipient.trim() ? '发送测试邮件' : '仅测试 SMTP 登录'}
          </Button>
        </div>
      </Modal>
    </div>
  )
}

function GlobalCcSettingsCard({
  emailSettings,
  loading,
  onRefresh,
}: {
  emailSettings: EmailSettingsResponse | null
  loading: boolean
  onRefresh: () => void | Promise<void>
}) {
  const { message } = AntApp.useApp()
  const [draftCc, setDraftCc] = useState<string[]>(
    () => emailSettings?.cc_recipients ?? [],
  )
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setDraftCc(emailSettings?.cc_recipients ?? [])
  }, [emailSettings?.cc_recipients])

  const invalidEmails = draftCc.filter((email) => !isValidEmail(email))
  const overLimit = draftCc.length > MAX_RECIPIENTS
  const hasValidationError = invalidEmails.length > 0 || overLimit
  const savedCount = emailSettings?.cc_recipients?.length ?? 0

  const handleSave = async () => {
    if (hasValidationError) return
    setSaving(true)
    try {
      await request<{
        ok: boolean
        cc_recipients: string[]
        cc_updated_at?: string | null
        cc_updated_by?: string | null
      }>('/admin/email-settings/cc', {
        method: 'PUT',
        body: JSON.stringify({ cc_recipients: draftCc }),
      })
      message.success(
        draftCc.length > 0
          ? `已保存 ${draftCc.length} 位全局固定抄送人`
          : '已清空全局固定抄送人',
      )
      await onRefresh()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存全局抄送人失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.panelCard}>
      <div className={styles.cardHeaderBar}>
        <div className={styles.cardTitleGroup}>
          <div className={styles.smtpHeaderTitleRow}>
            <h3 className={styles.cardTitle}>
              <MailOutlined />
              全局邮件抄送人（固定抄送）
            </h3>
            {savedCount > 0 ? (
              <Tag variant="filled" color="cyan" icon={<LockOutlined />}>
                已配置 {savedCount} 人
              </Tag>
            ) : (
              <Tag variant="filled">未配置抄送人</Tag>
            )}
          </div>
          <span className={styles.cardSubtitle}>
            {emailSettings?.cc_updated_at ? (
              <>
                最近由 <MonoText>{emailSettings.cc_updated_by || '管理员'}</MonoText> 更新于{' '}
                <MonoText>{formatTime(emailSettings.cc_updated_at)}</MonoText> · 所有巡检报告发信将自动抄送
              </>
            ) : (
              '仅平台管理员可增删维护；配置后全部报告发信均固定自动抄送，普通用户仅可见不可取消'
            )}
          </span>
        </div>

        <div className={styles.toolbarRight}>
          <span className={overLimit ? styles.whitelistCountError : styles.monoMeta}>
            {draftCc.length} / {MAX_RECIPIENTS} 人
          </span>
        </div>
      </div>

      <div className={styles.panelBodyPadded}>
        <div className={styles.whitelistFieldBlock}>
          <Select
            mode="tags"
            tokenSeparators={[',', ';', '，', '；', ' ']}
            value={draftCc}
            onChange={(values) => setDraftCc(normalizeRecipientList(values))}
            placeholder="输入或粘贴抄送邮箱地址（支持逗号、分号、空格分隔），按回车确认"
            className={styles.fullWidthInput}
            open={false}
            suffixIcon={null}
            disabled={loading && !emailSettings}
            status={hasValidationError ? 'error' : undefined}
          />

          {invalidEmails.length > 0 && (
            <div className={styles.whitelistError}>
              以下抄送邮箱格式无效，请移除或修正：{invalidEmails.join('、')}
            </div>
          )}
          {overLimit && (
            <div className={styles.whitelistError}>
              全局抄送人最多允许配置 {MAX_RECIPIENTS} 名，当前已超出 {draftCc.length - MAX_RECIPIENTS}{' '}
              名。
            </div>
          )}
        </div>

        <div className={styles.smtpFooterBar}>
          <span className={styles.mutedMeta}>
            <SafetyCertificateOutlined />{' '}
            配置后所有报告邮件发出时均自动固定抄送（与主送人重复时自动去重），普通用户仅可见不可取消。
          </span>
          <div className={styles.toolbarRight}>
            <Button
              disabled={saving || draftCc.length === 0}
              onClick={() => setDraftCc([])}
            >
              清空
            </Button>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={hasValidationError || (loading && !emailSettings)}
              onClick={() => void handleSave()}
            >
              保存抄送人
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function EmailBodyTemplateCard({
  emailSettings,
  loading,
  onRefresh,
}: {
  emailSettings: EmailSettingsResponse | null
  loading: boolean
  onRefresh: () => void | Promise<void>
}) {
  const { message, modal } = AntApp.useApp()
  const effectiveDefault = emailSettings?.default_body_template || DEFAULT_EMAIL_BODY_TEMPLATE
  const serverTemplate = emailSettings?.body_template || effectiveDefault
  const customized = Boolean(emailSettings?.body_template_customized)

  const [draftBody, setDraftBody] = useState<string>(() => serverTemplate)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)

  useEffect(() => {
    setDraftBody(emailSettings?.body_template || emailSettings?.default_body_template || DEFAULT_EMAIL_BODY_TEMPLATE)
  }, [emailSettings?.body_template, emailSettings?.default_body_template])

  const trimmedBody = draftBody.trim()
  const bodyError = !trimmedBody
    ? '邮件正文内容不能为空'
    : trimmedBody.length > MAX_EMAIL_BODY_LENGTH
      ? `邮件正文内容不能超过 ${MAX_EMAIL_BODY_LENGTH} 个字符`
      : null

  const renderedPreview = useMemo(
    () => (trimmedBody ? renderEmailBodyPreview(trimmedBody) : ''),
    [trimmedBody],
  )

  const handleInsertToken = (token: string) => {
    setDraftBody((prev) => `${prev}${token}`)
  }

  const handleSave = async () => {
    if (bodyError) return
    setSaving(true)
    try {
      await request<{
        ok: boolean
        body_template: string
        body_template_customized: boolean
      }>('/admin/email-settings/body', {
        method: 'PUT',
        body: JSON.stringify({ body_template: trimmedBody }),
      })
      message.success('邮件发送正文模板已保存并立即生效')
      await onRefresh()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存邮件正文模板失败')
    } finally {
      setSaving(false)
    }
  }

  const handleReset = () => {
    modal.confirm({
      title: '恢复默认邮件正文模板？',
      content: `将清除自定义正文内容，恢复为默认模板：${effectiveDefault}`,
      okText: '确认恢复',
      cancelText: '取消',
      centered: true,
      onOk: async () => {
        setResetting(true)
        try {
          await request<{
            ok: boolean
            body_template: string
            body_template_customized: boolean
          }>('/admin/email-settings/body', {
            method: 'PUT',
            body: JSON.stringify({ reset: true }),
          })
          message.success('已恢复默认邮件正文模板')
          await onRefresh()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '恢复默认邮件正文模板失败')
        } finally {
          setResetting(false)
        }
      },
    })
  }

  return (
    <div className={styles.panelCard}>
      <div className={styles.cardHeaderBar}>
        <div className={styles.cardTitleGroup}>
          <div className={styles.smtpHeaderTitleRow}>
            <h3 className={styles.cardTitle}>
              <FileTextOutlined />
              邮件发送正文模板
            </h3>
            {customized ? (
              <Tag variant="filled" color="purple">
                已自定义
              </Tag>
            ) : (
              <Tag variant="filled">默认模板</Tag>
            )}
          </div>
          <span className={styles.cardSubtitle}>
            {emailSettings?.body_updated_at ? (
              <>
                最近由 <MonoText>{emailSettings.body_updated_by || '管理员'}</MonoText> 更新于{' '}
                <MonoText>{formatTime(emailSettings.body_updated_at)}</MonoText> · 保存后发信与邮件预览即刻生效
              </>
            ) : (
              '仅平台管理员可随时修改邮件正文文案，支持动态日期变量自动替换为巡检报告归档日期'
            )}
          </span>
        </div>

        <div className={styles.toolbarRight}>
          <span className={bodyError ? styles.whitelistCountError : styles.monoMeta}>
            {draftBody.length} / {MAX_EMAIL_BODY_LENGTH} 字
          </span>
        </div>
      </div>

      <div className={styles.panelBodyPadded}>
        <div className={styles.whitelistFieldBlock}>
          <div className={styles.bodyTokenBar}>
            <span className={styles.mutedMeta}>点击插入动态日期变量：</span>
            {EMAIL_BODY_DATE_TOKENS.map((item) => (
              <Tooltip key={item.token} title={`在末尾插入 ${item.token}`}>
                <button
                  type="button"
                  className={styles.defaultEmailBtn}
                  disabled={saving || resetting}
                  onClick={() => handleInsertToken(item.token)}
                >
                  {item.label}
                </button>
              </Tooltip>
            ))}
          </div>

          <Input.TextArea
            rows={3}
            maxLength={MAX_EMAIL_BODY_LENGTH}
            value={draftBody}
            onChange={(event) => setDraftBody(event.target.value)}
            placeholder="输入邮件发送正文内容，支持 {M}月{D}日、{YYYY}年{M}月{D}日、{YYYY-MM-DD} 等日期变量"
            disabled={loading && !emailSettings}
            status={bodyError ? 'error' : undefined}
          />

          {bodyError && <div className={styles.whitelistError}>{bodyError}</div>}
        </div>

        <div className={styles.broadcastPreviewWrap}>
          <span className={styles.previewLabel}>
            <EyeOutlined /> 发送正文实时预览（按今日日期示例渲染）
          </span>
          <div className={styles.broadcastBanner}>
            <span className={styles.broadcastIcon}>
              <MailOutlined />
            </span>
            <div
              className={`${styles.broadcastContent} ${
                !renderedPreview ? styles.broadcastEmpty : ''
              }`}
            >
              {renderedPreview || '请输入邮件正文内容…'}
            </div>
          </div>
        </div>

        <div className={styles.smtpFooterBar}>
          <span className={styles.mutedMeta}>
            <SafetyCertificateOutlined />{' '}
            发信时日期变量优先取巡检报告归档日期（缺失时回退当天），未识别的花括号将原样保留。
          </span>
          <div className={styles.toolbarRight}>
            <Button
              icon={<UndoOutlined />}
              loading={resetting}
              disabled={!customized || saving}
              onClick={handleReset}
            >
              恢复默认内容
            </Button>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={Boolean(bodyError) || resetting || (loading && !emailSettings)}
              onClick={() => void handleSave()}
            >
              保存正文模板
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function SystemRecipientsModal({
  system,
  onClose,
  onSaved,
}: {
  system: SystemConfigItem | null
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const { message } = AntApp.useApp()
  const [draftRecipients, setDraftRecipients] = useState<string[]>(
    () => system?.recipients ?? [],
  )
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)

  if (!system) return null

  const defaultRecipients = system.default_recipients ?? []
  const invalidEmails = draftRecipients.filter((email) => !isValidEmail(email))
  const overLimit = draftRecipients.length > MAX_RECIPIENTS
  const hasValidationError = invalidEmails.length > 0 || overLimit

  const handleSelectChange = (values: string[]) => {
    setDraftRecipients(normalizeRecipientList(values))
  }

  const handleAppendDefault = (email: string) => {
    if (draftRecipients.some((item) => item.toLowerCase() === email.toLowerCase())) {
      return
    }
    setDraftRecipients((prev) => [...prev, email])
  }

  const handleSave = async () => {
    if (hasValidationError) return
    setSaving(true)
    try {
      await request<{
        ok: boolean
        system_key: string
        recipients: string[]
        recipients_overridden: boolean
      }>(`/admin/system-configs/${encodeURIComponent(system.key)}/recipients`, {
        method: 'PUT',
        body: JSON.stringify({ recipients: draftRecipients }),
      })
      message.success(`已更新「${system.display_name}」邮件白名单`)
      await onSaved()
      onClose()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存白名单失败')
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async () => {
    setResetting(true)
    try {
      await request<{
        ok: boolean
        system_key: string
        recipients: string[]
        recipients_overridden: boolean
      }>(`/admin/system-configs/${encodeURIComponent(system.key)}/recipients`, {
        method: 'PUT',
        body: JSON.stringify({ reset: true }),
      })
      message.success(`已恢复「${system.display_name}」默认白名单`)
      await onSaved()
      onClose()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '恢复默认白名单失败')
    } finally {
      setResetting(false)
    }
  }

  return (
    <Modal
      title={`编辑邮件白名单 · ${system.display_name}`}
      width={560}
      open
      centered
      footer={null}
      onCancel={() => {
        if (!saving && !resetting) onClose()
      }}
      destroyOnHidden
    >
      <div className={styles.modalHintBox}>
        <SafetyCertificateOutlined />
        <span>
          仅管理员可维护白名单；普通用户在任务发信时只能从白名单中勾选删减，不可越权添加外部邮箱。
        </span>
      </div>

      <div className={styles.whitelistFieldBlock}>
        <div className={styles.whitelistFieldHeader}>
          <span className={styles.fieldLabel}>当前生效白名单收件人</span>
          <span className={overLimit ? styles.whitelistCountError : styles.monoMeta}>
            {draftRecipients.length} / {MAX_RECIPIENTS} 人
          </span>
        </div>

        <Select
          mode="tags"
          tokenSeparators={[',', ';', '，', '；', ' ']}
          value={draftRecipients}
          onChange={handleSelectChange}
          placeholder="输入或粘贴邮箱地址（支持逗号、分号、空格分隔），按回车确认"
          className={styles.fullWidthInput}
          open={false}
          suffixIcon={null}
          status={hasValidationError ? 'error' : undefined}
        />

        {invalidEmails.length > 0 && (
          <div className={styles.whitelistError}>
            以下邮箱格式无效，请移除或修正：{invalidEmails.join('、')}
          </div>
        )}
        {overLimit && (
          <div className={styles.whitelistError}>
            单系统白名单最多允许配置 {MAX_RECIPIENTS} 名收件人，当前已超出{' '}
            {draftRecipients.length - MAX_RECIPIENTS} 名。
          </div>
        )}
        {!hasValidationError && (
          <span className={styles.mutedMeta}>
            允许清空列表以临时禁止该系统向任何外部收件人发信；修改保存后立即对全部用户生效。
          </span>
        )}
      </div>

      <div className={styles.whitelistDefaultsBox}>
        <div className={styles.whitelistFieldHeader}>
          <span className={styles.mutedMeta}>
            report.json 默认收件人参考（{defaultRecipients.length} 人）
          </span>
          {system.recipients_overridden && (
            <Tag variant="filled" color="purple">
              当前已自定义覆写
            </Tag>
          )}
        </div>
        {defaultRecipients.length > 0 ? (
          <div className={styles.pillRow}>
            {defaultRecipients.map((email) => {
              const alreadyAdded = draftRecipients.some(
                (item) => item.toLowerCase() === email.toLowerCase(),
              )
              return (
                <Tooltip
                  key={email}
                  title={alreadyAdded ? '已在当前白名单中' : '点击追加到当前白名单'}
                >
                  <button
                    type="button"
                    className={`${styles.defaultEmailBtn} ${
                      alreadyAdded ? styles.defaultEmailBtnActive : ''
                    }`}
                    disabled={alreadyAdded}
                    onClick={() => handleAppendDefault(email)}
                  >
                    {email}
                  </button>
                </Tooltip>
              )
            })}
          </div>
        ) : (
          <span className={styles.mutedMeta}>report.json 中未预设默认收件人</span>
        )}
      </div>

      <div className={styles.whitelistFooter}>
        <Popconfirm
          title="恢复 report.json 默认白名单？"
          description="将移除该系统的自定义覆写记录，恢复为配置文件中的默认收件人列表。"
          okText="确认恢复"
          cancelText="取消"
          disabled={!system.recipients_overridden}
          onConfirm={() => void handleReset()}
        >
          <Button
            icon={<UndoOutlined />}
            loading={resetting}
            disabled={!system.recipients_overridden || saving}
          >
            恢复默认白名单
          </Button>
        </Popconfirm>

        <div className={styles.toolbarRight}>
          <Button onClick={onClose} disabled={saving || resetting}>
            取消
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            disabled={hasValidationError || resetting}
            onClick={() => void handleSave()}
          >
            保存白名单
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function SystemConfigSection({
  data,
  emailSettings,
  loading,
  onRefresh,
}: {
  data: SystemConfigsResponse | null
  emailSettings: EmailSettingsResponse | null
  loading: boolean
  onRefresh: () => void | Promise<void>
}) {
  const [keyword, setKeyword] = useState('')
  const [scope, setScope] = useState<ConfigScopeFilter>('all')
  const [editingSystem, setEditingSystem] = useState<SystemConfigItem | null>(null)

  const systems = useMemo(() => data?.systems ?? [], [data])

  const summary = useMemo(() => {
    const monthlyCount = systems.filter((item) => item.monthly).length
    const dynamicCount = systems.filter((item) => item.unconfigured_hosts).length
    const dailyCount = Math.max(0, systems.length - monthlyCount)
    const whitelistCount = systems.filter((item) => item.recipients.length > 0).length
    const overriddenCount = systems.filter((item) => item.recipients_overridden).length
    return { monthlyCount, dynamicCount, dailyCount, whitelistCount, overriddenCount }
  }, [systems])

  const normalizedKeyword = keyword.trim().toLowerCase()

  const filteredSystems = useMemo(() => {
    return systems.filter((item) => {
      if (scope === 'monthly' && !item.monthly) return false
      if (scope === 'dynamic' && !item.unconfigured_hosts) return false
      if (scope === 'daily' && (item.monthly || item.unconfigured_hosts)) return false

      if (!normalizedKeyword) return true

      const haystacks = [
        item.key,
        item.display_name,
        item.template,
        item.output_name_template,
        ...item.dir_aliases,
        ...item.host_names,
        ...item.recipients,
      ]
      return haystacks.some((field) => field.toLowerCase().includes(normalizedKeyword))
    })
  }, [systems, scope, normalizedKeyword])

  if (loading && !data) {
    return <PageSkeleton cards={4} rows={6} showHero={false} />
  }

  const totalSystems = data?.total_systems ?? systems.length
  const templatesReady = data?.templates_ready ?? 0
  const allTemplatesReady = totalSystems > 0 && templatesReady >= totalSystems
  const templatePercent =
    totalSystems > 0 ? Math.round((templatesReady / totalSystems) * 100) : 0
  const smtpReady = emailSettings ? emailSettings.configured : Boolean(data?.smtp_configured)

  const columns: ColumnsType<SystemConfigItem> = [
    {
      title: '内置巡检系统与周期',
      key: 'system',
      width: 205,
      render: (_, record) => {
        const badge = resolveSystemPeriodBadge(record)
        const badgeClass = [
          styles.periodBadge,
          badge.tone === 'violet' ? styles.periodBadgeViolet : '',
          badge.tone === 'cyan' ? styles.periodBadgeCyan : '',
        ]
          .filter(Boolean)
          .join(' ')

        return (
          <div className={styles.sysNameCell}>
            <WordDocIcon size={28} monthly={record.monthly} />
            <div className={styles.sysNameBody}>
              <div className={styles.sysTitleRow}>
                <span className={styles.sysTitle}>{record.display_name}</span>
                <span className={badgeClass}>{badge.label}</span>
              </div>
              <div className={styles.pillRow}>
                <MonoText>{record.key}</MonoText>
                {record.is_english_name && (
                  <span className={styles.mutedMeta}>· 英文标识输出</span>
                )}
              </div>
            </div>
          </div>
        )
      },
    },
    {
      title: '目录识别别名',
      key: 'aliases',
      width: 132,
      render: (_, record) => {
        const aliases = record.dir_aliases.length > 0 ? record.dir_aliases : [record.key]
        const visible = aliases.slice(0, 3)
        const hiddenCount = aliases.length - visible.length
        return (
          <div className={styles.pillRow}>
            {visible.map((alias) => (
              <span key={alias} className={styles.codePill}>
                {alias}
              </span>
            ))}
            {hiddenCount > 0 && (
              <Tooltip title={`全部识别别名：${aliases.join('、')}`}>
                <Tag variant="filled">+{hiddenCount}</Tag>
              </Tooltip>
            )}
          </div>
        )
      },
    },
    {
      title: 'Word 模板状态与体积',
      key: 'template',
      width: 176,
      render: (_, record) => (
        <div className={styles.templateCell}>
          <MonoText ellipsis title={record.template}>
            {record.template}
          </MonoText>
          <div className={styles.templateMetaRow}>
            {record.template_exists ? (
              <Tag variant="filled" color="success">
                已就绪
              </Tag>
            ) : (
              <Tag variant="filled" color="error">
                模板缺失
              </Tag>
            )}
            <span className={styles.monoMeta}>{record.template_size ?? '-'}</span>
          </div>
        </div>
      ),
    },
    {
      title: '纳管设备',
      key: 'hosts',
      width: 116,
      render: (_, record) =>
        record.unconfigured_hosts ? (
          <span className={styles.cyanDynamicPill}>
            <RadarChartOutlined />
            按实到生成
          </span>
        ) : (
          <span className={styles.hostCountValue}>{record.host_count} 台</span>
        ),
    },
    {
      title: '邮件白名单',
      key: 'recipients',
      render: (_, record) => {
        if (record.recipients.length === 0) {
          return (
            <div className={styles.pillRow}>
              <span className={styles.mutedMeta}>未配置白名单</span>
              {record.recipients_overridden && (
                <Tag variant="filled" color="purple">
                  已自定义
                </Tag>
              )}
            </div>
          )
        }
        const visible = record.recipients.slice(0, 2)
        const extra = record.recipients.length - visible.length
        return (
          <div className={styles.pillRow}>
            {visible.map((email) => (
              <span key={email} className={styles.codePill}>
                {email}
              </span>
            ))}
            {extra > 0 && (
              <Tooltip title={record.recipients.join('\n')}>
                <Tag variant="filled" color="blue">
                  +{extra} 人
                </Tag>
              </Tooltip>
            )}
            {record.recipients_overridden && (
              <Tag variant="filled" color="purple">
                已自定义
              </Tag>
            )}
            <CopyTextButton
              text={record.recipients.join(', ')}
              tooltip="复制该系统白名单邮箱"
            />
          </div>
        )
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 112,
      render: (_, record) => (
        <div className={styles.userActions}>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            autoInsertSpace={false}
            className={styles.compactActionBtn}
            onClick={() => setEditingSystem(record)}
          >
            编辑白名单
          </Button>
        </div>
      ),
    },
  ]

  const smtpSubtitle = emailSettings?.source === 'database'
    ? `后台配置生效 · 白名单覆盖 ${summary.whitelistCount} / ${totalSystems}`
    : emailSettings?.source === 'env'
      ? `环境变量生效 · 白名单覆盖 ${summary.whitelistCount} / ${totalSystems}`
      : `白名单已覆盖 ${summary.whitelistCount} / ${totalSystems} 个系统`

  return (
    <div className={styles.sectionStack}>
      <div className={styles.bentoGrid4}>
        <BentoStatCard
          title="纳管内置系统"
          value={totalSystems}
          tone="primary"
          icon={<ClusterOutlined />}
          subtitle={`${summary.dailyCount} 个日巡检 · ${summary.monthlyCount} 个月度巡检`}
        />
        <BentoStatCard
          title="Word 模板就绪"
          value={`${templatesReady} / ${totalSystems}`}
          tone={allTemplatesReady ? 'success' : 'warning'}
          icon={<CheckCircleOutlined />}
          progressPercent={templatePercent}
          subtitle={
            allTemplatesReady
              ? '100% 报告模板校验就绪'
              : `缺少 ${Math.max(0, totalSystems - templatesReady)} 份模板文件`
          }
        />
        <BentoStatCard
          title="固网配置设备总数"
          value={data?.total_hosts ?? 0}
          tone="cyan"
          icon={<HddOutlined />}
          subtitle={`另含 ${summary.dynamicCount} 个网管系统按实到动态生成`}
        />
        <BentoStatCard
          title="SMTP 邮件网关"
          value={smtpReady ? '已就绪' : '未配置'}
          tone={smtpReady ? 'success' : 'warning'}
          icon={<MailOutlined />}
          subtitle={smtpSubtitle}
        />
      </div>

      <SmtpSettingsCard
        emailSettings={emailSettings}
        loading={loading}
        onRefresh={onRefresh}
      />

      <GlobalCcSettingsCard
        emailSettings={emailSettings}
        loading={loading}
        onRefresh={onRefresh}
      />

      <EmailBodyTemplateCard
        emailSettings={emailSettings}
        loading={loading}
        onRefresh={onRefresh}
      />

      <div className={styles.panelCard}>
        <div className={styles.panelToolbar}>
          <div className={styles.toolbarLeft}>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索系统名 / Key / 模板名 / 设备主机名 / 白名单邮箱…"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              className={styles.searchInputWide}
            />
            <Segmented
              value={scope}
              onChange={(val) => setScope(val as ConfigScopeFilter)}
              options={[
                { value: 'all', label: '全部系统' },
                { value: 'daily', label: '固网日巡检' },
                { value: 'monthly', label: '月度巡检' },
                { value: 'dynamic', label: '按实到生成' },
              ]}
            />
          </div>
          <div className={styles.toolbarRight}>
            {summary.overriddenCount > 0 && (
              <Tag variant="filled" color="purple">
                已自定义白名单 {summary.overriddenCount} 个
              </Tag>
            )}
            <span className={styles.mutedMeta}>
              匹配 <MonoText>{filteredSystems.length}</MonoText> /{' '}
              <MonoText>{systems.length}</MonoText> 个系统
            </span>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void onRefresh()}
            >
              刷新
            </Button>
          </div>
        </div>

        <div className={styles.panelBody}>
          <Table<SystemConfigItem>
            rowKey="key"
            size="middle"
            columns={columns}
            dataSource={filteredSystems}
            loading={loading}
            pagination={false}
            tableLayout="fixed"
            scroll={{ x: 960 }}
            locale={{
              emptyText: (
                <EmptyState
                  title="未找到匹配的内置系统配置"
                  description="可尝试清空搜索关键词或切换周期筛选范围"
                />
              ),
            }}
            expandable={{
              expandedRowRender: (record) => (
                <div className={styles.expandWrap}>
                  <div className={styles.expandHeader}>
                    <div className={styles.expandMetaGroup}>
                      <span>
                        报告命名规则：<MonoText>{record.output_name_template}</MonoText>
                      </span>
                      <span>
                        识别目录名：
                        <MonoText>
                          {(record.dir_aliases.length > 0
                            ? record.dir_aliases
                            : [record.key]
                          ).join(' / ')}
                        </MonoText>
                      </span>
                    </div>
                    {!record.unconfigured_hosts && record.host_names.length > 0 && (
                      <CopyTextButton
                        text={record.host_names.join('\n')}
                        label={`一键复制主机清单 (${record.host_names.length} 台)`}
                        copiedLabel="已复制全部主机名"
                        tooltip="按行复制完整设备主机名清单"
                        type="default"
                        size="small"
                      />
                    )}
                  </div>

                  {record.unconfigured_hosts ? (
                    <div className={styles.dynamicNotice}>
                      <RadarChartOutlined />
                      <span>
                        该网管系统采用<strong>按实到生成</strong>
                        动态编排机制：无需预设固定槽位主机清单，巡检引擎将根据采集包内实到的每份网管日志自动解析并填充报告章节。
                      </span>
                    </div>
                  ) : record.hosts.length > 0 ? (
                    <div className={styles.hostGrid}>
                      {record.hosts.map((host) => {
                        const matched =
                          Boolean(normalizedKeyword) &&
                          host.name.toLowerCase().includes(normalizedKeyword)
                        return (
                          <div
                            key={`${record.key}-${host.index}-${host.name}`}
                            className={`${styles.hostChip} ${
                              matched ? styles.hostChipMatched : ''
                            }`}
                          >
                            <span className={styles.hostIndex}>
                              #{String(host.index).padStart(2, '0')}
                            </span>
                            <span className={styles.hostName} title={host.name}>
                              {host.name}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <EmptyState title="该系统暂未配置固定设备清单" />
                  )}
                </div>
              ),
            }}
          />
        </div>
      </div>

      <SystemRecipientsModal
        key={editingSystem ? `${editingSystem.key}-${editingSystem.recipients.join(',')}` : 'closed'}
        system={editingSystem}
        onClose={() => setEditingSystem(null)}
        onSaved={onRefresh}
      />
    </div>
  )
}
