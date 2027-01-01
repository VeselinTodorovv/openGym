#!/usr/bin/env node
// Generates categorized Markdown release notes for the fork Android release workflow.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const RELEASE_BUMP_RE = /^chore\(release\):\s*bump to\b/i
const FEAT_RE = /^feat(?:\([^)]+\))?!?:\s*/i
const FIX_RE = /^fix(?:\([^)]+\))?!?:\s*/i
const UPSTREAM_MERGE_RE = /^(?:Merge tag ['"]?v\d|chore\(merge\):)/i

/** Parses `%H\x1f%s` lines emitted by `git log` into `{ hash, subject }` objects. */
export function parseCommitLines(raw) {
  if (!raw || typeof raw !== 'string') return []
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const sep = line.indexOf('\x1f')
      if (sep < 0) return null
      const hash = line.slice(0, sep).trim()
      const subject = line.slice(sep + 1).trim()
      return hash && subject ? { hash, subject } : null
    })
    .filter(Boolean)
}

/** Categorizes commits into Features, Fixes, Upstream Sync, and Other, dropping release bumps. */
export function categorizeCommits(commits) {
  const groups = {
    features: [],
    fixes: [],
    upstream: [],
    other: [],
  }
  const seen = new Set()
  for (const c of Array.isArray(commits) ? commits : []) {
    if (!c?.subject || RELEASE_BUMP_RE.test(c.subject)) continue
    const key = c.hash || c.subject
    if (seen.has(key)) continue
    seen.add(key)
    if (UPSTREAM_MERGE_RE.test(c.subject)) groups.upstream.push(c)
    else if (FEAT_RE.test(c.subject)) groups.features.push(c)
    else if (FIX_RE.test(c.subject)) groups.fixes.push(c)
    else groups.other.push(c)
  }
  return groups
}

function formatBytes(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return ''
  const mib = n / (1024 * 1024)
  return `${mib.toFixed(1)} MiB (${n.toLocaleString('en-US')} bytes)`
}

/** Renders full Markdown release notes from categorized commits and optional APK metadata. */
export function formatReleaseNotes({
  tag = '',
  prevTag = '',
  repo = '',
  commits = [],
  apkName = '',
  apkSize = 0,
  apkSha256 = '',
  certSha256 = '',
} = {}) {
  const groups = categorizeCommits(commits)
  const sections = [
    ['Features', groups.features],
    ['Fixes', groups.fixes],
    ['Upstream Sync', groups.upstream],
    ['Other', groups.other],
  ]

  const lines = []
  for (const [title, items] of sections) {
    if (!items.length) continue
    lines.push(`## ${title}`)
    for (const c of items) {
      const short = c.hash ? ` (${c.hash.slice(0, 7)})` : ''
      lines.push(`- ${c.subject}${short}`)
    }
    lines.push('')
  }

  if (!lines.length) {
    lines.push('No user-facing commit changes recorded since the previous release.')
    lines.push('')
  }

  const apkLines = []
  if (apkName) apkLines.push(`- **APK:** \`${apkName}\`${formatBytes(apkSize) ? ` — ${formatBytes(apkSize)}` : ''}`)
  if (apkSha256) apkLines.push(`- **APK SHA-256:** \`${apkSha256}\``)
  if (certSha256) apkLines.push(`- **Cert SHA-256:** \`${certSha256}\``)
  if (apkLines.length) {
    lines.push('## APK & Verification')
    lines.push(...apkLines)
    lines.push('')
  }

  if (repo && prevTag && tag) {
    lines.push(`**Full Changelog:** https://github.com/${repo}/compare/${prevTag}...${tag}`)
    lines.push('')
  }

  return lines.join('\n').trimEnd() + '\n'
}

/** Resolves the previous `v*` tag reachable from `tag^` (or `tag` if HEAD is untagged). */
export function resolvePrevTag(tag) {
  const ref = tag && tag !== 'HEAD' ? `${tag}^` : 'HEAD'
  try {
    return execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', ref], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

function collectCommits(prevTag, tag) {
  const range = prevTag ? `${prevTag}..${tag}` : tag
  const regular = parseCommitLines(
    execFileSync('git', ['log', '--no-merges', '--format=%H%x1f%s', range], { encoding: 'utf8' })
  )
  const merges = parseCommitLines(
    execFileSync('git', ['log', '--merges', '--first-parent', '--format=%H%x1f%s', range], { encoding: 'utf8' })
  ).filter(c => UPSTREAM_MERGE_RE.test(c.subject))
  return [...merges, ...regular]
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) continue
    const key = a.slice(2)
    out[key] = i + 1 < argv.length ? argv[++i] : ''
  }
  return out
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  const tag = args.tag || 'HEAD'
  const prevTag = args['prev-tag'] || resolvePrevTag(tag)
  const commits = collectCommits(prevTag, tag)
  const md = formatReleaseNotes({
    tag,
    prevTag,
    repo: args.repo || '',
    commits,
    apkName: args['apk-name'] || '',
    apkSize: args['apk-size'] ? Number(args['apk-size']) : 0,
    apkSha256: args['apk-sha256'] || '',
    certSha256: args['cert-sha256'] || '',
  })
  if (args.out) writeFileSync(args.out, md, 'utf8')
  else process.stdout.write(md)
}
