/**
 * 把「零 .ant-* 穿透、零硬编码 Hex、低特异性」固化为编译期门禁。
 *
 * 需要定制 antd 外观时，依次走：
 * 1) src/theme/components.ts 的组件级 token；
 * 2) 组件的 variant / classNames / styles 属性；
 * 3) ConfigProvider 的组件级默认 props。
 * 自定义业务容器一律使用 CSS Modules + var(--app-*) 主题令牌。
 */
export default {
  extends: ['stylelint-config-standard'],
  rules: {
    'declaration-no-important': true,
    'color-no-hex': true,
    'selector-disallowed-list': [
      ['/\\.ant-/', '/\\.rc-/'],
      {
        message: '禁止穿透 antd 内部类，请改用 theme/components.ts 的 token 或组件的 styles/classNames',
      },
    ],
    'selector-max-specificity': '0,3,0',

    // 关闭与本项目工程约束无关的格式噪音规则
    'custom-property-pattern': null,
    'selector-class-pattern': null,
    'keyframes-name-pattern': null,
    'custom-property-empty-line-before': null,
    'color-hex-length': null,
    'media-feature-range-notation': null,
    'property-no-deprecated': null,
    // 允许 CSS Modules 的 :global()
    'selector-pseudo-class-no-unknown': [true, { ignorePseudoClasses: ['global'] }],
  },
}
