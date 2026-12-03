import {
  LockOutlined,
  LoginOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { App as AntApp, Button, Form, Input } from 'antd'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { BrandLogo, LoginTopologyIllustration } from '../components/brand/BrandGraphics'
import { ThemeToggle } from '../components/common'
import { request } from '../lib/api'
import type { User } from '../lib/types'
import styles from './LoginPage.module.css'

type PipelineStep = {
  step: string
  title: string
  description: string
}

const PIPELINE_STEPS: readonly PipelineStep[] = [
  {
    step: '01',
    title: '内置+动态多系统纳管',
    description: '覆盖 TOC、GPRS、5GToB 月检等 10 大内置系统，并支持 DOCX 模板驱动生成 VBS 脚本',
  },
  {
    step: '02',
    title: 'ZIP/目录级智能归类',
    description: '支持百兆采集包与多级日志目录直传，自动识别系统目录别名与散落 Config_* 设备日志',
  },
  {
    step: '03',
    title: 'IP与CLI提示符交叉审计',
    description: '双轨提取管理 IP 与 <Prompt> 主机名交叉核验，逐槽位精准定位漏采与错配网元',
  },
  {
    step: '04',
    title: '整包交付与白名单投递',
    description: '批量生成标准 Word 巡检报告与 ZIP 归档包，服务端强制校验收件人白名单安全投递',
  },
]

export function LoginPage({
  onLogin,
  user,
}: {
  onLogin: (user: User) => void
  user: User | null
}) {
  const { message } = AntApp.useApp()
  const navigate = useNavigate()
  const [loading, setLoading] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  useEffect(() => {
    if (user) navigate('/dashboard', { replace: true })
  }, [user, navigate])

  const handleFinish = async (values: { username: string; password: string }) => {
    setLoading(true)
    setErrorText(null)
    try {
      const result = await request<{ ok: boolean; user: User }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify(values),
      })
      onLogin(result.user)
      message.success('身份验证通过，欢迎进入巡检控制台')
      navigate('/dashboard', { replace: true })
    } catch (error) {
      // 登录接口自身的 401 不触发全局登出，由登录舱直接呈现高对比错误反馈
      const detail = error instanceof Error ? error.message : '登录失败，请检查账号或密码'
      setErrorText(detail)
      message.error(detail)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.shell}>
      <section className={styles.hero} aria-label="平台能力与自动化拓扑概览">
        <div className={styles.heroTop}>
          <div className={styles.heroBrand}>
            <BrandLogo size={38} />
            <div className={styles.heroBrandText}>
              <span className={styles.heroBrandName}>华为巡检云平台</span>
              <span className={styles.heroBrandCode}>PRECISION TELECOM NOC · V2</span>
            </div>
          </div>
          <span className={styles.heroLiveBadge}>
            <span className={styles.heroPulseDot} aria-hidden="true" />
            <span>PIPELINE READY</span>
          </span>
        </div>

        <div className={styles.heroCenter}>
          <div className={styles.heroHeadingWrap}>
            <h1 className={styles.heroTitle}>华为核心网设备巡检自动化与交叉审计中枢</h1>
            <p className={styles.heroSubtitle}>
              统一纳管 10 大内置巡检系统与动态模板脚本工坊，将原始 SecureCRT CLI
              采集流自动化转化为可审计、可追溯的标准 Word 巡检报告。
            </p>
          </div>

          <div className={styles.topologyStage}>
            <div className={styles.topologyStageBar}>
              <span>END-TO-END AUTOMATION TOPOLOGY</span>
              <span className={styles.topologyStageTag}>VRP CLI → IP×PROMPT AUDIT → DOCX</span>
            </div>
            <LoginTopologyIllustration className={styles.topologySvg} />
          </div>

          <div className={styles.pipelineGrid}>
            {PIPELINE_STEPS.map((item) => (
              <div key={item.step} className={styles.pipelineCard}>
                <div className={styles.pipelineCardHeader}>
                  <span className={styles.pipelineStepNum}>{item.step}</span>
                  <span className={styles.pipelineStepTitle}>{item.title}</span>
                </div>
                <p className={styles.pipelineStepDesc}>{item.description}</p>
              </div>
            ))}
          </div>
        </div>

        <div className={styles.heroFooter}>
          <span>HUAWEI VRP · SECURECRT VBS · DOCX ENGINE · SQLITE WAL</span>
          <span className={styles.heroFooterPill}>OFFLINE-READY · ZERO EXTERNAL CDN</span>
        </div>
      </section>

      <section className={styles.panel} aria-label="安全认证登录区">
        <div className={styles.panelTopBar}>
          <span className={styles.panelGatewayTag}>AUTH GATEWAY · SESSION TLS</span>
          <ThemeToggle />
        </div>

        <div className={styles.panelCenter}>
          <div className={styles.authCard}>
            <span className={styles.authBadge}>OPERATOR AUTHENTICATION</span>
            <h2 className={styles.panelTitle}>安全登录控制台</h2>
            <p className={styles.panelHint}>请输入平台授权账号进入巡检作业与治理工作台</p>

            {errorText && (
              <div className={styles.errorBanner} role="alert">
                {errorText}
              </div>
            )}

            <Form
              layout="vertical"
              requiredMark={false}
              onValuesChange={() => {
                if (errorText) setErrorText(null)
              }}
              onFinish={(values) => void handleFinish(values)}
            >
              <Form.Item
                name="username"
                label="操作员账号"
                rules={[{ required: true, message: '请输入操作员账号' }]}
              >
                <Input
                  size="large"
                  prefix={<UserOutlined className={styles.inputPrefix} />}
                  placeholder="输入用户名"
                  autoComplete="username"
                  autoFocus
                />
              </Form.Item>

              <Form.Item
                name="password"
                label="登录密码"
                rules={[{ required: true, message: '请输入登录密码' }]}
              >
                <Input.Password
                  size="large"
                  prefix={<LockOutlined className={styles.inputPrefix} />}
                  placeholder="输入登录密码"
                  autoComplete="current-password"
                />
              </Form.Item>

              <Button
                type="primary"
                size="large"
                htmlType="submit"
                loading={loading}
                icon={<LoginOutlined />}
                block
                className={styles.submitBtn}
              >
                登录巡检工作台
              </Button>
            </Form>

            <div className={styles.securityNotice}>
              <SafetyCertificateOutlined className={styles.securityNoticeIcon} />
              <span>会话受 HttpOnly 安全凭证与登录频次限流保护，全部关键操作纳入安全审计日志。</span>
            </div>
          </div>
        </div>

        <div className={styles.panelBottomBar}>
          Huawei Inspection Cloud Platform · Precision Telecom Workbench
        </div>
      </section>
    </div>
  )
}
