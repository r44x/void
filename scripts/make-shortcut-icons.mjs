// Draws the pictures for the installed app's long-press shortcuts: one of the app's own icons
// (src/icons.tsx) in amber on near-black, as a PNG. The drawing fills only the middle half,
// so a launcher that cuts its icons round or squircle never clips it.
import { readFileSync } from 'node:fs'
import sharp from 'sharp'

const BG = '#0b0b0c'
const INK = '#f2b84b'
const SIZE = 192

/** The shortcut's file name, and the icon of ours that it shows. */
const SHORTCUTS = { add: 'plus', lists: 'lists', weather: 'cloud-sun', feeds: 'feeds' }

const source = readFileSync(new URL('../src/icons.tsx', import.meta.url), 'utf8')

/** One drawing from icons.tsx, turned from JSX back into plain SVG. */
function drawing(name) {
  const key = /^[a-z]+$/.test(name) ? name : `'${name}'`
  const found = new RegExp(`^  ${key}: \\(\\n    <>\\n([\\s\\S]*?)\\n    </>\\n  \\),`, 'm').exec(source)
  if (!found) throw new Error(`no drawing called ${name} in src/icons.tsx`)
  return found[1]
    .replace(/\b(fillRule|clipRule|strokeLinejoin|strokeLinecap|strokeWidth)=/g, (_, attr) => `${attr.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}=`)
    .replaceAll('currentColor', INK)
}

for (const [file, icon] of Object.entries(SHORTCUTS)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="-12 -12 48 48"><rect x="-12" y="-12" width="48" height="48" fill="${BG}"/>${drawing(icon)}</svg>`
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(new URL(`../public/shortcut-${file}.png`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  console.log('wrote', `shortcut-${file}.png`)
}
