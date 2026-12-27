/** Dedicated DSH Settings section for dsh-pilot-browser. */

import { useCallback, useEffect, useState, type ReactNode, type SyntheticEvent } from 'react'
import {
  COOKIES_PATH,
  DEFAULT_PILOT_SETTINGS,
  DOCTOR_PATH,
  INSTALL_BROWSER_PATH,
  PROFILES_PATH,
  SETTINGS_PATH,
  type ActionSpeedMode,
  type BrowserDetectResult,
  type BrowserInstallState,
  type CookieDomainSummary,
  type DoctorReport,
  type PilotBrowserSettings,
  type ProfileMode,
  type ScreencastFormat,
  type ScreenshotFormat,
  type SearchEngineId,
  type ViewportMode,
} from '../../shared/protocol.ts'

interface CookiesApiResponse {
  readonly profileMode: ProfileMode
  readonly profileDir: string
  readonly domains: readonly CookieDomainSummary[]
  readonly cleared?: number
  readonly error?: string
}
import { ensureStyles } from '../styles.ts'
import { resolveHttpUrl } from '../transport-url.ts'

interface SettingsApiResponse {
  readonly settings: PilotBrowserSettings
  readonly browser: BrowserDetectResult
  readonly install: BrowserInstallState
  readonly error?: string
}

export function PilotBrowserSettingsSection(): ReactNode {
  ensureStyles()
  const [settings, setSettings] = useState<PilotBrowserSettings>(DEFAULT_PILOT_SETTINGS)
  const [browser, setBrowser] = useState<BrowserDetectResult | null>(null)
  const [install, setInstall] = useState<BrowserInstallState | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ readonly kind: 'ok' | 'err'; readonly text: string } | null>(null)
  const [cookieInfo, setCookieInfo] = useState<CookiesApiResponse | null>(null)
  const [cookieBusy, setCookieBusy] = useState(false)
  const [doctor, setDoctor] = useState<DoctorReport | null>(null)
  const [doctorBusy, setDoctorBusy] = useState(false)
  const [namedProfiles, setNamedProfiles] = useState<readonly string[]>(['default'])

  const runDoctor = async (): Promise<void> => {
    setDoctorBusy(true)
    try {
      const res = await fetch(resolveHttpUrl(DOCTOR_PATH), { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json().catch(() => null)) as DoctorReport | null
      if (data) setDoctor(data)
    } catch (err) {
      setNotice({ kind: 'err', text: `体检失败：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setDoctorBusy(false)
    }
  }

  const loadCookies = useCallback(async () => {
    setCookieBusy(true)
    try {
      const res = await fetch(resolveHttpUrl(COOKIES_PATH), { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json().catch(() => null)) as CookiesApiResponse | null
      if (data && Array.isArray(data.domains)) {
        setCookieInfo(data)
      }
    } catch {
      // ignore cookie load errors in offline/initial state
    } finally {
      setCookieBusy(false)
    }
  }, [])

  const handleClearCookies = async (domain?: string): Promise<void> => {
    setCookieBusy(true)
    setNotice(null)
    try {
      const res = await fetch(resolveHttpUrl(COOKIES_PATH), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(domain ? { domain } : { all: true }),
      })
      const data = (await res.json().catch(() => null)) as CookiesApiResponse | null
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      setCookieInfo((prev) => ({
        profileMode: prev?.profileMode ?? settings.profileMode,
        profileDir: prev?.profileDir ?? '',
        domains: data?.domains ?? [],
      }))
      setNotice({
        kind: 'ok',
        text: domain ? `已清理 ${domain} 的登录态 (${data?.cleared ?? 0} 条)` : `已清理全部 Cookie (${data?.cleared ?? 0} 条)`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNotice({ kind: 'err', text: `清理 Cookie 失败：${msg}` })
    } finally {
      setCookieBusy(false)
    }
  }

  const loadSettings = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(resolveHttpUrl(SETTINGS_PATH), { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json().catch(() => null)) as SettingsApiResponse | null
      if (data?.settings && typeof data.settings === 'object') {
        setSettings({ ...DEFAULT_PILOT_SETTINGS, ...data.settings })
      }
      if (data?.browser) setBrowser(data.browser)
      if (data?.install) setInstall(data.install)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNotice({ kind: 'err', text: `读取设置失败：${msg}` })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSettings()
    void loadCookies()
    void fetch(resolveHttpUrl(PROFILES_PATH), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { profiles?: string[] } | null) => {
        if (d && Array.isArray(d.profiles) && d.profiles.length > 0) setNamedProfiles(d.profiles)
      })
      .catch(() => undefined)
  }, [loadSettings, loadCookies])

  useEffect(() => {
    if (install?.status !== 'installing') return
    const timer = setInterval(() => {
      void fetch(resolveHttpUrl(INSTALL_BROWSER_PATH), { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { install?: BrowserInstallState; browser?: BrowserDetectResult } | null) => {
          if (!data) return
          if (data.install) setInstall(data.install)
          if (data.browser) setBrowser(data.browser)
        })
        .catch(() => undefined)
    }, 600)
    return () => clearInterval(timer)
  }, [install?.status])

  const handleSave = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault()
    setSaving(true)
    setNotice(null)
    try {
      const res = await fetch(resolveHttpUrl(SETTINGS_PATH), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settings),
      })
      const data = (await res.json().catch(() => null)) as SettingsApiResponse | null
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      if (data?.settings && typeof data.settings === 'object') {
        setSettings({ ...DEFAULT_PILOT_SETTINGS, ...data.settings })
      }
      if (data?.browser) setBrowser(data.browser)
      if (data?.install) setInstall(data.install)
      setNotice({ kind: 'ok', text: '设置已保存并立即生效' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNotice({ kind: 'err', text: `保存失败：${msg}` })
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async (): Promise<void> => {
    setSaving(true)
    setNotice(null)
    try {
      const res = await fetch(resolveHttpUrl(SETTINGS_PATH), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reset: true }),
      })
      const data = (await res.json().catch(() => null)) as SettingsApiResponse | null
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      if (data?.settings && typeof data.settings === 'object') {
        setSettings({ ...DEFAULT_PILOT_SETTINGS, ...data.settings })
      }
      if (data?.browser) setBrowser(data.browser)
      if (data?.install) setInstall(data.install)
      setNotice({ kind: 'ok', text: '已恢复默认设置' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNotice({ kind: 'err', text: `重置失败：${msg}` })
    } finally {
      setSaving(false)
    }
  }

  const handleInstallChromium = async (): Promise<void> => {
    setNotice(null)
    try {
      const res = await fetch(resolveHttpUrl(INSTALL_BROWSER_PATH), { method: 'POST' })
      const data = (await res.json().catch(() => null)) as { install?: BrowserInstallState; browser?: BrowserDetectResult } | null
      if (data?.install) setInstall(data.install)
      if (data?.browser) setBrowser(data.browser)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNotice({ kind: 'err', text: `触发下载失败：${msg}` })
    }
  }

  return (
    <form className="dpb-settings-root" onSubmit={handleSave}>
      <div className="dpb-settings-header">
        <h3 className="dpb-settings-title">Pilot Browser</h3>
        <p className="dpb-settings-subtitle">配置侧边浏览器默认首页、内核路径、画质与 AI 交互行为</p>
      </div>

      <div className="dpb-settings-card">
        <div className="dpb-settings-row">
          <div className="dpb-settings-label-col">
            <span className="dpb-settings-label">浏览器内核状态</span>
            <span className="dpb-settings-desc">
              {loading
                ? '正在检测…'
                : browser?.found
                  ? `已就绪 (${browser.source}): ${browser.executablePath}`
                  : '未检测到可用 Chrome / Edge / Chromium'}
            </span>
          </div>
          {!loading && browser && !browser.found && (
            <button
              type="button"
              className="dpb-settings-btn"
              disabled={install?.status === 'installing'}
              onClick={() => void handleInstallChromium()}
            >
              {install?.status === 'installing' ? `下载中 ${install.percent}%` : '一键下载 Chromium'}
            </button>
          )}
        </div>
      </div>

      <div className="dpb-settings-card">
        <label className="dpb-settings-field">
          <span className="dpb-settings-label">默认主页</span>
          <input
            className="dpb-settings-input"
            value={settings.homepage}
            placeholder="https://www.bing.com（留空则打开空白页）"
            onChange={(e) => {
              const homepage = e.currentTarget.value
              setSettings((s) => ({ ...s, homepage }))
            }}
          />
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">默认搜索引擎</span>
          <select
            className="dpb-settings-input"
            value={settings.searchEngine}
            onChange={(e) => {
              const searchEngine = e.currentTarget.value as SearchEngineId
              setSettings((s) => ({ ...s, searchEngine }))
            }}
          >
            <option value="bing">Bing（必应）</option>
            <option value="google">Google</option>
            <option value="baidu">百度</option>
            <option value="duckduckgo">DuckDuckGo</option>
          </select>
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">默认视口适配模式</span>
          <select
            className="dpb-settings-input"
            value={settings.viewportMode}
            onChange={(e) => {
              const viewportMode = e.currentTarget.value as ViewportMode
              setSettings((s) => ({ ...s, viewportMode }))
            }}
          >
            <option value="desktop">桌面缩放适配（推荐，小窗口完整显示桌面网页）</option>
            <option value="responsive">1:1 响应式视口（跟随侧边栏实际像素）</option>
            <option value="mobile">手机预设（390 × 844）</option>
            <option value="tablet">平板预设（820 × 1180）</option>
          </select>
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">画面串流编码格式</span>
          <select
            className="dpb-settings-input"
            value={settings.screencastFormat}
            onChange={(e) => {
              const screencastFormat = e.currentTarget.value as ScreencastFormat
              setSettings((s) => ({ ...s, screencastFormat }))
            }}
          >
            <option value="webp">WebP（推荐，小字更清晰且体积更小）</option>
            <option value="jpeg">JPEG（兼容优先）</option>
          </select>
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">AI 操作速度模式</span>
          <select
            className="dpb-settings-input"
            value={settings.actionSpeed}
            onChange={(e) => {
              const actionSpeed = e.currentTarget.value as ActionSpeedMode
              setSettings((s) => ({ ...s, actionSpeed }))
            }}
          >
            <option value="fast">极速丝滑（推荐，更低延迟、Agent 响应更快）</option>
            <option value="smooth">演示动画（较慢光标轨迹，适合录屏观察）</option>
          </select>
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">空闲自动休眠分钟数（0 = 不休眠）</span>
          <input
            type="number"
            min={0}
            max={240}
            className="dpb-settings-input"
            value={settings.idleSleepMinutes}
            onChange={(e) => {
              const idleSleepMinutes = Number(e.currentTarget.value)
              setSettings((s) => ({ ...s, idleSleepMinutes }))
            }}
          />
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">附着已有浏览器 CDP 地址（可选，仅本机回环）</span>
          <input
            className="dpb-settings-input"
            value={settings.cdpEndpoint}
            placeholder="例如 http://127.0.0.1:9222（留空则使用内置管理内核）"
            onChange={(e) => {
              const cdpEndpoint = e.currentTarget.value
              setSettings((s) => ({ ...s, cdpEndpoint }))
            }}
          />
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">登录态与 Profile 持久化模式</span>
          <select
            className="dpb-settings-input"
            value={settings.profileMode}
            onChange={(e) => {
              const profileMode = e.currentTarget.value as ProfileMode
              setSettings((s) => ({ ...s, profileMode }))
            }}
          >
            <option value="shared">共享持久化（推荐，重启 DSH 与跨对话保留登录态）</option>
            <option value="session">按对话隔离持久化（每个对话独立登录态）</option>
            <option value="ephemeral">无痕临时模式（关闭即清空 Cookie 与缓存）</option>
          </select>
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">自定义浏览器可执行文件路径（可选）</span>
          <input
            className="dpb-settings-input"
            value={settings.executablePath}
            placeholder="留空则自动探测本机 Chrome / Edge / Chromium"
            onChange={(e) => {
              const executablePath = e.currentTarget.value
              setSettings((s) => ({ ...s, executablePath }))
            }}
          />
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">代理服务器（可选）</span>
          <input
            className="dpb-settings-input"
            value={settings.proxyServer}
            placeholder="例如 http://127.0.0.1:7890"
            onChange={(e) => {
              const proxyServer = e.currentTarget.value
              setSettings((s) => ({ ...s, proxyServer }))
            }}
          />
        </label>

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">默认截图格式</span>
          <select
            className="dpb-settings-input"
            value={settings.screenshotFormat}
            onChange={(e) => {
              const screenshotFormat = e.currentTarget.value as ScreenshotFormat
              setSettings((s) => ({ ...s, screenshotFormat }))
            }}
          >
            <option value="jpeg">JPEG（推荐，体积小、AI 读图更快）</option>
            <option value="png">PNG（无损像素级对比）</option>
          </select>
        </label>

        {settings.profileMode === 'shared' && (
          <label className="dpb-settings-field">
            <span className="dpb-settings-label">共享 Profile 名称（切换不同账号登录态）</span>
            <input
              className="dpb-settings-input"
              value={settings.profileName}
              placeholder="default / work / test"
              onChange={(e) => {
                const profileName = e.currentTarget.value
                setSettings((s) => ({ ...s, profileName }))
              }}
            />
            {namedProfiles.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                {namedProfiles.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="dpb-chip"
                    onClick={() => setSettings((s) => ({ ...s, profileName: p }))}
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}
          </label>
        )}

        <label className="dpb-settings-field">
          <span className="dpb-settings-label">画面串流清晰度：{settings.screencastQuality}%</span>
          <input
            type="range"
            min={50}
            max={95}
            step={5}
            value={settings.screencastQuality}
            onChange={(e) => {
              const screencastQuality = Number(e.currentTarget.value)
              setSettings((s) => ({ ...s, screencastQuality }))
            }}
          />
        </label>
      </div>

      <div className="dpb-settings-card">
        <label className="dpb-settings-toggle">
          <span>显示 AI 独立虚拟鼠标与点击涟漪</span>
          <input
            type="checkbox"
            checked={settings.showVirtualCursor}
            onChange={(e) => {
              const showVirtualCursor = e.currentTarget.checked
              setSettings((s) => ({ ...s, showVirtualCursor }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>显示底部交互状态胶囊与流光边框</span>
          <input
            type="checkbox"
            checked={settings.showStatusHud}
            onChange={(e) => {
              const showStatusHud = e.currentTarget.checked
              setSettings((s) => ({ ...s, showStatusHud }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>AI 打开网页时自动展开右侧边栏</span>
          <input
            type="checkbox"
            checked={settings.autoRevealSidebar}
            onChange={(e) => {
              const autoRevealSidebar = e.currentTarget.checked
              setSettings((s) => ({ ...s, autoRevealSidebar }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>按需解锁浏览器工具（未用浏览器时节省上下文 Token）</span>
          <input
            type="checkbox"
            checked={settings.progressiveTools}
            onChange={(e) => {
              const progressiveTools = e.currentTarget.checked
              setSettings((s) => ({ ...s, progressiveTools }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>无头后台运行（关闭则显示独立桌面浏览器窗口）</span>
          <input
            type="checkbox"
            checked={settings.headless}
            onChange={(e) => {
              const headless = e.currentTarget.checked
              setSettings((s) => ({ ...s, headless }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>拦截常见广告与埋点请求（加速重型网页加载）</span>
          <input
            type="checkbox"
            checked={settings.blockAds}
            onChange={(e) => {
              const blockAds = e.currentTarget.checked
              setSettings((s) => ({ ...s, blockAds }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>启动时后台预热浏览器（降低首次打开延迟）</span>
          <input
            type="checkbox"
            checked={settings.prewarmBrowser}
            onChange={(e) => {
              const prewarmBrowser = e.currentTarget.checked
              setSettings((s) => ({ ...s, prewarmBrowser }))
            }}
          />
        </label>
        <label className="dpb-settings-toggle">
          <span>子代理共享当前对话侧边栏画面</span>
          <input
            type="checkbox"
            checked={settings.subagentInheritance}
            onChange={(e) => {
              const subagentInheritance = e.currentTarget.checked
              setSettings((s) => ({ ...s, subagentInheritance }))
            }}
          />
        </label>
      </div>

      <div className="dpb-settings-card">
        <div className="dpb-settings-row">
          <div className="dpb-settings-label-col">
            <span className="dpb-settings-label">登录态与 Cookie 管理</span>
            <span className="dpb-settings-desc">
              {cookieInfo?.profileDir ? `存储目录：${cookieInfo.profileDir}` : '点击刷新查看当前活动浏览器的站点 Cookie'}
            </span>
          </div>
          <div className="dpb-cookie-actions">
            <button
              type="button"
              className="dpb-settings-btn"
              disabled={cookieBusy}
              onClick={() => void loadCookies()}
            >
              刷新
            </button>
            <button
              type="button"
              className="dpb-settings-btn"
              disabled={cookieBusy || !cookieInfo?.domains.length}
              onClick={() => void handleClearCookies()}
            >
              清空全部
            </button>
          </div>
        </div>
        {cookieInfo && cookieInfo.domains.length > 0 && (
          <div className="dpb-cookie-list">
            {cookieInfo.domains.slice(0, 12).map((item) => (
              <div key={item.domain} className="dpb-cookie-row">
                <span className="dpb-cookie-domain">{item.domain}</span>
                <span className="dpb-cookie-count">{item.count} 条</span>
                <button
                  type="button"
                  className="dpb-cookie-clear-btn"
                  disabled={cookieBusy}
                  onClick={() => void handleClearCookies(item.domain)}
                >
                  清除
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="dpb-settings-card">
        <div className="dpb-settings-row">
          <div className="dpb-settings-label-col">
            <span className="dpb-settings-label">环境体检（Doctor）</span>
            <span className="dpb-settings-desc">
              {doctor
                ? `${doctor.ok ? '全部正常' : `发现 ${doctor.warnings.length} 项提示`} · v${doctor.version} · ${doctor.nodeVersion}`
                : '诊断内核、Profile 权限、连接模式与休眠标签状态'}
            </span>
          </div>
          <button
            type="button"
            className="dpb-settings-btn"
            disabled={doctorBusy}
            onClick={() => void runDoctor()}
          >
            {doctorBusy ? '检测中…' : '运行体检'}
          </button>
        </div>
        {doctor && (
          <div className="dpb-doctor-grid">
            <span>平台：{doctor.platform} / {doctor.arch}</span>
            <span>编码：{doctor.screencastFormat.toUpperCase()}</span>
            <span>运行模式：{doctor.headless ? '无头' : '有头窗口'}</span>
            <span>标签：{doctor.runtime.tabs} 活跃 / {doctor.runtime.sleepingTabs} 休眠</span>
            {doctor.warnings.map((w, i) => (
              <span key={i} className="dpb-doctor-warn">⚠ {w}</span>
            ))}
          </div>
        )}
      </div>

      {notice && (
        <div className="dpb-settings-notice" data-kind={notice.kind} role="status">
          {notice.text}
        </div>
      )}

      <div className="dpb-settings-actions">
        <button type="submit" className="dpb-settings-btn dpb-settings-btn-primary" disabled={saving || loading}>
          {saving ? '保存中…' : '保存设置'}
        </button>
        <button type="button" className="dpb-settings-btn" disabled={saving || loading} onClick={() => void handleReset()}>
          恢复默认
        </button>
      </div>
    </form>
  )
}
