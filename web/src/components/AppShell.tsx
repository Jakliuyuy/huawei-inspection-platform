import {
  AppstoreOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  DashboardOutlined,
  DesktopOutlined,
  DownOutlined,
  FolderOpenOutlined,
  KeyOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons'
import type { MenuProps } from 'antd'
import { Button, Drawer, Dropdown, Grid, Layout, Menu, Tooltip } from 'antd'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { usePolling } from '../hooks/usePolling'
import { request } from '../lib/api'
import { formatTime } from '../lib/format'
import { parseAdminTab, resolveNavKey } from '../lib/job'
import type { HealthResponse, User } from '../lib/types'
import styles from './AppShell.module.css'
import { BrandLogo } from './brand/BrandGraphics'
import { ChangePasswordModal } from './ChangePasswordModal'
import { ThemeToggle } from './common'

const SIDER_STORAGE_KEY = 'inspection.sider'

type EngineHealthState = 'checking' | 'online' | 'offline'

type HeaderContextMeta = {
  section: string
  governance: boolean
  title: string
  subtitle: string
}

const ADMIN_HEADER_META: Record<string, { title: string; subtitle: string }> = {
  systems: {
    title: '动态巡检工坊',
    subtitle: 'DOCX 模板解析、SecureCRT VBS 脚本构建与多版本生命周期治理',
  },
  configs: {
    title: '内置配置全景',
    subtitle: '10 大内置巡检系统、Word 模板健康度、固网主机清单与收件白名单总览',
  },
  reports: {
    title: '报告归档中心',
    subtitle: '按巡检日期与操作员多维检索、单份下载及归档清理',
  },
  jobs: {
    title: '全局任务治理',
    subtitle: '跨账号巡检作业状态追踪、异常任务定位与归档管控',
  },
  users: {
    title: '账号权限与公告',
    subtitle: '操作员角色管控、登录凭据重置与工作台置顶广播',
  },
  audits: {
    title: '安全审计检索',
    subtitle: '认证登录、作业构建、邮件分发与高危配置操作全链路留痕',
  },
}

function resolveHeaderMeta(
  pathname: string,
  search: string,
  localMode: boolean,
): HeaderContextMeta {
  if (pathname.startsWith('/tasks/new')) {
    return {
      section: 'OPS WORKBENCH',
      governance: false,
      title: '新建巡检向导',
      subtitle: '10 大内置系统智能归类与动态模板严格批次双引擎编排',
    }
  }
  if (pathname.startsWith('/tasks/')) {
    const jobId = pathname.replace('/tasks/', '').split('/')[0]
    return {
      section: 'DIAGNOSTICS',
      governance: false,
      title: '任务诊断与交付中心',
      subtitle: jobId
        ? `作业 #${jobId} · 设备交叉审计明细、Word 报告画廊与白名单邮件投递`
        : '设备交叉审计明细、Word 报告画廊与白名单邮件投递',
    }
  }
  if (pathname.startsWith('/admin')) {
    const tab = parseAdminTab(search, localMode)
    const meta = ADMIN_HEADER_META[tab] ?? ADMIN_HEADER_META.systems
    return {
      section: 'GOVERNANCE',
      governance: true,
      title: meta.title,
      subtitle: meta.subtitle,
    }
  }
  return {
    section: 'OPS WORKBENCH',
    governance: false,
    title: '态势工作台',
    subtitle: '实时追踪全网巡检作业队列、设备匹配健康度与报告交付进度',
  }
}

export function AppShell({
  user,
  localMode,
  onLogout,
  children,
}: {
  user: User | null
  localMode: boolean
  onLogout: () => Promise<void>
  children: ReactNode
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const screens = Grid.useBreakpoint()
  const isNarrow = Object.keys(screens).length > 0 && !screens.lg

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [pwdModalOpen, setPwdModalOpen] = useState(false)
  const [healthState, setHealthState] = useState<EngineHealthState>('checking')
  const [lastHeartbeat, setLastHeartbeat] = useState<string>('')
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDER_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(SIDER_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      /* 忽略隐私模式写入失败 */
    }
  }, [collapsed])

  const probeHealth = async () => {
    try {
      const data = await request<HealthResponse>('/health')
      if (data?.status === 'ok') {
        setHealthState('online')
        setLastHeartbeat(
          data.time
            ? formatTime(data.time)
            : new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        )
      } else {
        setHealthState('offline')
      }
    } catch {
      setHealthState('offline')
    }
  }

  usePolling(probeHealth, true, 30000)

  const isAdmin = localMode || !!user?.is_admin
  const selectedNavKey = resolveNavKey(location.pathname, location.search)
  const headerMeta = useMemo(
    () => resolveHeaderMeta(location.pathname, location.search, localMode),
    [localMode, location.pathname, location.search],
  )

  const go = (target: string) => {
    navigate(target)
    setDrawerOpen(false)
  }

  const expandedMenuItems = useMemo<MenuProps['items']>(() => {
    const opsChildren: NonNullable<MenuProps['items']> = [
      {
        key: '/dashboard',
        icon: <DashboardOutlined />,
        label: '态势工作台',
      },
      {
        key: '/tasks/new',
        icon: <CloudUploadOutlined />,
        label: '新建巡检向导',
      },
    ]

    const groups: NonNullable<MenuProps['items']> = [
      {
        type: 'group',
        key: 'group-ops',
        label: '作业中心',
        children: opsChildren,
      },
    ]

    if (isAdmin) {
      groups.push({
        type: 'group',
        key: 'group-governance',
        label: '平台治理',
        children: [
          {
            key: '/admin?tab=systems',
            icon: <CodeOutlined />,
            label: '动态巡检工坊',
          },
          {
            key: '/admin?tab=configs',
            icon: <AppstoreOutlined />,
            label: '内置配置全景',
          },
          {
            key: '/admin?tab=reports',
            icon: <FolderOpenOutlined />,
            label: '报告归档中心',
          },
          {
            key: '/admin?tab=jobs',
            icon: <SafetyCertificateOutlined />,
            label: '全局任务与审计',
          },
        ],
      })
    }

    return groups
  }, [isAdmin])

  const collapsedMenuItems = useMemo<MenuProps['items']>(() => {
    const flat: NonNullable<MenuProps['items']> = [
      {
        key: '/dashboard',
        icon: <DashboardOutlined />,
        label: '态势工作台',
      },
      {
        key: '/tasks/new',
        icon: <CloudUploadOutlined />,
        label: '新建巡检向导',
      },
    ]

    if (isAdmin) {
      flat.push(
        { type: 'divider' },
        {
          key: '/admin?tab=systems',
          icon: <CodeOutlined />,
          label: '动态巡检工坊',
        },
        {
          key: '/admin?tab=configs',
          icon: <AppstoreOutlined />,
          label: '内置配置全景',
        },
        {
          key: '/admin?tab=reports',
          icon: <FolderOpenOutlined />,
          label: '报告归档中心',
        },
        {
          key: '/admin?tab=jobs',
          icon: <SafetyCertificateOutlined />,
          label: '全局任务与审计',
        },
      )
    }

    return flat
  }, [isAdmin])

  const healthLabel =
    healthState === 'online'
      ? '引擎在线 · SQLite 就绪'
      : healthState === 'offline'
        ? '引擎离线 · 连接异常'
        : '引擎探活中 · SQLite'

  const healthTooltip =
    healthState === 'online'
      ? `控制面与 SQLite 存储正常${lastHeartbeat ? `（最近心跳 ${lastHeartbeat}）` : ''}，点击立即探活`
      : healthState === 'offline'
        ? '无法连接后端 /api/health，请检查后端服务状态（点击重试探活）'
        : '正在检测后端引擎与 SQLite 连接状态…'

  const pulseToneClass =
    healthState === 'online'
      ? styles.pulseOnline
      : healthState === 'offline'
        ? styles.pulseOffline
        : ''

  const renderPulseDot = () => (
    <span className={`${styles.pulseAnchor} ${pulseToneClass}`} aria-hidden="true">
      <span className={styles.pulseHalo} />
      <span className={styles.pulseCore} />
    </span>
  )

  const renderBrandHeader = (compact: boolean) => {
    const button = (
      <button
        type="button"
        className={`${styles.brandHeader} ${compact ? styles.brandHeaderCollapsed : ''}`}
        onClick={() => go('/dashboard')}
        aria-label="华为巡检云平台，返回态势工作台"
      >
        <BrandLogo size={compact ? 32 : 34} />
        {!compact && (
          <span className={styles.brandTextGroup}>
            <span className={styles.brandName}>华为巡检云平台</span>
            <span className={styles.brandSub}>TELECOM NOC · V2</span>
          </span>
        )}
      </button>
    )

    if (!compact) return button
    return (
      <Tooltip placement="right" title="华为巡检云平台 · TELECOM NOC · V2">
        {button}
      </Tooltip>
    )
  }

  const renderPrimaryCta = (compact: boolean) => {
    if (compact) {
      return (
        <div className={styles.ctaWrapCollapsed}>
          <Tooltip placement="right" title="新建巡检任务">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              className={styles.ctaIconBtn}
              onClick={() => go('/tasks/new')}
              aria-label="新建巡检任务"
            />
          </Tooltip>
        </div>
      )
    }

    return (
      <div className={styles.ctaWrap}>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          block
          className={styles.ctaBtn}
          onClick={() => go('/tasks/new')}
        >
          新建巡检任务
        </Button>
      </div>
    )
  }

  const renderMenu = (compact: boolean) => (
    <div className={styles.navScroll}>
      <Menu
        mode="inline"
        inlineCollapsed={compact}
        selectedKeys={[selectedNavKey]}
        items={compact ? collapsedMenuItems : expandedMenuItems}
        onClick={({ key }) => go(key)}
        style={{ borderInlineEnd: 'none' }}
      />
    </div>
  )

  const userInitial = user?.username?.trim().slice(0, 1).toUpperCase() || 'U'

  return (
    <Layout className={styles.layout}>
      {!isNarrow && (
        <Layout.Sider
          className={styles.sider}
          theme="light"
          width={244}
          collapsedWidth={64}
          collapsible
          collapsed={collapsed}
          trigger={null}
        >
          <div className={styles.siderInner}>
            {renderBrandHeader(collapsed)}
            {renderPrimaryCta(collapsed)}
            {renderMenu(collapsed)}

            {collapsed ? (
              <div className={styles.siderFooterCollapsed}>
                <Tooltip placement="right" title={`${healthLabel} — ${healthTooltip}`}>
                  <button
                    type="button"
                    className={`${styles.healthDotBtn} ${
                      healthState === 'offline' ? styles.healthDotBtnOffline : ''
                    }`}
                    onClick={() => void probeHealth()}
                    aria-label={healthLabel}
                  >
                    {renderPulseDot()}
                  </button>
                </Tooltip>
                <Tooltip placement="right" title="展开侧边栏">
                  <Button
                    type="text"
                    size="small"
                    icon={<MenuUnfoldOutlined />}
                    className={styles.collapseBtn}
                    onClick={() => setCollapsed(false)}
                    aria-label="展开侧边栏"
                  />
                </Tooltip>
              </div>
            ) : (
              <div className={styles.siderFooter}>
                <Tooltip title={healthTooltip}>
                  <button
                    type="button"
                    className={`${styles.healthPill} ${
                      healthState === 'offline' ? styles.healthPillOffline : ''
                    }`}
                    onClick={() => void probeHealth()}
                  >
                    {renderPulseDot()}
                    <span className={styles.healthText}>{healthLabel}</span>
                  </button>
                </Tooltip>
                <Tooltip title="收起侧边栏">
                  <Button
                    type="text"
                    size="small"
                    icon={<MenuFoldOutlined />}
                    className={styles.collapseBtn}
                    onClick={() => setCollapsed(true)}
                    aria-label="收起侧边栏"
                  />
                </Tooltip>
              </div>
            )}
          </div>
        </Layout.Sider>
      )}

      {isNarrow && (
        <Drawer
          placement="left"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          width={256}
          closable={false}
          styles={{ body: { padding: 0 } }}
        >
          <div className={styles.drawerInner}>
            {renderBrandHeader(false)}
            {renderPrimaryCta(false)}
            {renderMenu(false)}
            <div className={styles.siderFooter}>
              <button
                type="button"
                className={`${styles.healthPill} ${
                  healthState === 'offline' ? styles.healthPillOffline : ''
                }`}
                onClick={() => void probeHealth()}
              >
                {renderPulseDot()}
                <span className={styles.healthText}>{healthLabel}</span>
              </button>
            </div>
          </div>
        </Drawer>
      )}

      <Layout className={styles.mainLayout}>
        <Layout.Header className={styles.header}>
          <div className={styles.headerLeft}>
            {isNarrow ? (
              <>
                <Button
                  type="text"
                  icon={<MenuOutlined />}
                  onClick={() => setDrawerOpen(true)}
                  aria-label="打开导航菜单"
                  className={styles.hamburgerBtn}
                />
                <BrandLogo size={26} />
                <span className={styles.headerTitle}>{headerMeta.title}</span>
              </>
            ) : (
              <>
                <span
                  className={`${styles.headerBadge} ${
                    headerMeta.governance ? styles.headerBadgeGovernance : ''
                  }`}
                >
                  {headerMeta.section}
                </span>
                <span className={styles.headerTitle}>{headerMeta.title}</span>
                <span className={styles.headerDot} aria-hidden="true" />
                <span className={styles.headerSubtitle}>{headerMeta.subtitle}</span>
              </>
            )}
          </div>

          <div className={styles.headerRight}>
            <ThemeToggle />
            <span className={styles.headerDivider} aria-hidden="true" />

            {localMode ? (
              <span className={styles.localStationPill} title="当前运行在本地免认证单机工作站模式">
                <DesktopOutlined />
                <span>本地免登录工作站</span>
              </span>
            ) : (
              user && (
                <Dropdown
                  trigger={['click']}
                  placement="bottomRight"
                  menu={{
                    items: [
                      {
                        key: 'profile',
                        disabled: true,
                        label: (
                          <div className={styles.dropdownUserHeader}>
                            <span className={styles.dropdownUserTitle}>{user.username}</span>
                            <span className={styles.dropdownUserMeta}>
                              {user.role_label}
                              {user.last_login_at ? ` · 上次登录 ${formatTime(user.last_login_at)}` : ''}
                            </span>
                          </div>
                        ),
                      },
                      { type: 'divider' },
                      {
                        key: 'password',
                        icon: <KeyOutlined />,
                        label: '修改登录密码',
                      },
                      { type: 'divider' },
                      {
                        key: 'logout',
                        icon: <LogoutOutlined />,
                        label: '退出登录',
                        danger: true,
                      },
                    ],
                    onClick: ({ key }) => {
                      if (key === 'password') {
                        setPwdModalOpen(true)
                      } else if (key === 'logout') {
                        void onLogout()
                      }
                    },
                  }}
                >
                  <button type="button" className={styles.userButton}>
                    <span className={styles.userAvatar}>{userInitial}</span>
                    <span className={styles.userName}>{user.username}</span>
                    <span
                      className={`${styles.userRolePill} ${
                        user.is_admin ? styles.userRoleAdmin : ''
                      }`}
                    >
                      {user.role_label}
                    </span>
                    <DownOutlined className={styles.userCaret} />
                  </button>
                </Dropdown>
              )
            )}
          </div>
        </Layout.Header>

        <Layout.Content>
          <div className={styles.content}>{children}</div>
        </Layout.Content>
      </Layout>

      {!localMode && user && (
        <ChangePasswordModal
          open={pwdModalOpen}
          username={user.username}
          onClose={() => setPwdModalOpen(false)}
        />
      )}
    </Layout>
  )
}
