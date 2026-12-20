/** Loads the bundled SKILL.md for registration with DSH ctx.skills. */

import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

function resolveSkillFilePath(): string {
  const fromLib = fileURLToPath(new URL('../skills/dsh-pilot-browser/SKILL.md', import.meta.url))
  if (existsSync(fromLib)) return fromLib
  return fileURLToPath(new URL('../../skills/dsh-pilot-browser/SKILL.md', import.meta.url))
}

export interface ParsedSkillFile {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly content: string
}

export interface DshSkillRegistration {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly source: 'custom'
  readonly path: string
  readonly resourceBase: { readonly kind: 'directory'; readonly path: string }
  readonly content: string
}

export function parseSkillFile(source: string): ParsedSkillFile {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source)
  if (!match) {
    throw new Error('dsh-pilot-browser: SKILL.md is missing YAML frontmatter')
  }
  const fields = new Map<string, string>()
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const val = line.slice(colon + 1).trim()
    fields.set(key, val)
  }
  const name = fields.get('name') ?? ''
  const description = fields.get('description') ?? ''
  if (!name || !description) {
    throw new Error('dsh-pilot-browser: SKILL.md must declare name and description')
  }
  const whenToUse = fields.get('whentouse')
  return {
    name,
    description,
    ...(whenToUse ? { whenToUse } : {}),
    content: match[2].trim(),
  }
}

export function loadPilotBrowserSkill(): DshSkillRegistration {
  const skillFile = resolveSkillFilePath()
  const source = readFileSync(skillFile, 'utf8')
  const parsed = parseSkillFile(source)
  return {
    ...parsed,
    source: 'custom',
    path: skillFile,
    resourceBase: { kind: 'directory', path: dirname(skillFile) },
  }
}
