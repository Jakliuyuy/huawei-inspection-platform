/**
 * Design System 2.0 色板 —— Precision Telecom Ops Workbench
 *
 * 四层表面高度阶梯（Canvas → Chrome/Surface → Recessed Well → Elevated）
 * + 双核通信技术色（Telecom Cobalt + Signal Cyan）+ Monthly Violet 月检色。
 * 全站唯一 Hex 色值来源；CSS Modules 严禁硬编码 Hex，统一消费 var(--app-*)。
 */

export const cobalt = {
  1: '#EFF6FF',
  2: '#DBEAFE',
  3: '#BFDBFE',
  4: '#93C5FD',
  5: '#60A5FA',
  6: '#1D63DC', // 亮色主品牌色 Telecom Cobalt
  7: '#174FB3',
  8: '#1E3A8A',
  9: '#172554',
  10: '#09192C', // 登录页拓扑画布深海蓝底
} as const

/** 向后兼容旧引用名 blue / blueDark */
export const blue = cobalt

export const cobaltDark = {
  hover: '#6EA3FF',
  base: '#4C8DFF',
  active: '#3575EB',
} as const

export const blueDark = cobaltDark

export const light = {
  // 四层表面阶梯
  bgLayout: '#EEF2F7', // Tier 0 Canvas
  bgChrome: '#FFFFFF', // Tier 1 Navigation Chrome
  bgContainer: '#FFFFFF', // Tier 1 Surface Card
  bgSubtle: '#F5F8FC', // Tier 2 Recessed Well
  fillTertiary: '#F5F8FC', // 兼容别名
  bgHover: '#EDF3FA',
  bgElevated: '#FFFFFF', // Tier 3 Elevated & Interactive

  // 边框与高光
  border: '#D8E1EC',
  borderSecondary: '#E7EDF5',
  borderHighlight: '#C7D4E4',

  // 四级文字对比度
  text: '#0F172A',
  textSecondary: '#475569',
  textTertiary: '#64748B',
  textQuaternary: '#94A3B8',

  // 主品牌衍生色
  primary: '#1D63DC',
  primaryHover: '#174FB3',
  primaryBg: '#EFF6FF',
  primaryBorder: '#BFDBFE',

  // 辅助脉冲色 Signal Cyan（实时运行、拓扑流、按实到生成、动态巡检）
  accentCyan: '#0891B2',
  accentCyanBg: '#ECFEFF',
  accentCyanBorder: '#A5F3FC',

  // 月巡检专属色 Monthly Violet（5GTob月巡检等月度任务）
  violet: '#6D28D9',
  violetBg: '#F5F3FF',
  violetBorder: '#DDD6FE',

  // 高对比语义色
  success: '#15803D',
  successBg: '#ECFDF5',
  successBorder: '#BBF7D0',
  warning: '#B45309',
  warningBg: '#FFFBEB',
  warningBorder: '#FDE68A',
  error: '#DC2626',
  errorBg: '#FEF2F2',
  errorBorder: '#FECACA',
  neutral: '#64748B',
  neutralBg: '#F1F5F9',

  // 阴影系统
  shadowCard: '0 1px 2px rgba(15, 23, 42, 0.04)',
  shadowCardHover:
    '0 8px 24px -6px rgba(15, 23, 42, 0.09), 0 2px 6px -1px rgba(29, 99, 220, 0.06)',
  shadowPopup:
    '0 10px 28px -6px rgba(15, 23, 42, 0.14), 0 4px 12px -2px rgba(15, 23, 42, 0.07)',

  // 登录拓扑画布专属令牌
  heroBg: '#09192C',
  heroSurface: 'rgba(16, 36, 62, 0.72)',
  heroBorder: 'rgba(125, 179, 255, 0.18)',
  heroText: '#F1F6FD',
  heroMuted: '#9CB2CC',
  heroCyan: '#38BDF8',
  heroPrimary: '#4C8DFF',
  heroGrid: 'rgba(148, 184, 232, 0.07)',
} as const

export const dark = {
  // 四层表面阶梯
  bgLayout: '#0B0F15', // Tier 0 Deep Space Canvas
  bgChrome: '#10161F', // Tier 1 Navigation Chrome
  bgContainer: '#141B24', // Tier 1 Surface Card
  bgSubtle: '#0E141C', // Tier 2 Recessed Well
  fillTertiary: '#0E141C', // 兼容别名
  bgHover: '#19222E',
  bgElevated: '#1B2430', // Tier 3 Elevated & Interactive

  // 边框与高光
  border: '#253041',
  borderSecondary: '#1C2533',
  borderHighlight: '#2E3B4E',

  // 四级文字对比度
  text: '#E6EDF7',
  textSecondary: '#94A3B8',
  textTertiary: '#64748B',
  textQuaternary: '#475569',

  // 主品牌衍生色
  primary: '#4C8DFF',
  primaryHover: '#6EA3FF',
  primaryBg: '#13233D',
  primaryBorder: '#1E3A68',

  // 辅助脉冲色 Signal Cyan
  accentCyan: '#22D3EE',
  accentCyanBg: '#0D2830',
  accentCyanBorder: '#154E5E',

  // 月巡检专属色 Monthly Violet
  violet: '#A78BFA',
  violetBg: '#1E1638',
  violetBorder: '#3B2A6E',

  // 高对比语义色
  success: '#34D399',
  successBg: '#0E291E',
  successBorder: '#194D37',
  warning: '#FBBF24',
  warningBg: '#2B1F0E',
  warningBorder: '#573D16',
  error: '#F87171',
  errorBg: '#2D1416',
  errorBorder: '#5C2327',
  neutral: '#94A3B8',
  neutralBg: '#1A2330',

  // 阴影系统
  shadowCard: '0 1px 2px rgba(0, 0, 0, 0.28)',
  shadowCardHover:
    '0 10px 28px -6px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(76, 141, 255, 0.14)',
  shadowPopup:
    '0 12px 32px -6px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.42)',

  // 登录拓扑画布专属令牌
  heroBg: '#070C12',
  heroSurface: 'rgba(16, 24, 38, 0.78)',
  heroBorder: 'rgba(125, 179, 255, 0.14)',
  heroText: '#E6EDF7',
  heroMuted: '#8CA2BE',
  heroCyan: '#22D3EE',
  heroPrimary: '#60A5FA',
  heroGrid: 'rgba(148, 184, 232, 0.05)',
} as const

export const fontFamily =
  '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", ' +
  '"HarmonyOS Sans SC", "Source Han Sans SC", "Noto Sans SC", ' +
  '"Microsoft YaHei", "Hiragino Sans GB", sans-serif'

/** 任务 ID、主机名、IPv4、SHA-256、字节大小、时间戳一律走精密等宽栈 */
export const fontFamilyCode =
  '"JetBrains Mono", "Cascadia Mono", "SF Mono", Consolas, ' +
  '"Noto Sans Mono", "Liberation Mono", monospace'
