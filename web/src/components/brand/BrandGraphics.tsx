import { useId } from 'react'

export type BrandLogoProps = {
  size?: number
  className?: string
}

/** 深海蓝六边形核心交换节点 + 电光青脉冲拓扑链路品牌标识 */
export function BrandLogo({ size = 32, className }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '')
  const bgId = `brand-bg-${uid}`
  const hexId = `brand-hex-${uid}`
  const cyanId = `brand-cyan-${uid}`

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#0D2240" />
          <stop offset="1" stopColor="#071224" />
        </linearGradient>
        <linearGradient id={hexId} x1="16" y1="12" x2="48" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#60A5FA" />
          <stop offset="1" stopColor="#1D63DC" />
        </linearGradient>
        <linearGradient id={cyanId} x1="18" y1="18" x2="46" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#67E8F9" />
          <stop offset="1" stopColor="#0891B2" />
        </linearGradient>
      </defs>
      <rect
        x="3"
        y="3"
        width="58"
        height="58"
        rx="14"
        fill={`url(#${bgId})`}
        stroke="#224477"
        strokeWidth="2"
      />
      <polygon
        points="32,11 50,21.5 50,42.5 32,53 14,42.5 14,21.5"
        fill="#10284A"
        stroke={`url(#${hexId})`}
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path
        d="M32 18V32M32 32L44 25M32 32L20 25M32 32L44 39M32 32L20 39M32 32V46"
        stroke="#2563EB"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M20 25L32 32L44 25M20 39L32 32L44 39"
        stroke={`url(#${cyanId})`}
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="18" r="2.8" fill="#60A5FA" />
      <circle cx="44" cy="25" r="2.8" fill="#22D3EE" />
      <circle cx="20" cy="25" r="2.8" fill="#22D3EE" />
      <circle cx="44" cy="39" r="2.8" fill="#38BDF8" />
      <circle cx="20" cy="39" r="2.8" fill="#38BDF8" />
      <circle cx="32" cy="46" r="2.8" fill="#60A5FA" />
      <circle cx="32" cy="32" r="5.2" fill="#0A1B33" stroke="#22D3EE" strokeWidth="2.5" />
      <circle cx="32" cy="32" r="2.1" fill="#67E8F9" />
    </svg>
  )
}

export type LoginTopologyIllustrationProps = {
  className?: string
}

/** 登录页左栏网络自动化巡检流水线拓扑矢量插画 */
export function LoginTopologyIllustration({ className }: LoginTopologyIllustrationProps) {
  const uid = useId().replace(/:/g, '')
  const cardGrad = `topo-card-${uid}`
  const lineGrad = `topo-line-${uid}`
  const coreGlow = `topo-glow-${uid}`

  return (
    <svg
      viewBox="0 0 560 236"
      fill="none"
      className={className}
      role="img"
      aria-label="核心网元采集、交叉审计与巡检报告投递拓扑图"
    >
      <defs>
        <linearGradient id={cardGrad} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#132B4C" stopOpacity="0.92" />
          <stop offset="1" stopColor="#0B1B32" stopOpacity="0.96" />
        </linearGradient>
        <linearGradient id={lineGrad} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#38BDF8" stopOpacity="0.35" />
          <stop offset="0.5" stopColor="#22D3EE" stopOpacity="0.95" />
          <stop offset="1" stopColor="#60A5FA" stopOpacity="0.5" />
        </linearGradient>
        <radialGradient id={coreGlow} cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#22D3EE" stopOpacity="0.24" />
          <stop offset="1" stopColor="#22D3EE" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* 中央审计引擎背景光晕 */}
      <circle cx="326" cy="118" r="96" fill={`url(#${coreGlow})`} />

      {/* 拓扑主干连线 */}
      <path
        d="M138 62H184L204 118M138 118H204M138 174H184L204 118"
        stroke={`url(#${lineGrad})`}
        strokeWidth="1.8"
        strokeDasharray="4 4"
      />
      <path d="M294 118H336" stroke={`url(#${lineGrad})`} strokeWidth="2.2" />
      <path
        d="M428 118H450L462 82M428 118H450L462 154"
        stroke={`url(#${lineGrad})`}
        strokeWidth="1.8"
      />

      {/* 左侧三组核心网元集群 */}
      <g>
        <rect
          x="16"
          y="38"
          width="122"
          height="48"
          rx="9"
          fill={`url(#${cardGrad})`}
          stroke="#264B7D"
          strokeWidth="1.2"
        />
        <circle cx="32" cy="55" r="3.5" fill="#34D399" />
        <text x="42" y="59" fill="#E6F0FD" fontSize="11" fontWeight="600" fontFamily="monospace">
          TOC / 5GToB
        </text>
        <text x="28" y="75" fill="#8CA6C6" fontSize="9.5" fontFamily="monospace">
          CE8861 · NE40E
        </text>

        <rect
          x="16"
          y="94"
          width="122"
          height="48"
          rx="9"
          fill={`url(#${cardGrad})`}
          stroke="#264B7D"
          strokeWidth="1.2"
        />
        <circle cx="32" cy="111" r="3.5" fill="#22D3EE" />
        <text x="42" y="115" fill="#E6F0FD" fontSize="11" fontWeight="600" fontFamily="monospace">
          GPRS / SMS
        </text>
        <text x="28" y="131" fill="#8CA6C6" fontSize="9.5" fontFamily="monospace">
          VRP CLI STREAM
        </text>

        <rect
          x="16"
          y="150"
          width="122"
          height="48"
          rx="9"
          fill={`url(#${cardGrad})`}
          stroke="#264B7D"
          strokeWidth="1.2"
        />
        <circle cx="32" cy="167" r="3.5" fill="#A78BFA" />
        <text x="42" y="171" fill="#E6F0FD" fontSize="11" fontWeight="600" fontFamily="monospace">
          NM1~3 / DYN
        </text>
        <text x="28" y="187" fill="#8CA6C6" fontSize="9.5" fontFamily="monospace">
          SHA-256 MANIFEST
        </text>
      </g>

      {/* 节点二：SecureCRT / ZIP 采集汇聚舱 */}
      <g>
        <rect
          x="204"
          y="76"
          width="90"
          height="84"
          rx="12"
          fill={`url(#${cardGrad})`}
          stroke="#2E62A6"
          strokeWidth="1.4"
        />
        <rect x="220" y="92" width="58" height="24" rx="5" fill="#0B182B" stroke="#22D3EE" strokeWidth="1" />
        <text x="230" y="108" fill="#67E8F9" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          &gt;_ VBS
        </text>
        <text x="216" y="134" fill="#E6F0FD" fontSize="10.5" fontWeight="600">
          采集汇聚舱
        </text>
        <text x="216" y="149" fill="#8CA6C6" fontSize="9" fontFamily="monospace">
          ZIP / DIR
        </text>
      </g>

      {/* 节点三：IP + CLI 提示符交叉审计核心引擎 */}
      <g>
        <rect
          x="336"
          y="64"
          width="92"
          height="108"
          rx="14"
          fill="#0E2444"
          stroke="#38BDF8"
          strokeWidth="1.6"
        />
        <polygon
          points="382,80 398,89 398,107 382,116 366,107 366,89"
          fill="#133463"
          stroke="#67E8F9"
          strokeWidth="1.6"
        />
        <circle cx="382" cy="98" r="4" fill="#22D3EE" />
        <text x="348" y="136" fill="#F1F6FD" fontSize="11" fontWeight="600">
          交叉审计引擎
        </text>
        <text x="348" y="151" fill="#67E8F9" fontSize="9" fontFamily="monospace">
          IP × PROMPT
        </text>
        <text x="348" y="163" fill="#8CA6C6" fontSize="8.5" fontFamily="monospace">
          AUDIT READY
        </text>
      </g>

      {/* 右侧两路交付终端：DOCX 归档 + 白名单邮件 */}
      <g>
        <rect
          x="462"
          y="54"
          width="84"
          height="54"
          rx="10"
          fill={`url(#${cardGrad})`}
          stroke="#2E62A6"
          strokeWidth="1.2"
        />
        <text x="474" y="75" fill="#60A5FA" fontSize="10" fontWeight="700" fontFamily="monospace">
          DOCX · ZIP
        </text>
        <text x="474" y="93" fill="#DCE8F8" fontSize="10.5" fontWeight="500">
          报告归档库
        </text>

        <rect
          x="462"
          y="128"
          width="84"
          height="54"
          rx="10"
          fill={`url(#${cardGrad})`}
          stroke="#235E6F"
          strokeWidth="1.2"
        />
        <text x="474" y="149" fill="#34D399" fontSize="10" fontWeight="700" fontFamily="monospace">
          SMTP TLS
        </text>
        <text x="474" y="167" fill="#DCE8F8" fontSize="10.5" fontWeight="500">
          白名单投递
        </text>
      </g>

      {/* 链路脉冲锚点 */}
      <circle cx="204" cy="118" r="3.5" fill="#22D3EE" />
      <circle cx="315" cy="118" r="3.5" fill="#67E8F9" />
      <circle cx="450" cy="118" r="3.2" fill="#38BDF8" />
    </svg>
  )
}

export type WordDocIconProps = {
  size?: number
  monthly?: boolean
  className?: string
}

/** Word (.docx) 巡检报告矢量图标（支持日检钴蓝 / 月检紫罗兰双色调） */
export function WordDocIcon({ size = 28, monthly = false, className }: WordDocIconProps) {
  const sheetFill = monthly ? '#F5F3FF' : '#EFF6FF'
  const sheetStroke = monthly ? '#7C3AED' : '#2563EB'
  const foldFill = monthly ? '#DDD6FE' : '#BFDBFE'
  const badgeFill = monthly ? '#6D28D9' : '#1D63DC'

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M7 3.5H19.5L25.5 9.5V27C25.5 28.1046 24.6046 29 23.5 29H7C5.89543 29 5 28.1046 5 27V5.5C5 4.39543 5.89543 3.5 7 3.5Z"
        fill={sheetFill}
        stroke={sheetStroke}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M19.5 3.5V9.5H25.5"
        fill={foldFill}
        stroke={sheetStroke}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <line x1="9" y1="13.5" x2="21.5" y2="13.5" stroke={sheetStroke} strokeWidth="1.4" strokeLinecap="round" strokeOpacity="0.55" />
      <line x1="9" y1="17" x2="18.5" y2="17" stroke={sheetStroke} strokeWidth="1.4" strokeLinecap="round" strokeOpacity="0.55" />
      <rect x="7.5" y="20" width="17" height="6.5" rx="2" fill={badgeFill} />
      <text
        x="16"
        y="24.7"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="5.6"
        fontWeight="700"
        fontFamily="monospace"
      >
        DOCX
      </text>
    </svg>
  )
}

export type VbsScriptIconProps = {
  size?: number
  className?: string
}

/** SecureCRT (.vbs) 自动化采集脚本矢量图标 */
export function VbsScriptIcon({ size = 28, className }: VbsScriptIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="3.5"
        y="4.5"
        width="25"
        height="23"
        rx="5"
        fill="#0D2238"
        stroke="#0891B2"
        strokeWidth="1.5"
      />
      <path
        d="M8.5 11.5L12 14.5L8.5 17.5"
        stroke="#22D3EE"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line
        x1="14"
        y1="17.5"
        x2="18.5"
        y2="17.5"
        stroke="#67E8F9"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="15.5" y="20" width="10" height="5" rx="1.5" fill="#0891B2" />
      <text
        x="20.5"
        y="23.8"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="4.8"
        fontWeight="700"
        fontFamily="monospace"
      >
        VBS
      </text>
    </svg>
  )
}
