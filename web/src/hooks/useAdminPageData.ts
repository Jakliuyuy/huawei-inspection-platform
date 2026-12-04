import { App as AntApp } from 'antd'
import { useEffect, useEffectEvent, useState } from 'react'

import { request } from '../lib/api'
import { type AdminTabKey } from '../lib/job'
import type {
  Announcement,
  AuditPage,
  EmailSettingsResponse,
  Job,
  JobPage,
  JobStats,
  ReportDate,
  ReportFile,
  ReportUser,
  SystemConfigsResponse,
  User,
} from '../lib/types'

export type { AdminTabKey }

export type LoadJobsParams = {
  page?: number
  status?: string
  q?: string
}

export type LoadAuditsParams = {
  page?: number
  action?: string
  q?: string
}

export function useAdminPageData(activeTab: AdminTabKey) {
  const [systemConfigs, setSystemConfigs] = useState<SystemConfigsResponse | null>(null)
  const [emailSettings, setEmailSettings] = useState<EmailSettingsResponse | null>(null)
  const [users, setUsers] = useState<User[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [jobPage, setJobPage] = useState(1)
  const [jobTotal, setJobTotal] = useState(0)
  const [jobStats, setJobStats] = useState<JobStats>({
    total: 0,
    active: 0,
    completed: 0,
    failed: 0,
  })
  const [jobStatus, setJobStatus] = useState<string>('all')
  const [jobQuery, setJobQuery] = useState<string>('')

  const [auditPage, setAuditPage] = useState<AuditPage | null>(null)
  const [auditAction, setAuditAction] = useState<string>('')
  const [auditQuery, setAuditQuery] = useState<string>('')

  const [announcement, setAnnouncement] = useState('')

  const [reportDates, setReportDates] = useState<ReportDate[]>([])
  const [reportUsers, setReportUsers] = useState<ReportUser[]>([])
  const [reportFiles, setReportFiles] = useState<ReportFile[]>([])
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [selectedUser, setSelectedUser] = useState<string | null>(null)
  const [reportSubLoading, setReportSubLoading] = useState<{ users: boolean; files: boolean }>({
    users: false,
    files: false,
  })

  const [loading, setLoading] = useState<Record<AdminTabKey, boolean>>({
    systems: false,
    configs: true,
    reports: true,
    jobs: true,
    users: true,
    audits: true,
  })

  const markLoading = (tab: AdminTabKey, value: boolean) =>
    setLoading((prev) => (prev[tab] === value ? prev : { ...prev, [tab]: value }))

  const { message } = AntApp.useApp()

  const loadConfigsSection = async () => {
    markLoading('configs', true)
    try {
      const [configsData, emailData] = await Promise.all([
        request<SystemConfigsResponse>('/admin/system-configs'),
        request<EmailSettingsResponse>('/admin/email-settings'),
      ])
      setSystemConfigs(configsData)
      setEmailSettings(emailData)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载内置系统与邮件配置失败')
    } finally {
      markLoading('configs', false)
    }
  }

  const loadUsersSection = async () => {
    markLoading('users', true)
    try {
      const [usersData, announcementData] = await Promise.all([
        request<User[]>('/admin/users'),
        request<Announcement>('/announcements'),
      ])
      setUsers(usersData)
      setAnnouncement(announcementData.content)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载用户数据失败')
    } finally {
      markLoading('users', false)
    }
  }

  const loadJobsSection = async (params?: number | LoadJobsParams) => {
    const normalized: LoadJobsParams =
      typeof params === 'number' ? { page: params } : (params ?? {})
    const nextPage = normalized.page ?? jobPage
    const nextStatus = normalized.status ?? jobStatus
    const nextQuery = normalized.q ?? jobQuery

    if (normalized.status !== undefined) setJobStatus(nextStatus)
    if (normalized.q !== undefined) setJobQuery(nextQuery)

    markLoading('jobs', true)
    try {
      const qs = new URLSearchParams({
        page: String(nextPage),
        page_size: '20',
      })
      if (nextStatus && nextStatus !== 'all') {
        qs.set('status', nextStatus)
      }
      if (nextQuery.trim()) {
        qs.set('q', nextQuery.trim())
      }
      const data = await request<JobPage>(`/admin/jobs?${qs.toString()}`)
      setJobs(data.items)
      setJobPage(data.page)
      setJobTotal(data.total)
      setJobStats(data.stats)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载任务数据失败')
    } finally {
      markLoading('jobs', false)
    }
  }

  const loadAuditsSection = async (params?: number | LoadAuditsParams) => {
    const normalized: LoadAuditsParams =
      typeof params === 'number' ? { page: params } : (params ?? {})
    const nextPage = normalized.page ?? auditPage?.page ?? 1
    const nextAction = normalized.action ?? auditAction
    const nextQuery = normalized.q ?? auditQuery

    if (normalized.action !== undefined) setAuditAction(nextAction)
    if (normalized.q !== undefined) setAuditQuery(nextQuery)

    markLoading('audits', true)
    try {
      const qs = new URLSearchParams({
        page: String(nextPage),
        page_size: '20',
      })
      if (nextAction) {
        qs.set('action', nextAction)
      }
      if (nextQuery.trim()) {
        qs.set('q', nextQuery.trim())
      }
      const data = await request<AuditPage>(`/admin/audits?${qs.toString()}`)
      setAuditPage(data)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载审计日志失败')
    } finally {
      markLoading('audits', false)
    }
  }

  const fetchReportFiles = async (date: string, user: string) => {
    setReportSubLoading((prev) => ({ ...prev, files: true }))
    try {
      const files = await request<ReportFile[]>(
        `/admin/reports/files?date=${encodeURIComponent(date)}&user=${encodeURIComponent(user)}`,
      )
      setReportFiles(files)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载报告文件失败')
    } finally {
      setReportSubLoading((prev) => ({ ...prev, files: false }))
    }
  }

  const fetchReportUsers = async (
    date: string,
    preferredUser?: string | null,
    autoSelectFirst = true,
  ) => {
    setReportSubLoading((prev) => ({ ...prev, users: true }))
    try {
      const usersForDate = await request<ReportUser[]>(
        `/admin/reports/users?date=${encodeURIComponent(date)}`,
      )
      setReportUsers(usersForDate)
      const matchedPreferred =
        preferredUser && usersForDate.some((u) => u.username === preferredUser)
          ? preferredUser
          : null
      const targetUser =
        matchedPreferred ?? (autoSelectFirst && usersForDate.length > 0 ? usersForDate[0].username : null)

      setSelectedUser(targetUser)
      if (targetUser) {
        await fetchReportFiles(date, targetUser)
      } else {
        setReportFiles([])
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载报告用户失败')
    } finally {
      setReportSubLoading((prev) => ({ ...prev, users: false }))
    }
  }

  const loadReportsSection = async () => {
    markLoading('reports', true)
    try {
      const dates = await request<ReportDate[]>('/admin/reports/dates')
      setReportDates(dates)
      if (dates.length === 0) {
        setSelectedDate(null)
        setSelectedUser(null)
        setReportUsers([])
        setReportFiles([])
        return
      }
      const nextDate =
        selectedDate && dates.some((item) => item.report_date === selectedDate)
          ? selectedDate
          : dates[0].report_date
      setSelectedDate(nextDate)
      await fetchReportUsers(nextDate, selectedUser, true)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载报告数据失败')
    } finally {
      markLoading('reports', false)
    }
  }

  const selectReportDate = (date: string | null) => {
    setSelectedDate(date)
    setSelectedUser(null)
    setReportFiles([])
    if (!date) {
      setReportUsers([])
      return
    }
    void fetchReportUsers(date, null, true)
  }

  const selectReportUser = (user: string | null) => {
    setSelectedUser(user)
    if (!selectedDate || !user) {
      setReportFiles([])
      return
    }
    void fetchReportFiles(selectedDate, user)
  }

  const refreshReports = async () => {
    await loadReportsSection()
  }

  const triggerTabFetch = useEffectEvent((tab: AdminTabKey) => {
    if (tab === 'systems') {
      return
    }
    if (tab === 'configs') {
      void loadConfigsSection()
      return
    }
    if (tab === 'users') {
      void loadUsersSection()
      return
    }
    if (tab === 'jobs') {
      void loadJobsSection()
      return
    }
    if (tab === 'reports') {
      void loadReportsSection()
      return
    }
    void loadAuditsSection()
  })

  useEffect(() => {
    triggerTabFetch(activeTab)
  }, [activeTab])

  return {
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
  }
}
