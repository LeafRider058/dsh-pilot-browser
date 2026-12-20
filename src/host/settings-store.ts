/** Persistent settings store for dsh-pilot-browser under ${DSH_HOME:-~/.dsh}/pilot-browser/settings.json. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  DEFAULT_PILOT_SETTINGS,
  type PilotBrowserSettings,
  type ProfileMode,
  type SearchEngineId,
  type ViewportMode,
} from '../shared/protocol.ts'

const VALID_SEARCH_ENGINES = new Set<SearchEngineId>(['bing', 'google', 'baidu', 'duckduckgo'])
const VALID_VIEWPORT_MODES = new Set<ViewportMode>(['desktop', 'responsive'])
const VALID_PROFILE_MODES = new Set<ProfileMode>(['shared', 'session', 'ephemeral'])

export function defaultSettingsFilePath(): string {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'pilot-browser', 'settings.json')
}

export function defaultProfileRootDir(): string {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'pilot-browser', 'profiles')
}

export function defaultScreenshotsDir(): string {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'pilot-browser', 'screenshots')
}

export function defaultDownloadsDir(): string {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'pilot-browser', 'downloads')
}

export function sanitizeProfileSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)
  return cleaned.length > 0 ? cleaned : 'default'
}

function sanitizeHomepage(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
    const parsed = new URL(withScheme)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
  } catch {
    // fallback below
  }
  return fallback
}

function sanitizeSettings(raw: unknown, base: PilotBrowserSettings = DEFAULT_PILOT_SETTINGS): PilotBrowserSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base }
  const obj = raw as Record<string, unknown>

  const searchEngine =
    typeof obj.searchEngine === 'string' && VALID_SEARCH_ENGINES.has(obj.searchEngine as SearchEngineId)
      ? (obj.searchEngine as SearchEngineId)
      : base.searchEngine

  const viewportMode =
    typeof obj.viewportMode === 'string' && VALID_VIEWPORT_MODES.has(obj.viewportMode as ViewportMode)
      ? (obj.viewportMode as ViewportMode)
      : base.viewportMode

  const profileMode =
    typeof obj.profileMode === 'string' && VALID_PROFILE_MODES.has(obj.profileMode as ProfileMode)
      ? (obj.profileMode as ProfileMode)
      : base.profileMode

  const qualityRaw = typeof obj.screencastQuality === 'number' ? obj.screencastQuality : base.screencastQuality
  const screencastQuality = Number.isFinite(qualityRaw)
    ? Math.max(50, Math.min(95, Math.round(qualityRaw)))
    : base.screencastQuality

  return {
    homepage: obj.homepage !== undefined ? sanitizeHomepage(obj.homepage, base.homepage) : base.homepage,
    searchEngine,
    viewportMode,
    profileMode,
    executablePath: typeof obj.executablePath === 'string' ? obj.executablePath.trim() : base.executablePath,
    proxyServer: typeof obj.proxyServer === 'string' ? obj.proxyServer.trim() : base.proxyServer,
    screencastQuality,
    showVirtualCursor:
      typeof obj.showVirtualCursor === 'boolean' ? obj.showVirtualCursor : base.showVirtualCursor,
    showStatusHud:
      typeof obj.showStatusHud === 'boolean' ? obj.showStatusHud : base.showStatusHud,
    autoRevealSidebar:
      typeof obj.autoRevealSidebar === 'boolean' ? obj.autoRevealSidebar : base.autoRevealSidebar,
    progressiveTools:
      typeof obj.progressiveTools === 'boolean' ? obj.progressiveTools : base.progressiveTools,
  }
}

export class SettingsStore {
  private readonly filePath: string
  private current: PilotBrowserSettings
  private readonly listeners = new Set<(next: PilotBrowserSettings, prev: PilotBrowserSettings) => void>()

  constructor(filePath = defaultSettingsFilePath()) {
    this.filePath = filePath
    this.current = this.loadFromDisk()
  }

  private loadFromDisk(): PilotBrowserSettings {
    try {
      if (!existsSync(this.filePath)) return { ...DEFAULT_PILOT_SETTINGS }
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return sanitizeSettings(raw, DEFAULT_PILOT_SETTINGS)
    } catch {
      return { ...DEFAULT_PILOT_SETTINGS }
    }
  }

  private saveToDisk(settings: PilotBrowserSettings): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
    renameSync(tmp, this.filePath)
  }

  get(): PilotBrowserSettings {
    return this.current
  }

  update(patch: Partial<PilotBrowserSettings>): PilotBrowserSettings {
    const prev = this.current
    const next = sanitizeSettings(patch, prev)
    this.current = next
    this.saveToDisk(next)
    for (const fn of this.listeners) {
      try {
        fn(next, prev)
      } catch {
        // ignore subscriber errors
      }
    }
    return next
  }

  reset(): PilotBrowserSettings {
    return this.update(DEFAULT_PILOT_SETTINGS)
  }

  subscribe(listener: (next: PilotBrowserSettings, prev: PilotBrowserSettings) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
