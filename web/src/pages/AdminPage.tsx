import {
  ClusterOutlined,
  CodeOutlined,
  ControlOutlined,
  FolderOpenOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons'
import { App as AntApp } from 'antd'
import type { ReactNode } from 'react'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { AuditManagementSection } from '../components/admin/AuditManagementSection'
import { CreateUserModal } from '../components/admin/CreateUserModal'
import { InspectionSystemsSection } from '../components/admin/InspectionSystemsSection'
import { JobManagementSection } from '../components/admin/JobManagementSection'
import { ReportManagementSection } from '../components/admin/ReportManagementSection'
import { ResetPasswordModal } from '../components/admin/ResetPasswordModal'
import { SystemConfigSection } from '../components/admin/SystemConfigSection'
import { UserManagementSection } from '../components/admin/UserManagementSection'
import styles from '../components/admin/admin.module.css'
import { PageHeader } from '../components/common'
import { useAdminPageData } from '../hooks/useAdminPageData'
import { request } from '../lib/api'
import { ADMIN_TABS, parseAdminTab, type AdminTabKey } from '../lib/job'
import type { User } from '../lib/types'

const TAB_META: Record<
  AdminTabKey,
  { label: string; icon: ReactNode }
> = {
  systems: { label: '动态巡检工坊', icon: <CodeOutlined /> },
  configs: { label: '内置配置全景', icon: <ClusterOutlined /> },
  reports: { label: '报告归档中心', icon: <FolderOpenOutlined /> },
  jobs: { label: '全局任务治理', icon: <ControlOutlined /> },
  users: { label: '账号与公告', icon: <TeamOutlined /> },
  audits: { label: '安全审计检索', icon: <SafetyCertificateOutlined /> },
}

export function AdminPage({
  localMode,
  currentUser,
}: {
  localMode: boolean
  currentUser: User | null
}) {
  const [params, setParams] = useSearchParams()
  const activeTab = parseAdminTab(params.toString(), localMode)

  const availableTabs = useMemo(
    () => ADMIN_TABS.filter((key) => !(localMode && key === 'users')),
    [localMode],
  )

  const [dynamicSystemCount, setDynamicSystemCount] = useState<number | undefined>(
    undefined,
  )
  const [createUserOpen, setCreateUserOpen] = useState(false)
  const [passwordModal, setPasswordModal] = useState<{
    open: boolean
    user: User | null
  }>({ open: false, user: null })

  const { message } = AntApp.useApp()

  const {
    systemConfigs,
    emailSettings,
    users,
    jobs,
    jobPage,
    jobTotal,
    jobStats,
    jobStatus,
    jobQuery,
    auditPage,
    auditAction,
    auditQuery,
    announcement,
    reportDates,
    reportUsers,
    reportFiles,
    selectedDate,
    selectedUser,
    reportSubLoading,
    loading,
    setAnnouncement,
    selectReportDate,
    selectReportUser,
    loadConfigsSection,
    loadUsersSection,
    loadJobsSection,
    loadAuditsSection,
    refreshReports,
  } = useAdminPageData(activeTab)

  const changeTab = (nextKey: AdminTabKey) => {
    setParams({ tab: nextKey }, { replace: true })
  }

  const deleteJob = async (jobId: string) => {
    try {
      await request<{ ok: boolean }>(`/admin/jobs/${jobId}`, {
        method: 'DELETE',
      })
      message.success('任务及关联文件已删除')
      await loadJobsSection({ page: jobPage })
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除任务失败')
    }
  }

  const deleteReport = async (jobId: string, fileName: string) => {
    try {
      await request<{ ok: boolean }>(
        `/admin/reports/${jobId}/${encodeURIComponent(fileName)}`,
        { method: 'DELETE' },
      )
      message.success('归档报告已删除，任务 ZIP 整包已同步')
      await refreshReports()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除报告失败')
    }
  }

  const toggleUserRole = async (target: User, nextIsAdmin: boolean) => {
    try {
      await request<{ ok: boolean }>(`/admin/users/${target.id}/role`, {
        method: 'PUT',
        body: JSON.stringify({ is_admin: nextIsAdmin }),
      })
      message.success(
        nextIsAdmin
          ? `已将账号 ${target.username} 设为平台管理员`
          : `已将账号 ${target.username} 降为普通操作员`,
      )
      await loadUsersSection()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '变更用户角色失败')
    }
  }

  const toggleUserStatus = async (target: User, nextIsActive: boolean) => {
    try {
      await request<{ ok: boolean }>(`/admin/users/${target.id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: nextIsActive }),
      })
      message.success(
        nextIsActive
          ? `已恢复启用账号 ${target.username}`
          : `已停用账号 ${target.username} 并强制注销其在线会话`,
      )
      await loadUsersSection()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '变更账号状态失败')
    }
  }

  const deleteUser = async (target: User) => {
    try {
      await request<{ ok: boolean }>(`/admin/users/${target.id}`, {
        method: 'DELETE',
      })
      message.success(`已永久删除账号 ${target.username}`)
      await loadUsersSection()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除用户失败')
    }
  }

  const totalArchivedFiles = useMemo(
    () => reportDates.reduce((sum, item) => sum + item.count, 0),
    [reportDates],
  )

  const tabCounts: Partial<Record<AdminTabKey, number>> = {
    systems: dynamicSystemCount,
    configs: systemConfigs?.total_systems,
    reports: reportDates.length > 0 ? totalArchivedFiles : undefined,
    jobs: jobStats.total > 0 ? jobStats.total : undefined,
    users: users.length > 0 ? users.length : undefined,
    audits: auditPage ? auditPage.total : undefined,
  }

  return (
    <div className={styles.adminShell}>
      <PageHeader
        title="系统治理与配置全景中心"
        description="统一管控动态巡检 VBS 脚本工坊、10 大内置系统白名单、Word 报告归档库、全平台任务与安全审计流水"
        extra={
          localMode ? (
            <span className={`${styles.headerBadge} ${styles.headerBadgeCyan}`}>
              LOCAL WORKSTATION · 本地免登录治理模式
            </span>
          ) : (
            <span className={styles.headerBadge}>
              <SafetyCertificateOutlined />
              ADMIN GOVERNANCE · 全量治理权限
            </span>
          )
        }
      />

      <div
        role="tablist"
        aria-label="系统管理六大模块导航"
        className={styles.moduleNav}
      >
        {availableTabs.map((key, idx) => {
          const meta = TAB_META[key]
          const active = activeTab === key
          const count = tabCounts[key]
          return (
            <button
              key={key}
              id={`admin-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`admin-panel-${key}`}
              tabIndex={active ? 0 : -1}
              className={`${styles.moduleTab} ${
                active ? styles.moduleTabActive : ''
              }`}
              onClick={() => changeTab(key)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') {
                  event.preventDefault()
                  const next = availableTabs[(idx + 1) % availableTabs.length]
                  changeTab(next)
                } else if (event.key === 'ArrowLeft') {
                  event.preventDefault()
                  const prev =
                    availableTabs[
                      (idx - 1 + availableTabs.length) % availableTabs.length
                    ]
                  changeTab(prev)
                }
              }}
            >
              <span className={styles.moduleTabIcon}>{meta.icon}</span>
              <span>{meta.label}</span>
              {count !== undefined && (
                <span className={styles.moduleTabBadge}>{count}</span>
              )}
            </button>
          )
        })}
      </div>

      <div
        id={`admin-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`admin-tab-${activeTab}`}
        className={styles.moduleStage}
      >
        {activeTab === 'systems' && (
          <InspectionSystemsSection onCountChange={setDynamicSystemCount} />
        )}

        {activeTab === 'configs' && (
          <SystemConfigSection
            data={systemConfigs}
            emailSettings={emailSettings}
            loading={loading.configs}
            onRefresh={loadConfigsSection}
          />
        )}

        {activeTab === 'reports' && (
          <ReportManagementSection
            loading={loading.reports}
            subLoading={reportSubLoading}
            reportDates={reportDates}
            reportUsers={reportUsers}
            reportFiles={reportFiles}
            selectedDate={selectedDate}
            selectedUser={selectedUser}
            onSelectDate={selectReportDate}
            onSelectUser={selectReportUser}
            onDeleteReport={deleteReport}
            onRefresh={refreshReports}
          />
        )}

        {activeTab === 'jobs' && (
          <JobManagementSection
            jobs={jobs}
            loading={loading.jobs}
            page={jobPage}
            total={jobTotal}
            stats={jobStats}
            statusFilter={jobStatus}
            query={jobQuery}
            onFilterChange={loadJobsSection}
            onDeleteJob={deleteJob}
          />
        )}

        {activeTab === 'users' && !localMode && (
          <UserManagementSection
            users={users}
            currentUser={currentUser}
            loading={loading.users}
            announcement={announcement}
            onOpenCreateUser={() => setCreateUserOpen(true)}
            onOpenResetPassword={(user) => setPasswordModal({ open: true, user })}
            onToggleRole={toggleUserRole}
            onToggleStatus={toggleUserStatus}
            onDeleteUser={deleteUser}
            onAnnouncementSaved={(content) => {
              setAnnouncement(content)
              message.success('系统置顶公告已发布更新')
            }}
          />
        )}

        {activeTab === 'audits' && (
          <AuditManagementSection
            auditPage={auditPage}
            loading={loading.audits}
            actionFilter={auditAction}
            query={auditQuery}
            onFilterChange={loadAuditsSection}
          />
        )}
      </div>

      <CreateUserModal
        open={createUserOpen}
        onCancel={() => setCreateUserOpen(false)}
        onSubmit={async (values) => {
          try {
            await request<{ ok: boolean }>('/admin/users', {
              method: 'POST',
              body: JSON.stringify(values),
            })
            setCreateUserOpen(false)
            message.success(`账号 ${values.username} 创建成功`)
            await loadUsersSection()
          } catch (error) {
            message.error(error instanceof Error ? error.message : '创建用户失败')
            throw error
          }
        }}
      />

      <ResetPasswordModal
        open={passwordModal.open}
        user={passwordModal.user}
        onCancel={() => setPasswordModal({ open: false, user: null })}
        onSubmit={async (values) => {
          if (!passwordModal.user) return
          try {
            await request<{ ok: boolean }>(
              `/admin/users/${passwordModal.user.id}/password`,
              {
                method: 'PUT',
                body: JSON.stringify(values),
              },
            )
            message.success(`已重置 ${passwordModal.user.username} 的登录密码`)
            setPasswordModal({ open: false, user: null })
          } catch (error) {
            message.error(error instanceof Error ? error.message : '重置密码失败')
            throw error
          }
        }}
      />
    </div>
  )
}
