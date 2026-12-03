import {
  CheckCircleOutlined,
  ClusterOutlined,
  HddOutlined,
  MailOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { Button, Input, Segmented, Table, Tag, Tooltip } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useMemo, useState } from 'react'

import { WordDocIcon } from '../brand/BrandGraphics'
import { BentoStatCard, CopyTextButton, EmptyState, MonoText, PageSkeleton } from '../common'
import { resolveSystemPeriodBadge } from '../../lib/job'
import type { SystemConfigItem, SystemConfigsResponse } from '../../lib/types'
import styles from './admin.module.css'

type ConfigScopeFilter = 'all' | 'daily' | 'monthly' | 'dynamic'

export function SystemConfigSection({
  data,
  loading,
  onRefresh,
}: {
  data: SystemConfigsResponse | null
  loading: boolean
  onRefresh: () => void | Promise<void>
}) {
  const [keyword, setKeyword] = useState('')
  const [scope, setScope] = useState<ConfigScopeFilter>('all')

  const systems = useMemo(() => data?.systems ?? [], [data])

  const summary = useMemo(() => {
    const monthlyCount = systems.filter((item) => item.monthly).length
    const dynamicCount = systems.filter((item) => item.unconfigured_hosts).length
    const dailyCount = Math.max(0, systems.length - monthlyCount)
    const whitelistCount = systems.filter((item) => item.recipients.length > 0).length
    return { monthlyCount, dynamicCount, dailyCount, whitelistCount }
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

  const columns: ColumnsType<SystemConfigItem> = [
    {
      title: '内置巡检系统与周期',
      key: 'system',
      width: 280,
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
      width: 230,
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
      width: 240,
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
      title: '纳管设备规模',
      key: 'hosts',
      width: 155,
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
          return <span className={styles.mutedMeta}>未配置白名单</span>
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
            <CopyTextButton
              text={record.recipients.join(', ')}
              tooltip="复制该系统白名单邮箱"
            />
          </div>
        )
      },
    },
  ]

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
          value={data?.smtp_configured ? '已就绪' : '未配置'}
          tone={data?.smtp_configured ? 'success' : 'warning'}
          icon={<MailOutlined />}
          subtitle={`白名单已覆盖 ${summary.whitelistCount} / ${totalSystems} 个系统`}
        />
      </div>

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
            scroll={{ x: 980 }}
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
    </div>
  )
}
