import {
  CheckOutlined,
  CheckSquareOutlined,
  CloseCircleFilled,
  ExclamationCircleFilled,
  PlusOutlined,
  ReloadOutlined,
  SendOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import { App as AntApp, Button, Modal, Table, Tag } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { Key } from 'react'
import { useEffect, useMemo, useState } from 'react'

import { isUnauthorized, request } from '../lib/api'
import { formatBytes } from '../lib/format'
import { isWeeklyReportFileName } from '../lib/job'
import type { EmailSuggestion, JobFile } from '../lib/types'
import { WordDocIcon } from './brand/BrandGraphics'
import styles from './SendEmailModal.module.css'

type FileMailEntry = {
  key: string
  name: string
  sizeLabel: string | null
  monthly: boolean
  allowed: string[]
  selectedRecipients: string[]
}

function dedupeAddresses(addresses: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of addresses) {
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function SendEmailModal({
  open,
  jobId,
  files,
  onCancel,
}: {
  open: boolean
  jobId: string
  files: JobFile[]
  onCancel: () => void
}) {
  const { message, notification } = AntApp.useApp()
  const [entries, setEntries] = useState<FileMailEntry[]>([])
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [suggestionFailed, setSuggestionFailed] = useState(false)
  const [sending, setSending] = useState(false)
  const [failedErrorMap, setFailedErrorMap] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!open) return
    let cancelled = false

    const buildEntries = (suggestions: EmailSuggestion[]): FileMailEntry[] => {
      const byName = new Map(
        suggestions.map((item) => [item.name, dedupeAddresses(item.recipients || [])]),
      )
      return files.map((file) => {
        const allowed = byName.get(file.name) ?? []
        const sizeLabel =
          file.size ||
          (typeof file.size_bytes === 'number' ? formatBytes(file.size_bytes) : null)
        return {
          key: file.name,
          name: file.name,
          sizeLabel,
          monthly: file.name.includes('月巡检') || file.name.includes('5GToB'),
          allowed,
          selectedRecipients: [...allowed],
        }
      })
    }

    async function loadSuggestions() {
      await Promise.resolve()
      if (cancelled) return
      setLoading(true)
      setFailedErrorMap({})
      setSuggestionFailed(false)

      try {
        const data = await request<{ suggestions: EmailSuggestion[] }>(
          `/jobs/${jobId}/email-suggestions`,
        )
        if (cancelled) return
        const built = buildEntries(data.suggestions || [])
        setEntries(built)
        setSelectedRowKeys(built.filter((e) => e.allowed.length > 0).map((e) => e.key))
      } catch (err) {
        if (cancelled) return
        if (!isUnauthorized(err)) {
          const built = buildEntries([])
          setEntries(built)
          setSelectedRowKeys([])
          setSuggestionFailed(true)
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void loadSuggestions()

    return () => {
      cancelled = true
    }
  }, [open, jobId, files])

  const selectedKeySet = useMemo(() => new Set(selectedRowKeys), [selectedRowKeys])
  const failedNames = useMemo(() => Object.keys(failedErrorMap), [failedErrorMap])

  const availableEntries = useMemo(
    () => entries.filter((e) => e.allowed.length > 0),
    [entries],
  )
  const unconfiguredEntries = useMemo(
    () => entries.filter((e) => e.allowed.length === 0),
    [entries],
  )
  const readyEntries = useMemo(
    () =>
      entries.filter(
        (e) => selectedKeySet.has(e.key) && e.selectedRecipients.length > 0,
      ),
    [entries, selectedKeySet],
  )
  const uniqueRecipientCount = useMemo(() => {
    const set = new Set<string>()
    for (const item of readyEntries) {
      for (const addr of item.selectedRecipients) {
        set.add(addr)
      }
    }
    return set.size
  }, [readyEntries])

  const toggleRecipientPill = (rowKey: string, email: string) => {
    const target = entries.find((item) => item.key === rowKey)
    if (!target) return
    const nextSet = new Set(target.selectedRecipients)
    if (nextSet.has(email)) {
      nextSet.delete(email)
    } else {
      nextSet.add(email)
    }
    // 严格保持服务端 allowed 白名单原始顺序
    const nextSelected = target.allowed.filter((addr) => nextSet.has(addr))

    setEntries((prev) =>
      prev.map((entry) =>
        entry.key === rowKey ? { ...entry, selectedRecipients: nextSelected } : entry,
      ),
    )
    setSelectedRowKeys((prevKeys) => {
      const hasRow = prevKeys.includes(rowKey)
      if (nextSelected.length > 0 && !hasRow) {
        return [...prevKeys, rowKey]
      }
      if (nextSelected.length === 0 && hasRow) {
        return prevKeys.filter((k) => k !== rowKey)
      }
      return prevKeys
    })
  }

  const selectAllRowPills = (rowKey: string) => {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.key === rowKey
          ? { ...entry, selectedRecipients: [...entry.allowed] }
          : entry,
      ),
    )
    setSelectedRowKeys((prevKeys) =>
      prevKeys.includes(rowKey) ? prevKeys : [...prevKeys, rowKey],
    )
  }

  const clearRowPills = (rowKey: string) => {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.key === rowKey ? { ...entry, selectedRecipients: [] } : entry,
      ),
    )
    setSelectedRowKeys((prevKeys) => prevKeys.filter((k) => k !== rowKey))
  }

  const handleSelectAllAvailable = () => {
    const validKeys = availableEntries.map((e) => e.key)
    setEntries((prev) =>
      prev.map((entry) =>
        entry.allowed.length > 0 && entry.selectedRecipients.length === 0
          ? { ...entry, selectedRecipients: [...entry.allowed] }
          : entry,
      ),
    )
    setSelectedRowKeys(validKeys)
  }

  const handleResetDefaultWhitelist = () => {
    setEntries((prev) =>
      prev.map((entry) => ({
        ...entry,
        selectedRecipients: [...entry.allowed],
      })),
    )
    setSelectedRowKeys(availableEntries.map((e) => e.key))
  }

  const handleRowSelectionChange = (nextKeys: Key[]) => {
    const normalized = nextKeys.map(String)
    const nextSet = new Set(normalized)
    // 若用户勾选了某个此前被清空胶囊的可用报告行，自动为其恢复默认白名单胶囊
    setEntries((prev) =>
      prev.map((entry) =>
        nextSet.has(entry.key) &&
        entry.allowed.length > 0 &&
        entry.selectedRecipients.length === 0
          ? { ...entry, selectedRecipients: [...entry.allowed] }
          : entry,
      ),
    )
    setSelectedRowKeys(normalized)
  }

  const handleSend = async (onlyFailed = false) => {
    const targetSet = onlyFailed ? new Set(failedNames) : selectedKeySet
    const payload = entries
      .filter(
        (entry) =>
          targetSet.has(entry.key) &&
          entry.allowed.length > 0 &&
          entry.selectedRecipients.length > 0,
      )
      .map((entry) => ({
        name: entry.name,
        recipients: entry.selectedRecipients,
      }))

    if (payload.length === 0) {
      message.warning('请至少勾选一份已启用白名单收件人的巡检报告')
      return
    }

    setSending(true)
    try {
      const result = await request<{
        ok: boolean
        sent: unknown[]
        errors: { name: string; error: string }[]
      }>(`/jobs/${jobId}/send-email`, {
        method: 'POST',
        body: JSON.stringify({ files: payload }),
      })

      const errors = result.errors || []
      if (errors.length > 0) {
        const nextFailedMap: Record<string, string> = {}
        for (const errItem of errors) {
          // 后端可能将同收件人组的多个文件名以 "/" 拼接返回
          const splitNames = errItem.name
            .split('/')
            .map((part) => part.trim())
            .filter(Boolean)
          for (const singleName of splitNames) {
            nextFailedMap[singleName] = errItem.error
          }
        }
        const nextFailedKeys = Object.keys(nextFailedMap)
        setFailedErrorMap(nextFailedMap)
        // 自动将勾选收敛至失败项，防止一键重试时对已成功投递的报告重复发信
        setSelectedRowKeys(
          entries
            .filter((e) => nextFailedKeys.includes(e.name) && e.allowed.length > 0)
            .map((e) => e.key),
        )

        notification.warning({
          title: '部分巡检报告邮件投递失败',
          description: (
            <div>
              {errors.map((errItem) => (
                <div key={errItem.name}>{`${errItem.name}：${errItem.error}`}</div>
              ))}
            </div>
          ),
          duration: 0,
        })
        return
      }

      setFailedErrorMap({})
      message.success(`成功投递 ${result.sent?.length || payload.length} 封巡检报告邮件`)
      onCancel()
    } catch (err) {
      if (!isUnauthorized(err)) {
        message.error(err instanceof Error ? err.message : '邮件分发请求失败')
      }
    } finally {
      setSending(false)
    }
  }

  const columns: ColumnsType<FileMailEntry> = [
    {
      title: '巡检报告文档',
      dataIndex: 'name',
      key: 'name',
      width: 260,
      render: (name: string, record: FileMailEntry) => {
        const errReason = failedErrorMap[name]
        const failed = Boolean(errReason)
        return (
          <div className={styles.fileCell}>
            <span className={styles.fileIconWrap}>
              <WordDocIcon size={22} monthly={record.monthly} />
            </span>
            <div className={styles.fileMeta}>
              <span
                className={`${styles.fileName} ${failed ? styles.fileNameFailed : ''}`}
              >
                {name}
              </span>
              <div className={styles.fileSubMeta}>
                {isWeeklyReportFileName(name) && (
                  <Tag color="geekblue" variant="filled">
                    周巡检
                  </Tag>
                )}
                {record.sizeLabel && (
                  <span className={styles.fileSize}>{record.sizeLabel}</span>
                )}
                {failed && (
                  <span className={styles.fileErrorReason}>失败原因：{errReason}</span>
                )}
              </div>
            </div>
          </div>
        )
      },
    },
    {
      title: '白名单收件人胶囊（点击点选启停）',
      key: 'recipients',
      render: (_: unknown, record: FileMailEntry) => {
        if (record.allowed.length === 0) {
          return (
            <div className={styles.emptyWhitelistRow}>
              <Tag color="warning" variant="filled">
                未配置白名单
              </Tag>
              <span className={styles.emptyWhitelistHint}>
                系统未配置该报告的允许收件人，自动跳过投递
              </span>
            </div>
          )
        }

        const selectedSet = new Set(record.selectedRecipients)
        const allChecked = record.selectedRecipients.length === record.allowed.length
        const noneChecked = record.selectedRecipients.length === 0

        return (
          <div className={styles.recipientCell}>
            <div className={styles.pillGroup}>
              {record.allowed.map((email) => {
                const checked = selectedSet.has(email)
                return (
                  <button
                    key={email}
                    type="button"
                    disabled={sending}
                    aria-pressed={checked}
                    className={`${styles.emailPill} ${
                      checked ? styles.emailPillChecked : ''
                    }`}
                    onClick={() => toggleRecipientPill(record.key, email)}
                  >
                    {checked ? (
                      <CheckOutlined className={styles.pillCheckIcon} />
                    ) : (
                      <PlusOutlined className={styles.pillPlusIcon} />
                    )}
                    <span>{email}</span>
                  </button>
                )
              })}
            </div>

            <div className={styles.rowQuickActions}>
              <button
                type="button"
                className={styles.microBtn}
                disabled={sending || allChecked}
                onClick={() => selectAllRowPills(record.key)}
              >
                全选
              </button>
              <span className={styles.microSep} aria-hidden="true">
                /
              </span>
              <button
                type="button"
                className={styles.microBtn}
                disabled={sending || noneChecked}
                onClick={() => clearRowPills(record.key)}
              >
                清空
              </button>
            </div>
          </div>
        )
      },
    },
    {
      title: '投递状态',
      key: 'status',
      width: 124,
      render: (_: unknown, record: FileMailEntry) => {
        if (record.allowed.length === 0) {
          return (
            <Tag color="warning" variant="filled">
              未配置白名单
            </Tag>
          )
        }
        if (failedErrorMap[record.name]) {
          return (
            <Tag color="error" variant="filled">
              发送失败
            </Tag>
          )
        }
        const rowSelected = selectedKeySet.has(record.key)
        if (!rowSelected || record.selectedRecipients.length === 0) {
          return <Tag variant="filled">本次跳过</Tag>
        }
        return (
          <Tag color="success" variant="filled">
            {record.selectedRecipients.length} 位收件人
          </Tag>
        )
      },
    },
  ]

  return (
    <Modal
      title="白名单邮件安全分发台"
      open={open}
      onCancel={onCancel}
      footer={null}
      width={880}
      destroyOnHidden
      closable={!sending}
      maskClosable={false}
      keyboard={!sending}
    >
      <div className={styles.modalStack}>
        <p className={styles.modalLead}>
          收件人严格受限于服务端白名单配置；点击邮箱胶囊即可按需启停单次收件人，杜绝越权或手误输入报错。
        </p>

        {/* 顶部汇总栏与全局快捷按钮 */}
        <div className={styles.summaryBar}>
          <div className={styles.summaryMetrics}>
            <span>
              已勾选 <span className={styles.summaryNum}>{readyEntries.length}</span> /{' '}
              <span className={styles.summaryNum}>{entries.length}</span> 份报告
            </span>
            <span className={styles.summaryDivider}>·</span>
            <span>
              覆盖 <span className={styles.summaryNum}>{uniqueRecipientCount}</span> 位收件人
            </span>
            {unconfiguredEntries.length > 0 && (
              <span className={styles.summarySkipHint}>
                （{unconfiguredEntries.length} 份无白名单已自动禁用）
              </span>
            )}
          </div>

          <div className={styles.summaryActions}>
            <Button
              size="small"
              icon={<CheckSquareOutlined />}
              disabled={loading || sending || availableEntries.length === 0}
              onClick={handleSelectAllAvailable}
            >
              全选可用报告
            </Button>
            <Button
              size="small"
              icon={<UndoOutlined />}
              disabled={loading || sending || availableEntries.length === 0}
              onClick={handleResetDefaultWhitelist}
            >
              恢复默认白名单
            </Button>
          </div>
        </div>

        {suggestionFailed && (
          <div className={`${styles.noticeBanner} ${styles.noticeWarning}`} role="alert">
            <div className={styles.noticeContent}>
              <ExclamationCircleFilled className={styles.noticeIconWarn} />
              <div className={styles.noticeTextWrap}>
                <span className={styles.noticeTitle}>未能读取服务端收件人白名单配置</span>
                <span className={styles.noticeDesc}>
                  请关闭窗口后重新打开重试；若持续出现，请联系平台管理员检查系统白名单配置。
                </span>
              </div>
            </div>
          </div>
        )}

        {!suggestionFailed && unconfiguredEntries.length > 0 && (
          <div className={`${styles.noticeBanner} ${styles.noticeWarning}`}>
            <div className={styles.noticeContent}>
              <ExclamationCircleFilled className={styles.noticeIconWarn} />
              <div className={styles.noticeTextWrap}>
                <span className={styles.noticeTitle}>
                  存在 {unconfiguredEntries.length} 份报告尚未配置白名单收件人
                </span>
                <span className={styles.noticeDesc}>
                  已自动禁用勾选：{unconfiguredEntries.map((e) => e.name).join('、')}
                </span>
              </div>
            </div>
          </div>
        )}

        {failedNames.length > 0 && (
          <div className={`${styles.noticeBanner} ${styles.noticeError}`} role="alert">
            <div className={styles.noticeContent}>
              <CloseCircleFilled className={styles.noticeIconErr} />
              <div className={styles.noticeTextWrap}>
                <span className={styles.noticeTitle}>
                  标红的 {failedNames.length} 份报告上次投递失败（已自动为您单独勾选以便重试）
                </span>
                <span className={styles.noticeDesc}>
                  您可调整该行的收件人胶囊后点击右侧「一键重试失败项」或底部发送按钮重新投递。
                </span>
              </div>
            </div>
            <Button
              size="small"
              danger
              type="primary"
              icon={<ReloadOutlined />}
              loading={sending}
              onClick={() => void handleSend(true)}
            >
              一键重试失败项 ({failedNames.length})
            </Button>
          </div>
        )}

        <div className={styles.tableBox}>
          <Table<FileMailEntry>
            rowKey="key"
            size="small"
            dataSource={entries}
            columns={columns}
            loading={loading}
            pagination={false}
            scroll={{ y: 380 }}
            rowSelection={{
              selectedRowKeys,
              onChange: handleRowSelectionChange,
              getCheckboxProps: (record) => ({
                disabled: record.allowed.length === 0 || sending,
                name: record.name,
              }),
            }}
          />
        </div>

        <div className={styles.footerBar}>
          <span className={styles.footerHint}>
            相同收件人组合的多份报告将由后端合并连接高效投递
          </span>
          <div className={styles.footerButtons}>
            <Button onClick={onCancel} disabled={sending}>
              取消
            </Button>
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={sending}
              disabled={loading || readyEntries.length === 0}
              onClick={() => void handleSend(false)}
            >
              {failedNames.length > 0
                ? `重新发送所选 (${readyEntries.length} 份)`
                : `立即分发 (${readyEntries.length} 份)`}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
