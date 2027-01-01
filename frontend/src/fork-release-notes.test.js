import { describe, expect, it } from 'vitest'
import { parseCommitLines, categorizeCommits, formatReleaseNotes } from '../../scripts/ci/fork-release-notes.mjs'

describe('fork-release-notes', () => {
  it('parses %H\\x1f%s commit lines and ignores blanks/malformed rows', () => {
    const raw = [
      'aaa1111111\x1ffeat(blocks): add recap card',
      '',
      'malformed line',
      'bbb2222222\x1ffix(gyms): prevent duplicate swap',
    ].join('\n')
    expect(parseCommitLines(raw)).toEqual([
      { hash: 'aaa1111111', subject: 'feat(blocks): add recap card' },
      { hash: 'bbb2222222', subject: 'fix(gyms): prevent duplicate swap' },
    ])
  })

  it('categorizes Conventional Commits, upstream merges, drops release bumps, and omits empty sections', () => {
    const commits = [
      { hash: '1111111', subject: 'chore(release): bump to 1.4.7.6' },
      { hash: '2222222', subject: 'feat(blocks): add BW pace guardrail' },
      { hash: '3333333', subject: 'fix: handle sparse weigh-ins' },
      { hash: '4444444', subject: "Merge tag 'v1.4.8' into chore/merge-1.4.8" },
      { hash: '5555555', subject: 'docs: update notes' },
    ]
    const groups = categorizeCommits(commits)
    expect(groups.features.map(c => c.hash)).toEqual(['2222222'])
    expect(groups.fixes.map(c => c.hash)).toEqual(['3333333'])
    expect(groups.upstream.map(c => c.hash)).toEqual(['4444444'])
    expect(groups.other.map(c => c.hash)).toEqual(['5555555'])

    const md = formatReleaseNotes({
      tag: 'v1.4.7.6',
      prevTag: 'v1.4.7.5',
      repo: 'VeselinTodorovv/openGym',
      commits,
      apkName: 'openGym-1.4.7.6.apk',
      apkSize: 10485760,
      apkSha256: 'abc123',
      certSha256: 'def456',
    })
    expect(md).toContain('## Features\n- feat(blocks): add BW pace guardrail (2222222)')
    expect(md).toContain('## Fixes\n- fix: handle sparse weigh-ins (3333333)')
    expect(md).toContain('## Upstream Sync\n- Merge tag \'v1.4.8\' into chore/merge-1.4.8 (4444444)')
    expect(md).toContain('## Other\n- docs: update notes (5555555)')
    expect(md).not.toContain('bump to 1.4.7.6')
    expect(md).toContain('10.0 MiB (10,485,760 bytes)')
    expect(md).toContain('https://github.com/VeselinTodorovv/openGym/compare/v1.4.7.5...v1.4.7.6')

    // Empty categories are omitted cleanly
    const onlyFeat = formatReleaseNotes({
      tag: 'v1.4.7.6',
      prevTag: 'v1.4.7.5',
      commits: [{ hash: '2222222', subject: 'feat: single feature' }],
    })
    expect(onlyFeat).toContain('## Features')
    expect(onlyFeat).not.toContain('## Fixes')
    expect(onlyFeat).not.toContain('## Upstream Sync')
    expect(onlyFeat).not.toContain('## Other')
  })
})
