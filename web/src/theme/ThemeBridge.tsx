import { theme } from 'antd'
import { useLayoutEffect } from 'react'

import { dark, light } from './palette'
import { useTheme } from './ThemeContext'

/**
 * 将 Antd 6 Token 与 2.0 扩展表面/双核通信/Hero 令牌同步注入到 documentElement，
 * 使全站 CSS Modules 仅用 var(--app-*) 即可无缝响应亮/暗双主题。
 */
const ANT_TOKEN_VARS: [string, string][] = [
  ['--app-bg-layout', 'colorBgLayout'],
  ['--app-bg-container', 'colorBgContainer'],
  ['--app-bg-elevated', 'colorBgElevated'],
  ['--app-fill-tertiary', 'colorFillTertiary'],
  ['--app-border', 'colorBorder'],
  ['--app-border-2', 'colorBorderSecondary'],
  ['--app-text', 'colorText'],
  ['--app-text-2', 'colorTextSecondary'],
  ['--app-text-3', 'colorTextTertiary'],
  ['--app-text-4', 'colorTextQuaternary'],
  ['--app-primary', 'colorPrimary'],
  ['--app-primary-hover', 'colorPrimaryHover'],
  ['--app-primary-bg', 'colorPrimaryBg'],
  ['--app-primary-border', 'colorPrimaryBorder'],
  ['--app-success', 'colorSuccess'],
  ['--app-success-bg', 'colorSuccessBg'],
  ['--app-success-border', 'colorSuccessBorder'],
  ['--app-warning', 'colorWarning'],
  ['--app-warning-bg', 'colorWarningBg'],
  ['--app-warning-border', 'colorWarningBorder'],
  ['--app-error', 'colorError'],
  ['--app-error-bg', 'colorErrorBg'],
  ['--app-error-border', 'colorErrorBorder'],
  ['--app-radius-sm', 'borderRadiusSM'],
  ['--app-radius', 'borderRadius'],
  ['--app-radius-lg', 'borderRadiusLG'],
  ['--app-shadow-popup', 'boxShadowSecondary'],
  ['--app-font', 'fontFamily'],
  ['--app-font-code', 'fontFamilyCode'],
]

export function ThemeBridge() {
  const { token } = theme.useToken()
  const { resolved } = useTheme()

  useLayoutEffect(() => {
    const style = document.documentElement.style
    for (const [cssVar, key] of ANT_TOKEN_VARS) {
      const value = (token as unknown as Record<string, unknown>)[key]
      if (value === undefined) continue
      style.setProperty(cssVar, typeof value === 'number' ? `${value}px` : String(value))
    }

    const p = resolved === 'dark' ? dark : light
    const extendedVars: [string, string][] = [
      ['--app-bg-chrome', p.bgChrome],
      ['--app-bg-subtle', p.bgSubtle],
      ['--app-bg-hover', p.bgHover],
      ['--app-border-highlight', p.borderHighlight],
      ['--app-accent-cyan', p.accentCyan],
      ['--app-accent-cyan-bg', p.accentCyanBg],
      ['--app-accent-cyan-border', p.accentCyanBorder],
      ['--app-cyan', p.accentCyan],
      ['--app-cyan-bg', p.accentCyanBg],
      ['--app-cyan-border', p.accentCyanBorder],
      ['--app-violet', p.violet],
      ['--app-violet-bg', p.violetBg],
      ['--app-violet-border', p.violetBorder],
      ['--app-neutral', p.neutral],
      ['--app-neutral-bg', p.neutralBg],
      ['--app-shadow-card', p.shadowCard],
      ['--app-shadow-card-hover', p.shadowCardHover],
      ['--app-radius-xl', '14px'],
      ['--app-transition', '160ms cubic-bezier(0.2, 0, 0, 1)'],
      ['--app-hero-bg', p.heroBg],
      ['--app-hero-surface', p.heroSurface],
      ['--app-hero-border', p.heroBorder],
      ['--app-hero-text', p.heroText],
      ['--app-hero-muted', p.heroMuted],
      ['--app-hero-cyan', p.heroCyan],
      ['--app-hero-primary', p.heroPrimary],
      ['--app-hero-grid', p.heroGrid],
    ]

    for (const [cssVar, value] of extendedVars) {
      style.setProperty(cssVar, value)
    }
  }, [resolved, token])

  return null
}
