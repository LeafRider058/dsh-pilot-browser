/** Zero-config local Chromium / Chrome / Edge executable detection. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import type { BrowserDetectResult } from '../shared/protocol.ts'

const INSTALL_CMD = 'npx playwright-core install chromium'

function candidatePaths(): ReadonlyArray<{ path: string; source: 'chrome' | 'edge' | 'chromium' }> {
  const platform = process.platform
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const local = process.env.LOCALAPPDATA || ''
    return [
      { path: join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), source: 'chrome' },
      { path: join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), source: 'chrome' },
      ...(local ? [{ path: join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'), source: 'chrome' as const }] : []),
      { path: join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'edge' },
      { path: join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'edge' },
      ...(local ? [{ path: join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'edge' as const }] : []),
    ]
  }
  if (platform === 'darwin') {
    return [
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', source: 'chrome' },
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', source: 'edge' },
      { path: '/Applications/Chromium.app/Contents/MacOS/Chromium', source: 'chromium' },
    ]
  }
  return [
    { path: '/usr/bin/google-chrome', source: 'chrome' },
    { path: '/usr/bin/google-chrome-stable', source: 'chrome' },
    { path: '/usr/bin/chromium', source: 'chromium' },
    { path: '/usr/bin/chromium-browser', source: 'chromium' },
    { path: '/usr/bin/microsoft-edge', source: 'edge' },
  ]
}

export function detectLocalBrowser(customExecutablePath?: string): BrowserDetectResult {
  const custom = customExecutablePath?.trim()
  if (custom && existsSync(custom)) {
    return { found: true, executablePath: custom, source: 'env', installCommand: INSTALL_CMD }
  }

  const envPath = process.env.DSH_PILOT_BROWSER_EXECUTABLE?.trim()
  if (envPath && existsSync(envPath)) {
    return { found: true, executablePath: envPath, source: 'env', installCommand: INSTALL_CMD }
  }

  for (const candidate of candidatePaths()) {
    if (existsSync(candidate.path)) {
      return {
        found: true,
        executablePath: candidate.path,
        source: candidate.source,
        installCommand: INSTALL_CMD,
      }
    }
  }

  try {
    const pwPath = chromium.executablePath()
    if (pwPath && existsSync(pwPath)) {
      return {
        found: true,
        executablePath: pwPath,
        source: 'playwright-cache',
        installCommand: INSTALL_CMD,
      }
    }
  } catch {
    // No playwright-core cached browser installed yet
  }

  return {
    found: false,
    executablePath: null,
    source: 'none',
    installCommand: INSTALL_CMD,
  }
}
