import {
  AppstoreAddOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
  CodeOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  PlusCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RocketOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  SearchOutlined,
  SyncOutlined,
  ToolOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import {
  App as AntApp,
  Button,
  Collapse,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Steps,
  Table,
  Tag,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { ReactNode } from 'react'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'

import { API_PREFIX, request } from '../../lib/api'
import { formatBytes } from '../../lib/format'
import type {
  InspectionDevice,
  InspectionSystem,
  InspectionVersion,
  LogBatchDeviceValidation,
} from '../../lib/types'
import { VbsScriptIcon, WordDocIcon } from '../brand/BrandGraphics'
import { CopyTextButton, EmptyState, MonoText, RingGauge, StatusTag } from '../common'
import styles from './InspectionSystemsSection.module.css'

type ImportMode = 'create' | 'incremental' | 'replace'
type SystemListFilter = 'all' | 'published' | 'editing'

type ExtendedValidation = {
  valid?: boolean
  issues?: string[]
  devices?: LogBatchDeviceValidation[]
}

const LIFECYCLE_STEPS = [
  {
    num: '01',
    name: '导入 DOCX 模板',
    desc: '解析表格设备槽位与 CLI 命令坐标',
  },
  {
    num: '02',
    name: '校对设备与命令',
    desc: '核准管理 IP、VRP 驱动与命令超时',
  },
  {
    num: '03',
    name: '构建生成 VBS 脚本',
    desc: '编译带 SHA-256 签名的采集脚本',
  },
  {
    num: '04',
    name: '试运行日志严格验证',
    desc: '校验真机日志与执行清单完整性',
  },
  {
    num: '05',
    name: '正式发布上线',
    desc: '锁定线上版本供巡检任务向导调用',
  },
] as const

const IMPORT_MODES: {
  value: ImportMode
  title: string
  desc: string
  icon: ReactNode
}[] = [
  {
    value: 'create',
    title: '创建新系统',
    desc: '解析全新 .docx 巡检模板，创建新系统与 v1 初始草稿',
    icon: <PlusCircleOutlined />,
  },
  {
    value: 'incremental',
    title: '增量追加设备',
    desc: '基于现有系统最新版本，在末尾追加新设备表并平移映射',
    icon: <AppstoreAddOutlined />,
  },
  {
    value: 'replace',
    title: '完整替换模板',
    desc: '为目标系统派生新版本，使用新 .docx 覆盖全部设备规则',
    icon: <SyncOutlined />,
  },
]

const STATUS_STEP_INDEX: Record<InspectionVersion['status'], number> = {
  draft: 0,
  built: 1,
  validating: 2,
  validated: 3,
  published: 4,
  retired: 4,
}

const STATUS_TEXT: Record<string, string> = {
  draft: '草稿校对',
  built: '已构建脚本',
  validating: '验证中',
  validated: '验证通过',
  published: '已发布上线',
  retired: '历史退役',
}

function summarizeValidationJson(raw: string | null): {
  tone: 'ok' | 'warn' | 'muted'
  text: string
} {
  if (!raw) return { tone: 'muted', text: '尚未试运行验证' }
  try {
    const parsed = JSON.parse(raw) as ExtendedValidation
    if (parsed.valid) {
      return { tone: 'ok', text: '真机日志严格验证通过' }
    }
    if (parsed.issues && parsed.issues.length > 0) {
      return { tone: 'warn', text: `存在 ${parsed.issues.length} 项待修复问题` }
    }
    return { tone: 'muted', text: '待上传试运行日志' }
  } catch {
    return { tone: 'muted', text: '待验证' }
  }
}

export function InspectionSystemsSection({
  onCountChange,
}: {
  onCountChange?: (count: number) => void
} = {}) {
  const { message } = AntApp.useApp()
  const [systems, setSystems] = useState<InspectionSystem[]>([])
  const [loading, setLoading] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [listFilter, setListFilter] = useState<SystemListFilter>('all')

  // 导入模板弹窗状态
  const [importOpen, setImportOpen] = useState(false)
  const [importMode, setImportMode] = useState<ImportMode>('create')
  const [importSubmitting, setImportSubmitting] = useState(false)
  const [importForm] = Form.useForm<{
    system_key?: string
    display_name?: string
    system_id?: number
  }>()
  const [docxFile, setDocxFile] = useState<File | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const docxInputRef = useRef<HTMLInputElement | null>(null)

  // 版本编排抽屉状态
  const [selectedSystem, setSelectedSystem] = useState<InspectionSystem | null>(null)
  const [versions, setVersions] = useState<InspectionVersion[]>([])
  const [draft, setDraft] = useState<InspectionVersion | null>(null)
  const [isDirty, setIsDirty] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  // 高级回填 JSON 实时校验状态
  const [jsonText, setJsonText] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)

  // 试运行日志验证上传状态
  const [validationFiles, setValidationFiles] = useState<File[]>([])
  const validationInputRef = useRef<HTMLInputElement | null>(null)

  const syncDraftState = (next: InspectionVersion | null) => {
    const cloned = next ? structuredClone(next) : null
    setDraft(cloned)
    setIsDirty(false)
    setJsonText(cloned ? JSON.stringify(cloned.config, null, 2) : '')
    setJsonError(null)
    setValidationFiles([])
  }

  const loadSystems = async (): Promise<InspectionSystem[]> => {
    setLoading(true)
    try {
      const res = await request<{ systems: InspectionSystem[] }>('/admin/inspection-systems')
      setSystems(res.systems)
      onCountChange?.(res.systems.length)
      return res.systems
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载动态巡检系统失败')
      return []
    } finally {
      setLoading(false)
    }
  }

  const loadVersions = async (
    system: InspectionSystem,
    preferredId?: number,
  ): Promise<InspectionVersion[]> => {
    try {
      const data = await request<{ versions: InspectionVersion[] }>(
        `/admin/inspection-systems/${system.id}/versions`,
      )
      setVersions(data.versions)
      const next =
        data.versions.find((item) => item.id === preferredId) ?? data.versions[0] ?? null
      syncDraftState(next)
      return data.versions
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载系统版本列表失败')
      return []
    }
  }

  const loadInitial = useEffectEvent(() => {
    void loadSystems()
  })

  useEffect(() => {
    loadInitial()
  }, [])

  const publishedCount = useMemo(
    () => systems.filter((item) => item.status === 'published').length,
    [systems],
  )

  const filteredSystems = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return systems.filter((item) => {
      if (listFilter === 'published' && item.status !== 'published') return false
      if (listFilter === 'editing' && item.status === 'published') return false
      if (!q) return true
      return (
        item.system_key.toLowerCase().includes(q) ||
        item.display_name.toLowerCase().includes(q)
      )
    })
  }, [systems, keyword, listFilter])

  const mutateConfig = (nextConfig: InspectionVersion['config']) => {
    if (!draft) return
    const updated = { ...draft, config: nextConfig }
    setDraft(updated)
    setIsDirty(true)
    setJsonText(JSON.stringify(nextConfig, null, 2))
    setJsonError(null)
  }

  const mutateDevice = (index: number, update: Partial<InspectionDevice>) => {
    if (!draft) return
    const devices = draft.config.devices.map((device, idx) =>
      idx === index ? { ...device, ...update } : device,
    )
    mutateConfig({ ...draft.config, devices })
  }

  const handleJsonChange = (value: string) => {
    setJsonText(value)
    setIsDirty(true)
    try {
      const parsed = JSON.parse(value) as InspectionVersion['config']
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.devices)) {
        setJsonError('根节点必须为包含 devices 数组的快照配置对象')
        return
      }
      setJsonError(null)
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'JSON 语法解析失败')
    }
  }

  const applyJsonToDraft = (silent = false): InspectionVersion['config'] | null => {
    if (!draft) return null
    try {
      const parsed = JSON.parse(jsonText) as InspectionVersion['config']
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.devices)) {
        const msg = '高级配置缺少有效的 devices 数组'
        setJsonError(msg)
        if (!silent) message.error(msg)
        return null
      }
      setJsonError(null)
      setDraft({ ...draft, config: parsed })
      if (!silent) message.success('高级 JSON 已同步至设备编排表，请点击「保存校对」持久化')
      return parsed
    } catch (err) {
      const msg = err instanceof Error ? err.message : '高级配置不是合法的 JSON'
      setJsonError(msg)
      if (!silent) message.error('高级配置 JSON 语法有误，请先修复后再操作')
      return null
    }
  }

  const saveDraft = async (silentSuccess = false): Promise<InspectionVersion | null> => {
    if (!draft) return null
    if (jsonError) {
      message.error('高级回填映射存在 JSON 语法错误，请修正后再保存')
      return null
    }
    const syncedConfig = applyJsonToDraft(true) ?? draft.config
    setBusyAction('save')
    try {
      const result = await request<InspectionVersion>(`/admin/system-drafts/${draft.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          config: syncedConfig,
          recipients: draft.recipients,
        }),
      })
      if (!silentSuccess) message.success('设备与命令校对已保存')
      syncDraftState(result)
      if (selectedSystem) {
        await loadVersions(selectedSystem, result.id)
        await loadSystems()
      }
      return result
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存校对失败')
      return null
    } finally {
      setBusyAction(null)
    }
  }

  const buildVbs = async () => {
    if (!draft) return
    if (jsonError) {
      message.error('请先修正高级配置 JSON 语法错误')
      return
    }
    // 若用户修改了 IP/命令但尚未保存，先自动保存校对再编译 VBS，防止打入旧参数
    if (isDirty) {
      const saved = await saveDraft(true)
      if (!saved) return
    }
    setBusyAction('build')
    try {
      const built = await request<InspectionVersion>(
        `/admin/system-drafts/${draft.id}/build`,
        { method: 'POST' },
      )
      message.success('SecureCRT VBS 脚本构建完成，请下载脚本试运行并上传日志验证')
      if (selectedSystem) {
        await loadVersions(selectedSystem, built.id)
        await loadSystems()
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '构建 VBS 脚本失败')
    } finally {
      setBusyAction(null)
    }
  }

  const runVersionTransition = async (
    actionKey: string,
    path: string,
    successMsg: string,
  ) => {
    if (!draft) return
    setBusyAction(actionKey)
    try {
      await request(path, { method: 'POST' })
      message.success(successMsg)
      if (selectedSystem) {
        await loadVersions(selectedSystem, draft.id)
        const updatedSystems = await loadSystems()
        const refreshedSys = updatedSystems.find((item) => item.id === selectedSystem.id)
        if (refreshedSys) setSelectedSystem(refreshedSys)
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '版本状态变更失败')
    } finally {
      setBusyAction(null)
    }
  }

  const deleteCurrentDraft = async () => {
    if (!draft || draft.status !== 'draft') return
    setBusyAction('delete')
    try {
      await request<{ ok: boolean }>(`/admin/system-drafts/${draft.id}`, {
        method: 'DELETE',
      })
      message.success(`草稿 v${draft.version} 已永久删除`)
      const updatedSystems = await loadSystems()
      const stillExists = selectedSystem
        ? updatedSystems.find((item) => item.id === selectedSystem.id)
        : undefined
      if (stillExists) {
        setSelectedSystem(stillExists)
        await loadVersions(stillExists)
      } else {
        setSelectedSystem(null)
        setVersions([])
        syncDraftState(null)
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除草稿失败')
    } finally {
      setBusyAction(null)
    }
  }

  const submitValidationFiles = async () => {
    if (!draft || validationFiles.length === 0) return
    const form = new FormData()
    for (const file of validationFiles) {
      form.append('files', file)
    }
    setBusyAction('validate')
    try {
      const result = await request<{
        status: string
        validation: ExtendedValidation
      }>(`/admin/system-drafts/${draft.id}/validation-files`, {
        method: 'POST',
        body: form,
      })
      if (result.validation.valid) {
        message.success('全部设备与 CLI 命令严格验证通过，现可正式发布上线！')
      } else {
        message.warning(
          `验证发现 ${result.validation.issues?.length ?? 1} 项问题，请核查下方诊断清单`,
        )
      }
      setValidationFiles([])
      if (selectedSystem) {
        await loadVersions(selectedSystem, draft.id)
        await loadSystems()
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '试运行日志严格验证失败')
    } finally {
      setBusyAction(null)
    }
  }

  const pickDocxFile = (file: File | undefined) => {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.docx')) {
      message.error('仅支持导入 .docx 格式的巡检报告模板')
      return
    }
    setDocxFile(file)
  }

  const createDraftFromModal = async () => {
    let values: { system_key?: string; display_name?: string; system_id?: number }
    try {
      values = await importForm.validateFields()
    } catch {
      return
    }
    if (!docxFile) {
      message.error('请选择一份 .docx 巡检模板文件')
      return
    }
    const form = new FormData()
    form.append('file', docxFile)
    form.append('mode', importMode)
    form.append('system_key', values.system_key?.trim() ?? '')
    form.append('display_name', values.display_name?.trim() ?? '')
    if (importMode !== 'create' && values.system_id) {
      form.append('system_id', String(values.system_id))
    }

    setImportSubmitting(true)
    try {
      const created = await request<InspectionVersion>('/admin/system-drafts', {
        method: 'POST',
        body: form,
      })
      message.success(
        `模板解析成功：共识别 ${created.config.devices.length} 台设备，已生成 v${created.version} 草稿`,
      )
      setImportOpen(false)
      importForm.resetFields()
      setDocxFile(null)
      setImportMode('create')

      const updatedSystems = await loadSystems()
      const targetSystem = updatedSystems.find((item) => item.id === created.system_id) ?? {
        id: created.system_id,
        system_key: created.system_key,
        display_name: created.display_name,
        current_version_id: null,
        version: created.version,
        status: created.status,
        validation_json: null,
      }
      setSelectedSystem(targetSystem)
      await loadVersions(targetSystem, created.id)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '解析模板并创建草稿失败')
    } finally {
      setImportSubmitting(false)
    }
  }

  const editable = draft?.status === 'draft' || draft?.status === 'built'
  const validationData = (draft?.validation ?? {}) as ExtendedValidation
  const totalCommands = useMemo(
    () =>
      draft?.config.devices.reduce((sum, dev) => sum + dev.commands.length, 0) ?? 0,
    [draft],
  )
  const missingIpCount = useMemo(
    () => draft?.config.devices.filter((dev) => !dev.ip.trim()).length ?? 0,
    [draft],
  )

  const systemColumns: ColumnsType<InspectionSystem> = [
    {
      title: '系统标识',
      dataIndex: 'system_key',
      width: 170,
      render: (val: string) => <span className={styles.sysKeyBadge}>{val}</span>,
    },
    {
      title: '系统中文名称',
      dataIndex: 'display_name',
      render: (val: string, row) => (
        <div className={styles.sysDisplayCell}>
          {row.current_version_id !== null && (
            <span className={styles.onlineDot} title="已有线上发布版本" />
          )}
          <strong>{val}</strong>
        </div>
      ),
    },
    {
      title: '当前版本',
      width: 115,
      render: (_, row) =>
        row.version ? (
          <Tag variant="filled" color="blue">
            <MonoText>v{row.version}</MonoText>
          </Tag>
        ) : (
          <MonoText>-</MonoText>
        ),
    },
    {
      title: '生命周期状态',
      width: 145,
      render: (_, row) =>
        row.status ? (
          <StatusTag status={row.status} />
        ) : (
          <Tag variant="filled">待创建版本</Tag>
        ),
    },
    {
      title: '最近验证诊断',
      width: 210,
      render: (_, row) => {
        const hint = summarizeValidationJson(row.validation_json)
        const cls =
          hint.tone === 'ok'
            ? styles.validationHintOk
            : hint.tone === 'warn'
              ? styles.validationHintWarn
              : styles.validationHintMuted
        return <span className={cls}>{hint.text}</span>
      },
    },
    {
      title: '操作',
      width: 155,
      render: (_, row) => (
        <Button
          type="default"
          size="small"
          icon={<EditOutlined />}
          onClick={() => {
            setSelectedSystem(row)
            void loadVersions(row)
          }}
        >
          版本与脚本编排
        </Button>
      ),
    },
  ]

  const deviceColumns: ColumnsType<InspectionDevice> = [
    {
      title: '顺序',
      width: 78,
      render: (_, row, index) => (
        <Input
          type="number"
          size="small"
          disabled={!editable}
          value={row.order}
          className={styles.monoInput}
          onChange={(event) =>
            mutateDevice(index, { order: Number(event.target.value) || index + 1 })
          }
        />
      ),
    },
    {
      title: '设备主机名',
      width: 210,
      render: (_, row, index) => (
        <Input
          size="small"
          disabled={!editable}
          value={row.name}
          placeholder="例如 LSNE40E01BHW"
          className={styles.monoInput}
          onChange={(event) => mutateDevice(index, { name: event.target.value })}
        />
      ),
    },
    {
      title: '管理 IP',
      width: 170,
      render: (_, row, index) => (
        <Input
          size="small"
          disabled={!editable}
          status={editable && !row.ip.trim() ? 'warning' : undefined}
          value={row.ip}
          placeholder="填写设备管理 IPv4"
          className={styles.monoInput}
          onChange={(event) => mutateDevice(index, { ip: event.target.value })}
        />
      ),
    },
    {
      title: 'CLI 驱动',
      width: 150,
      render: (_, row, index) => (
        <Select
          size="small"
          disabled={!editable}
          value={row.driver}
          style={{ width: '100%' }}
          options={[
            { value: 'huawei_vrp', label: 'Huawei VRP' },
            { value: 'generic_show', label: '通用 show' },
          ]}
          onChange={(driver) => mutateDevice(index, { driver })}
        />
      ),
    },
    {
      title: '采集命令与超时（每行格式：秒 | 命令）',
      render: (_, row, index) => (
        <div className={styles.commandEditorWrap}>
          <Input.TextArea
            disabled={!editable}
            autoSize={{ minRows: 2, maxRows: 8 }}
            className={styles.monoInput}
            value={row.commands
              .map((item) => `${item.timeout_seconds} | ${item.command}`)
              .join('\n')}
            onChange={(event) =>
              mutateDevice(index, {
                commands: event.target.value
                  .split('\n')
                  .filter((line) => line.trim().length > 0)
                  .map((line, cmdIdx) => {
                    const [timeoutPart, ...cmdParts] = line.split('|')
                    const hasPipe = cmdParts.length > 0
                    const parsedTimeout = hasPipe ? Number(timeoutPart.trim()) : 120
                    const commandText = hasPipe
                      ? cmdParts.join('|').trim()
                      : timeoutPart.trim()
                    return {
                      timeout_seconds:
                        Number.isFinite(parsedTimeout) && parsedTimeout > 0
                          ? parsedTimeout
                          : 120,
                      command: commandText,
                      result_cell: row.commands[cmdIdx]?.result_cell ?? null,
                    }
                  }),
              })
            }
          />
          <div className={styles.commandFooter}>
            <span>共 {row.commands.length} 条 CLI 指令</span>
            {typeof row.table_index === 'number' && (
              <span>绑定模板表 #{row.table_index + 1}</span>
            )}
          </div>
        </div>
      ),
    },
  ]

  return (
    <div className={styles.workshopStack}>
      {/* 五步生命周期导引横幅（全宽上下流式，配额仪表内置顶栏右侧） */}
      <div className={styles.lifecycleBanner}>
        <div className={styles.lifecycleHeader}>
          <div className={styles.lifecycleTitleGroup}>
            <span className={styles.lifecycleTitle}>
              <CodeOutlined />
              动态巡检系统与 SecureCRT VBS 脚本工程流水线
            </span>
            <span className={styles.lifecycleTag}>DOCX 驱动 · SHA-256 清单锁版本</span>
          </div>

          <div className={styles.quotaPod}>
            <RingGauge
              percent={(systems.length / 50) * 100}
              size={44}
              strokeWidth={5}
              label={`${systems.length}/50`}
              tone={systems.length >= 45 ? 'warning' : 'cyan'}
            />
            <div className={styles.quotaInfo}>
              <span className={styles.quotaTitle}>动态系统配额</span>
              <span className={styles.quotaMeta}>
                已上线 <MonoText>{publishedCount}</MonoText> 个 · 单系统上限{' '}
                <MonoText>100</MonoText> 台
              </span>
            </div>
          </div>
        </div>

        <div className={styles.lifecycleSteps}>
          {LIFECYCLE_STEPS.map((step, idx) => (
            <div key={step.num} className={styles.stepNode}>
              <div className={styles.stepTop}>
                <span className={styles.stepNum}>{step.num}</span>
                {idx < LIFECYCLE_STEPS.length - 1 && (
                  <ArrowRightOutlined className={styles.stepArrow} />
                )}
              </div>
              <span className={styles.stepName}>{step.name}</span>
              <span className={styles.stepDesc}>{step.desc}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 系统全景列表 */}
      <div className={styles.tablePanel}>
        <div className={styles.toolbar}>
          <div className={styles.toolbarLeft}>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索系统标识或中文名称…"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              className={styles.searchBox}
            />
            <Segmented
              value={listFilter}
              onChange={(val) => setListFilter(val as SystemListFilter)}
              options={[
                { value: 'all', label: `全部 (${systems.length})` },
                { value: 'published', label: `已发布 (${publishedCount})` },
                {
                  value: 'editing',
                  label: `草稿/验证中 (${Math.max(0, systems.length - publishedCount)})`,
                },
              ]}
            />
          </div>
          <div className={styles.toolbarRight}>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadSystems()}
            >
              刷新
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setImportOpen(true)}
            >
              导入 DOCX 模板
            </Button>
          </div>
        </div>

        <Table<InspectionSystem>
          rowKey="id"
          loading={loading}
          dataSource={filteredSystems}
          pagination={false}
          scroll={{ x: 860 }}
          columns={systemColumns}
          locale={{
            emptyText: (
              <EmptyState
                title="暂无匹配的动态巡检系统"
                description="点击右上角「导入 DOCX 模板」即可解析设备表并自动生成 SecureCRT .vbs 采集脚本"
                action={
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => setImportOpen(true)}
                  >
                    立即导入 DOCX 模板
                  </Button>
                }
              />
            ),
          }}
        />
      </div>

      {/* 导入巡检模板弹窗 */}
      <Modal
        title="导入 DOCX 巡检报告模板"
        width={640}
        open={importOpen}
        confirmLoading={importSubmitting}
        onCancel={() => {
          setImportOpen(false)
          setDragActive(false)
        }}
        onOk={() => void createDraftFromModal()}
        okText="解析模板并生成草稿"
        cancelText="取消"
        destroyOnHidden
      >
        <div role="radiogroup" aria-label="模板导入方式" className={styles.modeCardGrid}>
          {IMPORT_MODES.map((item) => {
            const active = importMode === item.value
            return (
              <button
                key={item.value}
                type="button"
                role="radio"
                aria-checked={active}
                className={`${styles.modeCard} ${active ? styles.modeCardActive : ''}`}
                onClick={() => setImportMode(item.value)}
              >
                <span className={styles.modeIcon}>{item.icon}</span>
                <span className={styles.modeTitle}>{item.title}</span>
                <span className={styles.modeDesc}>{item.desc}</span>
              </button>
            )
          })}
        </div>

        <Form form={importForm} layout="vertical">
          {importMode === 'create' ? (
            <div className={styles.formGrid2}>
              <Form.Item
                name="system_key"
                label="系统唯一标识 (Key)"
                rules={[
                  { required: true, message: '请输入系统标识' },
                  {
                    pattern: /^[A-Za-z0-9_-]{1,64}$/,
                    message: '仅限字母、数字、下划线或连字符',
                  },
                ]}
              >
                <Input placeholder="例如 IMS 或 5GC_Core" className={styles.monoInput} />
              </Form.Item>
              <Form.Item
                name="display_name"
                label="系统中文显示名"
                rules={[{ required: true, message: '请输入系统中文名称' }]}
              >
                <Input placeholder="例如 IMS核心网设备" />
              </Form.Item>
            </div>
          ) : (
            <Form.Item
              name="system_id"
              label="目标巡检系统"
              rules={[{ required: true, message: '请选择要演进的目标系统' }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                placeholder={
                  systems.length > 0
                    ? '选择现有动态巡检系统…'
                    : '暂无已有系统，请先切换为「创建新系统」'
                }
                options={systems.map((item) => ({
                  value: item.id,
                  label: `${item.system_key} · ${item.display_name}${
                    item.version ? ` (当前 v${item.version})` : ''
                  }`,
                }))}
              />
            </Form.Item>
          )}

          <Form.Item label="巡检报告模板文件 (.docx)" required>
            <input
              ref={docxInputRef}
              type="file"
              accept=".docx"
              className={styles.hiddenInput}
              onChange={(event) => {
                const chosen = event.target.files?.[0]
                event.target.value = ''
                pickDocxFile(chosen)
              }}
            />
            {docxFile ? (
              <div className={styles.docxSelectedRow}>
                <div className={styles.docxSelectedInfo}>
                  <WordDocIcon size={34} />
                  <div className={styles.docxSelectedMeta}>
                    <span className={styles.docxFileName} title={docxFile.name}>
                      {docxFile.name}
                    </span>
                    <span className={styles.docxFileSize}>
                      {formatBytes(docxFile.size)} · Word 2007+ 标准模板
                    </span>
                  </div>
                </div>
                <Space size={6}>
                  <Button size="small" onClick={() => docxInputRef.current?.click()}>
                    更换文件
                  </Button>
                  <Button
                    size="small"
                    type="text"
                    danger
                    onClick={() => setDocxFile(null)}
                  >
                    移除
                  </Button>
                </Space>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                className={`${styles.docxDropZone} ${
                  dragActive ? styles.docxDropZoneActive : ''
                }`}
                onClick={() => docxInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    docxInputRef.current?.click()
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragActive(true)
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragActive(false)
                  pickDocxFile(e.dataTransfer.files?.[0])
                }}
              >
                <WordDocIcon size={38} />
                <span className={styles.docxDropTitle}>
                  拖拽 .docx 巡检模板至此，或点击选择本地文件
                </span>
                <span className={styles.docxDropHint}>
                  自动提取设备表格、管理 IP 与 CLI 巡检命令，单文件上限 200 MB
                </span>
              </div>
            )}
          </Form.Item>
        </Form>
      </Modal>

      {/* 宽屏版本编排与 VBS 脚本验证抽屉 */}
      <Drawer
        width="min(1280px, 94vw)"
        title={
          selectedSystem
            ? `${selectedSystem.display_name} (${selectedSystem.system_key}) · 版本与 VBS 脚本编排`
            : '版本与 VBS 脚本编排'
        }
        open={Boolean(selectedSystem)}
        onClose={() => {
          setSelectedSystem(null)
          setVersions([])
          syncDraftState(null)
        }}
      >
        <div className={styles.drawerStack}>
          {/* 顶部版本状态机进度条 + 上下文动作栏 */}
          <div className={styles.stateMachineCard}>
            <div className={styles.versionActionBar}>
              <div className={styles.versionSelectGroup}>
                <Select
                  className={styles.versionSelect}
                  value={draft?.id}
                  options={versions.map((item) => ({
                    value: item.id,
                    label: `v${item.version} · ${
                      STATUS_TEXT[item.status] ?? item.status
                    }${item.is_current ? ' · 当前线上' : ''}`,
                  }))}
                  onChange={(id) => {
                    const found = versions.find((item) => item.id === id) ?? null
                    syncDraftState(found)
                  }}
                />
                {draft && <StatusTag status={draft.status} />}
                {isDirty && editable && (
                  <span className={styles.dirtyBadge}>
                    <ExclamationCircleOutlined />
                    有未保存修改
                  </span>
                )}
              </div>

              {draft && (
                <Space wrap size={8}>
                  {editable && (
                    <Button
                      icon={<SaveOutlined />}
                      loading={busyAction === 'save'}
                      disabled={Boolean(jsonError)}
                      onClick={() => void saveDraft(false)}
                    >
                      保存校对
                    </Button>
                  )}

                  {draft.status === 'draft' && (
                    <Popconfirm
                      title={`确认永久删除草稿 v${draft.version}？`}
                      description="删除后该草稿及其解析目录将不可恢复；若该系统无其他版本将一并清理。"
                      okText="确认删除草稿"
                      cancelText="取消"
                      okButtonProps={{ danger: true, loading: busyAction === 'delete' }}
                      onConfirm={() => void deleteCurrentDraft()}
                    >
                      <Button
                        danger
                        icon={<DeleteOutlined />}
                        loading={busyAction === 'delete'}
                      >
                        删除草稿
                      </Button>
                    </Popconfirm>
                  )}

                  {(draft.status === 'draft' || draft.status === 'built') && (
                    <Button
                      type={draft.status === 'draft' ? 'primary' : 'default'}
                      icon={<ToolOutlined />}
                      loading={busyAction === 'build'}
                      disabled={Boolean(jsonError)}
                      onClick={() => void buildVbs()}
                    >
                      {draft.status === 'draft' ? '构建生成 VBS 脚本' : '重新构建 VBS'}
                    </Button>
                  )}

                  {draft.status === 'validated' && (
                    <Button
                      type="primary"
                      icon={<RocketOutlined />}
                      loading={busyAction === 'publish'}
                      onClick={() =>
                        void runVersionTransition(
                          'publish',
                          `/admin/system-drafts/${draft.id}/publish`,
                          `v${draft.version} 已正式发布上线`,
                        )
                      }
                    >
                      正式发布上线
                    </Button>
                  )}

                  {draft.status === 'retired' && (
                    <Popconfirm
                      title={`确认将线上版本回滚至 v${draft.version}？`}
                      description="激活后新建巡检任务将立即锁定使用该历史版本的模板与脚本。"
                      okText="确认回滚激活"
                      cancelText="取消"
                      onConfirm={() =>
                        void runVersionTransition(
                          'activate',
                          `/admin/inspection-systems/${draft.system_id}/versions/${draft.version}/activate`,
                          `已回滚并激活 v${draft.version}`,
                        )
                      }
                    >
                      <Button
                        type="primary"
                        icon={<RollbackOutlined />}
                        loading={busyAction === 'activate'}
                      >
                        回滚到此版本
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              )}
            </div>

            {draft && (
              <Steps
                size="small"
                current={STATUS_STEP_INDEX[draft.status]}
                items={[
                  { title: '草稿校对', content: '核准 IP 与指令' },
                  { title: '已构建脚本', content: '生成 .vbs 产物' },
                  { title: '试运行校验', content: '校验清单与日志' },
                  { title: '验证通过', content: '全设备零阻断' },
                  {
                    title: draft.status === 'retired' ? '历史退役版本' : '已发布上线',
                    content: draft.is_current ? '当前生产生效中' : '可供任务锁定',
                  },
                ]}
              />
            )}

            {draft?.status === 'retired' && (
              <div className={styles.retiredNotice}>
                <span>
                  该版本已由更新的线上版本替代退役；如需紧急回退，可点击右上角「回滚到此版本」秒级恢复生效。
                </span>
              </div>
            )}
          </div>

          {draft && (
            <>
              {/* 独立产物下载与 SHA-256 指纹舱 */}
              <div className={styles.artifactGrid}>
                <div className={styles.artifactPod}>
                  <div className={styles.artifactLeft}>
                    <WordDocIcon size={36} monthly={Boolean(draft.config.monthly)} />
                    <div className={styles.artifactInfo}>
                      <span className={styles.artifactName}>
                        {draft.system_key}-v{draft.version}.docx · 巡检报告模板
                      </span>
                      {draft.template_sha256 ? (
                        <div className={styles.shaRow}>
                          <span
                            className={styles.shaCode}
                            title={draft.template_sha256}
                          >
                            SHA-256: {draft.template_sha256}
                          </span>
                          <CopyTextButton
                            text={draft.template_sha256}
                            tooltip="复制模板 SHA-256 指纹"
                          />
                        </div>
                      ) : (
                        <span className={styles.shaPending}>未计算模板摘要</span>
                      )}
                    </div>
                  </div>
                  <Button
                    icon={<DownloadOutlined />}
                    href={`${API_PREFIX}/admin/system-drafts/${draft.id}/files/docx`}
                  >
                    下载 DOCX
                  </Button>
                </div>

                <div className={styles.artifactPod}>
                  <div className={styles.artifactLeft}>
                    <VbsScriptIcon size={36} />
                    <div className={styles.artifactInfo}>
                      <span className={styles.artifactName}>
                        {draft.system_key}-v{draft.version}.vbs · SecureCRT 采集脚本
                      </span>
                      {draft.vbs_sha256 ? (
                        <div className={styles.shaRow}>
                          <span className={styles.shaCode} title={draft.vbs_sha256}>
                            SHA-256: {draft.vbs_sha256}
                          </span>
                          <CopyTextButton
                            text={draft.vbs_sha256}
                            tooltip="复制 VBS 脚本 SHA-256 指纹"
                          />
                        </div>
                      ) : (
                        <span className={styles.shaPending}>
                          待点击「构建生成 VBS 脚本」后产出指纹
                        </span>
                      )}
                    </div>
                  </div>
                  <Button
                    type={draft.vbs_sha256 ? 'primary' : 'default'}
                    ghost={Boolean(draft.vbs_sha256)}
                    icon={<DownloadOutlined />}
                    disabled={!draft.vbs_sha256}
                    href={
                      draft.vbs_sha256
                        ? `${API_PREFIX}/admin/system-drafts/${draft.id}/files/vbs`
                        : undefined
                    }
                  >
                    下载 VBS
                  </Button>
                </div>
              </div>

              {/* 收件人白名单配置 */}
              <div className={styles.sectionBox}>
                <div className={styles.sectionBoxHeader}>
                  <span className={styles.sectionBoxTitle}>
                    报告邮件分发白名单（已配 {draft.recipients.length} 人）
                  </span>
                  <span className={styles.validationHintMuted}>
                    输入完整邮箱后按回车、逗号或分号添加
                  </span>
                </div>
                <div className={styles.sectionBoxBody}>
                  <Select
                    mode="tags"
                    disabled={!editable}
                    style={{ width: '100%' }}
                    placeholder="添加允许接收该系统巡检报告的邮箱地址…"
                    value={draft.recipients}
                    tokenSeparators={[',', ';', ' ']}
                    onChange={(recipients) => {
                      setDraft({ ...draft, recipients })
                      setIsDirty(true)
                    }}
                  />
                </div>
              </div>

              {/* 设备与 秒 | 命令 编排台 */}
              <div className={styles.sectionBox}>
                <div className={styles.sectionBoxHeader}>
                  <span className={styles.sectionBoxTitle}>
                    设备与 CLI 命令编排台（{draft.config.devices.length} 台设备 · 合计{' '}
                    {totalCommands} 条指令）
                  </span>
                  <Space wrap size={8}>
                    {editable && missingIpCount > 0 && (
                      <Tag variant="filled" color="warning">
                        {missingIpCount} 台设备待补齐管理 IP
                      </Tag>
                    )}
                    <span className={styles.syntaxHint}>
                      行格式：120 | display version
                    </span>
                  </Space>
                </div>
                <Table<InspectionDevice>
                  rowKey={(row, idx) => `${row.order}-${row.table_index ?? idx}`}
                  size="small"
                  pagination={false}
                  scroll={{ x: 920 }}
                  dataSource={draft.config.devices}
                  columns={deviceColumns}
                />
              </div>

              {/* 带 JSON 语法实时校验的高级回填映射折叠面板 */}
              <Collapse
                items={[
                  {
                    key: 'mapping',
                    label: (
                      <div className={styles.collapseHeaderRow}>
                        <span>高级回填单元格映射与非命令规则 (JSON 快照)</span>
                        {jsonError ? (
                          <span className={styles.jsonStatusInvalid}>
                            <CloseCircleFilled />
                            JSON 语法错误
                          </span>
                        ) : (
                          <span className={styles.jsonStatusValid}>
                            <CheckCircleFilled />
                            JSON 语法有效
                          </span>
                        )}
                      </div>
                    ),
                    children: (
                      <div className={styles.jsonEditorStack}>
                        <div className={styles.jsonToolbar}>
                          <span>
                            可直接编辑底层表格坐标（table / row / column）与 non_command_rules
                          </span>
                          {editable && (
                            <Button
                              size="small"
                              disabled={Boolean(jsonError)}
                              onClick={() => applyJsonToDraft(false)}
                            >
                              同步 JSON 到上方编排表
                            </Button>
                          )}
                        </div>
                        {jsonError && (
                          <div className={styles.jsonErrorBanner}>
                            JSON 解析异常：{jsonError}
                          </div>
                        )}
                        <Input.TextArea
                          disabled={!editable}
                          value={jsonText}
                          autoSize={{ minRows: 10, maxRows: 22 }}
                          className={styles.monoInput}
                          onChange={(event) => handleJsonChange(event.target.value)}
                          onBlur={() => {
                            if (editable && !jsonError) {
                              applyJsonToDraft(true)
                            }
                          }}
                        />
                      </div>
                    ),
                  },
                ]}
              />

              {/* 真机试运行严格验证舱与结构化诊断结果 */}
              {(draft.status === 'built' ||
                draft.status === 'validated' ||
                (validationData.issues && validationData.issues.length > 0)) && (
                <div className={styles.validationPod}>
                  <div className={styles.lifecycleHeader}>
                    <span className={styles.sectionBoxTitle}>
                      <SafetyCertificateOutlined />
                      真机试运行日志严格验证舱
                    </span>
                    <span className={styles.validationHintMuted}>
                      需包含 VBS 产出的 inspection-manifest.tsv 与全部设备 .log 文件（或打包 .zip）
                    </span>
                  </div>

                  {draft.status === 'built' && (
                    <>
                      <input
                        ref={validationInputRef}
                        type="file"
                        multiple
                        accept=".zip,.log,.tsv"
                        className={styles.hiddenInput}
                        onChange={(event) => {
                          const picked = Array.from(event.target.files ?? [])
                          event.target.value = ''
                          if (picked.length > 0) {
                            setValidationFiles((prev) => [...prev, ...picked])
                          }
                        }}
                      />
                      <div className={styles.validationDropRow}>
                        <Space wrap>
                          <Button
                            icon={<UploadOutlined />}
                            onClick={() => validationInputRef.current?.click()}
                          >
                            选择试运行 ZIP / LOG / TSV 清单
                          </Button>
                          {validationFiles.length > 0 && (
                            <Button
                              size="small"
                              type="text"
                              onClick={() => setValidationFiles([])}
                            >
                              清空已选 ({validationFiles.length})
                            </Button>
                          )}
                        </Space>
                        <Button
                          type="primary"
                          icon={<SafetyCertificateOutlined />}
                          loading={busyAction === 'validate'}
                          disabled={validationFiles.length === 0}
                          onClick={() => void submitValidationFiles()}
                        >
                          执行严格验证
                        </Button>
                      </div>

                      {validationFiles.length > 0 && (
                        <div className={styles.stagedFilesRow}>
                          {validationFiles.map((file, idx) => (
                            <span
                              key={`${file.name}-${file.size}-${idx}`}
                              className={styles.stagedFileChip}
                            >
                              <span>{file.name}</span>
                              <span>({formatBytes(file.size)})</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {validationData.valid === true && (
                    <div className={styles.resultPassBanner}>
                      <CheckCircleFilled />
                      <span>
                        严格验证已通过：脚本 SHA-256 摘要、管理 IP、全部设备与 CLI 指令输出核验无误，无异常告警。
                      </span>
                    </div>
                  )}

                  {validationData.issues && validationData.issues.length > 0 && (
                    <div className={styles.resultFailBanner}>
                      <span className={styles.resultFailTitle}>
                        <CloseCircleFilled />
                        严格验证未通过（共检出 {validationData.issues.length} 项阻断问题）
                      </span>
                      <ul className={styles.issueList}>
                        {validationData.issues.map((issue, idx) => (
                          <li key={`${idx}-${issue}`} className={styles.issueItem}>
                            <span className={styles.issueIndex}>
                              [{String(idx + 1).padStart(2, '0')}]
                            </span>
                            <span>{issue}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {validationData.devices && validationData.devices.length > 0 && (
                    <div className={styles.deviceValGrid}>
                      {validationData.devices.map((dev) => (
                        <div key={dev.name} className={styles.deviceValCard}>
                          <MonoText ellipsis title={dev.name}>
                            {dev.name}
                          </MonoText>
                          <Tag
                            variant="filled"
                            color={
                              dev.complete &&
                              dev.actual_commands >= dev.expected_commands
                                ? 'success'
                                : 'warning'
                            }
                          >
                            <MonoText>
                              {dev.actual_commands}/{dev.expected_commands} 命令
                            </MonoText>
                          </Tag>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </Drawer>
    </div>
  )
}
