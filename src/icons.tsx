/**
 * Pixel icons, drawn in 2-unit squares on a 24-unit grid: twelve squares across. They are shown at 18px
 * beside text and 36px where one stands alone; 36px puts every square on whole pixels.
 *
 * The shapes are Pixelarticons by Gerrit Halfmann (MIT licence), taken as packaged by icons-d2
 * (https://icons.d2studio.dev). The notice that goes with them is in public/third-party-notices.txt.
 * The set has no rain, so `rain` is drawn here in the same manner, from the set's own cloud.
 */
const PATHS = {
  home: 'M4 20h16v2H4zm16-10h2v10h-2zM2 10h2v10H2zm2-2h2v2H4zm2-2h2v2H6zm2-2h2v2H8zm2-2h4v2h-4zm4 2h2v2h-2zm2 2h2v2h-2zm2 2h2v2h-2zM8 14h2v6H8zm2-2h4v2h-4zm4 2h2v6h-2z',
  rss: 'M4 10h6v2H4zm8 4h2v6h-2zm6 0h2v6h-2zM4 16h4v4H4zm12-6h2v4h-2zm-2-2h2v2h-2zM4 4h6v2H4zm6 2h4v2h-4zm0 6h2v2h-2z',
  'list-box':
    'M4 2h16v2H4zm2 5h2v2H6zm4 0h8v2h-8zm-4 4h2v2H6zm4 0h8v2h-8zm-4 4h2v2H6zm4 0h8v2h-8zm-6 5h16v2H4zM2 4h2v16H2zm18 0h2v16h-2z',

  sun: 'M13 22h-2v-3h2zm-6-3H5v-2h2zm12 0h-2v-2h2zm-4-2H9v-2h6zm-6-2H7V9h2zm8 0h-2V9h2zM5 13H2v-2h3zm17 0h-3v-2h3zm-7-4H9V7h6zM7 7H5V5h2zm12 0h-2V5h2zm-6-2h-2V2h2z',
  moon: 'M18 22H8v-2h10zM8 20H6v-2h2zm12 0h-2v-2h2zM6 18H4v-2h2zm16 0h-2v-4h-2v-2h2v-2h2zM4 16H2V6h2zm14 0h-6v-2h6zm-6-2h-2v-2h2zm-2-2H8V6h2zM6 6H4V4h2zm8-2h-2v2h-2V4H6V2h8z',
  cloud: [
    'M22 10h-4v2h4zm2 2h-2v6h2zm-2 6H2v2h20zM2 12H0v6h2zm2-2H2v2h2zm4-2H4v2h4zm8-4h-6v2h6zm-6 2H8v2h2zm0 4H8v2h2zm8-4h-2v2h2z',
    'M20 8h-2v4h2zm-2 4h-2v2h2z',
  ],
  'cloud-sun':
    'M14 22H4v-2h10zM4 20H2v-4h2zm12 0h-2v-4h2zm-6-2H8v-2h2zm-2-2H4v-2h4zm6 0h-2v-2h2zm-2-2H8v-2h4zm12-1h-4v-2h4zm-6-1h-2v-2h2zM8 10H6V8h2zm8 0h-2V8h2zm-2-2H8V6h6zM6 6H4V4h2zm14 0h-2V4h2zM4 4H2V2h2zm9 0h-2V0h2zm9 0h-2V2h2z',
  'cloud-moon':
    'M14 22H4v-2h10zM4 20H2v-4h2zm12 0h-2v-4h2zm-6-2H8v-2h2zm-2-2H4v-2h4zm6 0h-2v-2h2zm6 0h-2v-2h2zm-8-2H8v-2h4zm10 0h-2v-4h-2V8h2V6h2zm-4-2h-4v-2h4zM8 10H6V6h2zm6 0h-2V6h2zm-4-4H8V4h2zm8-2h-2v2h-2V4h-4V2h8z',
  rain: 'M10 2h6v2h-6zM8 4h2v2H8zm8 0h2v2h-2zM4 6h4v2H4zm14 0h2v2h-2zM2 8h2v2H2zm6 0h2v2H8zm10 0h4v2h-4zM0 10h2v4H0zm16 0h2v2h-2zm6 0h2v4h-2zM2 14h20v2H2zm4 4h2v2H6zm-2 2h2v2H4zm8-2h2v2h-2zm-2 2h2v2h-2zm8-2h2v2h-2zm-2 2h2v2h-2z',
  snowflake:
    'M13 24h-2v-2h2zm-2-2H9v-2H7v2H2v-5h2v3h3v-2h2v-2h2zm4-4h2v2h-2v2h-2v-6h2zm7 4h-5v-2h3v-3h2zM4 15H2v-2h6v2H6v2H4zm18 0h-2v2h-2v-2h-2v-2h6zM2 13H0v-2h2zm22 0h-2v-2h2zM6 9h2v2H2V9h2V7h2zm14 0h2v2h-6V9h2V7h2zm-9-1H9V6H7V4h2V2h2zm4-4h2V2h5v5h-2V4h-3v2h-2v2h-2V2h2zM7 4H4v3H2V2h5zm6-2h-2V0h2z',
  zap: 'M4 13h8v6h2v2h-2v2h-2v-8H2v-4h2zm12 6h-2v-2h2zm2-2h-2v-2h2zm2-2h-2v-2h2zm-6-6h8v4h-2v-2h-8V5h-2V3h2V1h2zm-8 2H4V9h2zm2-2H6V7h2zm2-2H8V5h2z',
  waves:
    'M2 18h4v-2H2zm0-6h4v-2H2zm0-6h4V4H2zm4 14h4v-2H6zm0-6h4v-2H6zm0-6h4V6H6zm4 10h4v-2h-4zm0-6h4v-2h-4zm0-6h4V4h-4zm4 14h4v-2h-4zm0-6h4v-2h-4zm0-6h4V6h-4zm4 10h4v-2h-4zm0-6h4v-2h-4zm0-6h4V4h-4z',

  checkbox: 'M4 2h16v2H4zm0 18h16v2H4zM2 4h2v16H2zm18 0h2v16h-2z',
  'checkbox-on': 'M4 2h16v2H4zm0 18h16v2H4zM2 4h2v16H2zm18 0h2v16h-2zM7 12h2v2H7zm2 2h2v2H9zm2-2h2v2h-2zm2-2h2v2h-2zm2-2h2v2h-2z',
  plus: 'M13 11h7v2h-7v7h-2v-7H4v-2h7V4h2z',

  bookmark: 'M6 2h12v2H6zM4 4h2v18H4zm14 0h2v18h-2zm-2 16h2v2h-2zm-2-2h2v2h-2zm-8 2h2v2H6zm2-2h2v2H8zm2-2h4v2h-4z',
  'external-link': ['M11 5H5v2h6zM5 7H3v12h2zm12 12H5v2h12zm2-6h-2v6h2zm-8 0H9v2h2zm2-2h-2v2h2zm2-2h-2v2h2zm2-2h-2v2h2zm2-2h-2v2h2zm2-2h-2v8h2z', 'M21 3h-8v2h8z'],
  'arrow-left': ['M20 11v2H4v-2zM8 13v2H6v-2zm2 2v2H8v-2zm2 2v2h-2v-2zm-4-6V9H6v2z', 'M10 15V7H8v8zm2 2V5h-2v12z'],
  sliders: 'M8 14H7v6H5v-6H2v-2h6zm5 6h-2V10h2zm9-2h-3v2h-2v-2h-1v-2h6zm-3-4h-2V4h2zM7 10H5V4h2zm6-4h2v2H9V6h2V4h2z',
} satisfies Record<string, string | string[]>

export type IconName = keyof typeof PATHS

type IconProps = {
  name: IconName
  /** In CSS pixels. Multiples of 12 keep every square of the drawing on whole pixels. */
  size?: number
  /** Said aloud in place of the picture. Left out where words beside the icon already say it. */
  label?: string
  className?: string
}

export function Icon({ name, size = 18, label, className }: IconProps) {
  const drawn: string | string[] = PATHS[name]
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      focusable="false"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {typeof drawn === 'string' ? <path d={drawn} /> : drawn.map((d) => <path key={d} d={d} />)}
    </svg>
  )
}
