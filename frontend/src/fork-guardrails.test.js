// Fork static guardrails (0 upstream diff): catches regressions in fork-owned JSX files
// and ExConfig's sticky footer before they reach Android or production builds.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const FORK_JSX_FILES = [
  'src/components/BlocksCard.jsx',
  'src/components/BlocksSheet.jsx',
  'src/components/BlockTargetsHitRow.jsx',
  'src/components/GymPill.jsx',
  'src/components/GymSwapsSheet.jsx',
  'src/components/SaveGymSwapsSheet.jsx',
  'src/components/RptNextPreview.jsx',
  'src/components/SettingGroup.jsx',
  'src/components/TodayGymPreview.jsx',
]

const css = readFileSync(resolve(ROOT, 'src/index.css'), 'utf8')
const definedVars = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map(m => m[1]))
const BANNED_VARS = ['--dim', '--line', '--amber']

describe('fork static guardrails', () => {
  it('requires tap-host on any fork card wrapper using <CardHead open=...>', () => {
    for (const rel of FORK_JSX_FILES) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      if (!/<CardHead\b[\s\S]*?\bopen\s*=/.test(src)) continue
      expect(src, `${rel} uses <CardHead open=...> without tap-host`).toMatch(/className="[^"]*\bcard\b[^"]*\btap-host\b[^"]*"/)
    }
  })

  it('uses only CSS variables defined in index.css and explicitly bans --dim, --line, --amber', () => {
    for (const rel of FORK_JSX_FILES) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      const used = [...new Set([...src.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)].map(m => m[1]))]
      for (const bad of BANNED_VARS) {
        expect(used, `${rel} references banned token ${bad}`).not.toContain(bad)
      }
      const missing = used.filter(v => !definedVars.has(v))
      expect(missing, `${rel} references undefined CSS tokens: ${missing.join(', ')}`).toEqual([])
    }
  })

  it('requires zIndex >= 3 on every .mk-foot in fork JSX files and ExConfig in sheets.jsx', () => {
    const checkMkFoot = (src, label) => {
      const matches = [...src.matchAll(/className="[^"]*\bmk-foot\b[^"]*"[^>]*>/g)]
      for (const m of matches) {
        const z = m[0].match(/zIndex\s*:\s*(\d+)/)
        expect(z && Number(z[1]) >= 3, `${label} .mk-foot missing zIndex >= 3: ${m[0]}`).toBe(true)
      }
    }
    for (const rel of FORK_JSX_FILES) {
      checkMkFoot(readFileSync(resolve(ROOT, rel), 'utf8'), rel)
    }
    const sheets = readFileSync(resolve(ROOT, 'src/sheets.jsx'), 'utf8')
    const exConfigStart = sheets.indexOf('function ExConfig(')
    const exConfigEnd = sheets.indexOf('export const exConfigSheet', exConfigStart)
    const exConfigSrc = sheets.slice(exConfigStart, exConfigEnd)
    const exFoot = exConfigSrc.match(/className="[^"]*\bmk-foot\b[^"]*"[^>]*>/)
    expect(exFoot, 'ExConfig .mk-foot not found').toBeTruthy()
    checkMkFoot(exFoot[0], 'sheets.jsx#ExConfig')
  })

  it('forbids direct imports of seasonal theme chunks in fork files (pure lib/seasonal.js allowed)', () => {
    const directSeasonalRe = /from\s+['"][^'"]*\/seasonal\/(?!.*\.test\.)[^'"]+['"]|import\(\s*['"][^'"]*\/seasonal\/[^'"]+['"]/
    for (const rel of FORK_JSX_FILES) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(src, `${rel} directly imports a seasonal theme chunk`).not.toMatch(directSeasonalRe)
    }
  })
})
