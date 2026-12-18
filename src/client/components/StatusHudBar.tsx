/** Antigravity-style interactive frosted-glass Status HUD & collapsible Mini Action Timeline. */

import { useState, type ReactNode } from 'react'
import type { ActionLogEntry, HudState } from '../../shared/protocol.ts'

export interface StatusHudBarProps {
  readonly hud: HudState
  readonly actionLog: readonly ActionLogEntry[]
  readonly onTakeover: () => void
  readonly onResumeAi: () => void
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export function StatusHudBar({ hud, actionLog, onTakeover, onResumeAi }: StatusHudBarProps): ReactNode {
  const [timelineOpen, setTimelineOpen] = useState(false)

  const isAiActive =
    hud.phase === 'thinking' ||
    hud.phase === 'observing' ||
    hud.phase === 'acting' ||
    hud.phase === 'navigating'
  const needsHandback = hud.phase === 'waiting_human' || hud.phase === 'paused_by_user' || hud.pausedByUser

  return (
    <div className="dpb-hud-container">
      {timelineOpen && (
        <div className="dpb-timeline-drawer" role="log" aria-label="AI 动作轨迹">
          <div className="dpb-timeline-header">
            <span>最近动作轨迹</span>
            <button
              type="button"
              className="dpb-timeline-close"
              onClick={() => setTimelineOpen(false)}
              aria-label="收起轨迹"
            >
              收起
            </button>
          </div>
          {actionLog.length === 0 ? (
            <div className="dpb-timeline-empty">暂无操作记录</div>
          ) : (
            <div className="dpb-timeline-list">
              {[...actionLog].reverse().slice(0, 8).map((entry) => (
                <div key={entry.id} className="dpb-timeline-item">
                  <span className="dpb-timeline-dot" data-kind={entry.kind} />
                  <span className="dpb-timeline-text" title={entry.detail}>
                    {entry.text}
                    {entry.detail ? <span className="dpb-timeline-detail"> · {entry.detail}</span> : null}
                  </span>
                  <span className="dpb-timeline-time">{formatTime(entry.ts)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="dpb-hud-pill" data-phase={hud.phase}>
        <span className="dpb-hud-dot" />
        <span className="dpb-hud-label">{hud.label}</span>
        {hud.detail && (
          <span className="dpb-hud-detail" title={hud.detail}>
            {hud.detail}
          </span>
        )}

        {isAiActive && (
          <button
            type="button"
            className="dpb-hud-action-btn dpb-hud-btn-takeover"
            onClick={onTakeover}
            title="暂停 AI 并由您手动操作网页"
          >
            接管
          </button>
        )}

        {needsHandback && (
          <button
            type="button"
            className="dpb-hud-action-btn dpb-hud-btn-resume"
            onClick={onResumeAi}
            title="完成操作，交回 AI 继续执行"
          >
            交回 AI 继续
          </button>
        )}

        {actionLog.length > 0 && (
          <button
            type="button"
            className="dpb-hud-action-btn"
            onClick={() => setTimelineOpen((v) => !v)}
            title="展开或收起动作轨迹"
          >
            轨迹 ({actionLog.length})
          </button>
        )}
      </div>
    </div>
  )
}
