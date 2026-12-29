import type { CSSProperties, ReactNode } from 'react'
import { ACCENTS, DEFAULT_APPEARANCE, DENSITIES, FONTS, TEXT_SIZES, THEMES, type Appearance } from '../appearance.ts'
import { changeAppearance, resetAppearance, useAppearance } from '../appearanceStore.ts'
import { Link } from '../router.tsx'
import { Steady } from './parts.tsx'

const THEME_WORDS = { auto: 'as the device', dark: 'dark', light: 'light' } as const

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row pick">
      <dt>{label}</dt>
      <dd className="choices">{children}</dd>
    </div>
  )
}

function Choice({ chosen, onChoose, children }: { chosen: boolean; onChoose: () => void; children: ReactNode }) {
  return (
    <button type="button" className="choice" aria-pressed={chosen} onClick={onChoose}>
      {typeof children === 'string' ? <Steady>{children}</Steady> : children}
    </button>
  )
}

/** How VOID looks. Every change shows at once, here and on the other devices. */
export function SettingsView() {
  const appearance = useAppearance()
  const isDefault = (Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]).every((key) => appearance[key] === DEFAULT_APPEARANCE[key])

  return (
    <>
      <section>
        <h2>Colour</h2>
        <dl>
          <Row label="light or dark">
            {THEMES.map((theme) => (
              <Choice key={theme} chosen={appearance.theme === theme} onChoose={() => changeAppearance({ theme })}>
                {THEME_WORDS[theme]}
              </Choice>
            ))}
          </Row>
          <Row label="accent">
            {ACCENTS.map((accent) => (
              <Choice key={accent.id} chosen={appearance.accent === accent.id} onChoose={() => changeAppearance({ accent: accent.id })}>
                <span className="swatch" style={{ '--sw-dark': accent.dark, '--sw-light': accent.light } as CSSProperties} />
                <Steady>{accent.name}</Steady>
              </Choice>
            ))}
          </Row>
        </dl>
      </section>

      <section>
        <h2>Font</h2>
        <ul className="fonts">
          {FONTS.map((font) => (
            <li key={font.id}>
              <button type="button" className="choice font-choice" aria-pressed={appearance.font === font.id} onClick={() => changeAppearance({ font: font.id })}>
                <span className="font-name" style={{ fontFamily: font.stack }}>
                  {font.name}
                </span>
                <span className="font-sample" style={{ fontFamily: font.stack }} aria-hidden="true">
                  Il1 O0 · 14:07 · 23°
                </span>
                <span className="font-note">{font.note}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="dim hint">Articles keep their own reading font. Their text grows with the size chosen below.</p>
      </section>

      <section>
        <h2>Size and density</h2>
        <dl>
          <Row label="text">
            {TEXT_SIZES.map((textSize) => (
              <Choice key={textSize} chosen={appearance.textSize === textSize} onChoose={() => changeAppearance({ textSize })}>
                {textSize}
              </Choice>
            ))}
          </Row>
          <Row label="spacing">
            {DENSITIES.map((density) => (
              <Choice key={density} chosen={appearance.density === density} onChoose={() => changeAppearance({ density })}>
                {density}
              </Choice>
            ))}
          </Row>
        </dl>
      </section>

      <section>
        <h2>More</h2>
        <div className="list-actions settings-more">
          <button type="button" disabled={isDefault} onClick={resetAppearance}>
            back to the original look
          </button>
          <Link to="/status">sync and device status ›</Link>
        </div>
        <p className="dim hint">These choices are kept with your lists and feeds, so every device follows them.</p>
      </section>
    </>
  )
}
