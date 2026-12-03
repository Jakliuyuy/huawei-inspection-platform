import { cobalt, cobaltDark, dark, light } from './palette'
import type { ResolvedMode } from './tokens'

/**
 * Antd 6 组件级 Token（Design System 2.0）。
 *
 * 彻底消除全局 .ant-* 穿透与暗色侧栏/触发器底色错位问题。
 * 需要微调组件外观时统一在此维护 Token。
 */
export function buildComponents(mode: ResolvedMode) {
  const isDark = mode === 'dark'
  const c = isDark ? dark : light
  const primary = isDark ? cobaltDark.base : cobalt[6]

  return {
    Layout: {
      siderBg: c.bgChrome,
      lightSiderBg: c.bgChrome,
      headerBg: c.bgChrome,
      bodyBg: c.bgLayout,
      triggerBg: c.bgChrome,
      lightTriggerBg: c.bgChrome,
      triggerColor: c.textSecondary,
      lightTriggerColor: c.textSecondary,
      headerHeight: 56,
      headerPadding: '0 20px',
    },
    Card: {
      borderRadiusLG: 10,
      headerHeight: 46,
      headerHeightSM: 40,
      headerFontSize: 14,
      headerFontSizeSM: 13,
      headerBg: 'transparent',
      bodyPadding: 18,
      bodyPaddingSM: 14,
      paddingLG: 18,
      boxShadowTertiary: 'none',
    },
    Table: {
      headerBg: c.bgSubtle,
      headerColor: c.textSecondary,
      headerSplitColor: 'transparent',
      headerBorderRadius: 8,
      cellPaddingBlock: 11,
      cellPaddingInline: 14,
      cellPaddingBlockSM: 8,
      cellPaddingInlineSM: 10,
      rowHoverBg: c.bgHover,
      rowSelectedBg: c.primaryBg,
      rowSelectedHoverBg: isDark ? '#172C4D' : cobalt[2],
      borderColor: c.borderSecondary,
      footerBg: 'transparent',
    },
    Menu: {
      itemHeight: 38,
      itemMarginInline: 8,
      itemMarginBlock: 3,
      itemBorderRadius: 8,
      itemBg: 'transparent',
      itemColor: c.textSecondary,
      itemSelectedBg: c.primaryBg,
      itemSelectedColor: primary,
      itemHoverBg: c.bgHover,
      itemHoverColor: c.text,
      groupTitleColor: c.textTertiary,
      groupTitleFontSize: 11,
      activeBarWidth: 0,
      activeBarBorderWidth: 0,
      iconSize: 16,
      collapsedIconSize: 17,
      subMenuItemBg: 'transparent',
    },
    Statistic: {
      contentFontSize: 24,
      titleFontSize: 13,
    },
    Tag: {
      defaultBg: c.neutralBg,
      defaultColor: c.textSecondary,
      borderRadiusSM: 6,
      lineHeightSM: 1.6,
    },
    Segmented: {
      itemSelectedBg: isDark ? c.bgElevated : '#FFFFFF',
      itemSelectedColor: c.text,
      itemColor: c.textSecondary,
      itemHoverColor: c.text,
      itemHoverBg: isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(15, 23, 42, 0.04)',
      trackBg: isDark ? c.bgSubtle : '#E6ECF5',
      trackPadding: 3,
      borderRadius: 8,
      borderRadiusSM: 6,
    },
    Progress: {
      defaultColor: primary,
      remainingColor: isDark ? c.border : '#E2E8F0',
      circleTextColor: c.text,
    },
    Descriptions: {
      labelBg: c.bgSubtle,
      itemPaddingBottom: 10,
      colonMarginRight: 8,
      titleMarginBottom: 12,
    },
    Modal: {
      headerBg: 'transparent',
      contentBg: c.bgElevated,
      footerBg: 'transparent',
      titleFontSize: 16,
      borderRadiusLG: 12,
    },
    Drawer: {
      colorBgElevated: c.bgContainer,
      paddingLG: 20,
    },
    Tabs: {
      horizontalItemPadding: '10px 0',
      horizontalItemGutter: 24,
      titleFontSize: 14,
      cardBg: c.bgSubtle,
      inkBarColor: primary,
      itemSelectedColor: primary,
      itemHoverColor: primary,
    },
    Alert: {
      withDescriptionPadding: '12px 16px',
      defaultPadding: '9px 14px',
      borderRadiusLG: 8,
    },
    List: {
      itemPadding: '10px 14px',
      itemPaddingSM: '7px 10px',
    },
    Steps: {
      titleLineHeight: 22,
      iconSize: 28,
      iconFontSize: 13,
      descriptionMaxWidth: 220,
    },
    Breadcrumb: {
      itemColor: c.textTertiary,
      linkColor: c.textSecondary,
      linkHoverColor: primary,
      lastItemColor: c.text,
      separatorColor: c.textQuaternary,
      separatorMargin: 8,
    },
    Button: {
      paddingInline: 14,
      defaultShadow: 'none',
      primaryShadow: 'none',
      dangerShadow: 'none',
      fontWeight: 500,
      defaultBg: c.bgContainer,
      defaultBorderColor: c.border,
    },
    Input: {
      paddingBlock: 5,
      activeBorderColor: primary,
      hoverBorderColor: primary,
      activeShadow: isDark
        ? '0 0 0 2px rgba(76, 141, 255, 0.22)'
        : '0 0 0 2px rgba(29, 99, 220, 0.14)',
    },
    Select: {
      optionSelectedBg: c.primaryBg,
      optionSelectedColor: primary,
      optionActiveBg: c.bgHover,
    },
    DatePicker: {
      cellActiveWithRangeBg: c.primaryBg,
      activeBorderColor: primary,
      hoverBorderColor: primary,
    },
    Tooltip: {
      borderRadius: 6,
    },
  }
}
