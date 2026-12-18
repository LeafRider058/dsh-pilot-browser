/** Injects scoped CSS for dsh-pilot-browser into document.head once. */

const STYLE_ID = 'dsh-pilot-browser-styles'

const CSS_TEXT = `
.dpb-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--dsh-bg-primary, #111318);
  color: var(--dsh-text-primary, #e6e9ef);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  position: relative;
  overflow: hidden;
}

.dpb-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--dsh-border-subtle, rgba(255, 255, 255, 0.08));
  background: var(--dsh-bg-secondary, #171a21);
  flex-shrink: 0;
}

.dpb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsh-text-secondary, #a8b0bf);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  flex-shrink: 0;
}

.dpb-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: var(--dsh-text-primary, #f3f5f8);
}

.dpb-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.dpb-addr-form {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  position: relative;
}

.dpb-addr-input {
  width: 100%;
  height: 28px;
  padding: 0 28px 0 10px;
  border-radius: 7px;
  border: 1px solid var(--dsh-border-subtle, rgba(255, 255, 255, 0.1));
  background: var(--dsh-bg-input, rgba(0, 0, 0, 0.28));
  color: var(--dsh-text-primary, #eef1f6);
  font-size: 12px;
  outline: none;
  transition: border-color 0.15s ease;
}

.dpb-addr-input:focus {
  border-color: rgba(96, 165, 250, 0.65);
}

.dpb-conn-dot {
  position: absolute;
  right: 9px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  pointer-events: none;
}

.dpb-conn-dot[data-connected="true"] {
  background: #34d399;
  box-shadow: 0 0 6px rgba(52, 211, 153, 0.6);
}

.dpb-conn-dot[data-connected="false"] {
  background: #f59e0b;
}

.dpb-progress-track {
  height: 2px;
  width: 100%;
  background: transparent;
  overflow: hidden;
  flex-shrink: 0;
}

.dpb-progress-bar {
  height: 100%;
  width: 45%;
  background: linear-gradient(90deg, transparent, #60a5fa, #a78bfa, transparent);
  animation: dpb-slide 1.1s infinite ease-in-out;
}

@keyframes dpb-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}

.dpb-viewport-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: #0d0f14;
  display: flex;
  align-items: center;
  justify-content: center;
}

.dpb-viewport-wrap[data-phase="navigating"] {
  box-shadow: inset 0 0 0 1.5px rgba(96, 165, 250, 0.55);
}

.dpb-viewport-wrap[data-phase="observing"] {
  box-shadow: inset 0 0 0 1.5px rgba(167, 139, 250, 0.65);
}

.dpb-viewport-wrap[data-phase="acting"] {
  box-shadow: inset 0 0 0 1.5px rgba(56, 189, 248, 0.72), inset 0 0 22px rgba(56, 189, 248, 0.12);
}

.dpb-viewport-wrap[data-phase="waiting_human"] {
  box-shadow: inset 0 0 0 2px rgba(245, 158, 11, 0.8), inset 0 0 24px rgba(245, 158, 11, 0.14);
}

.dpb-cursor-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 4;
}

.dpb-cursor-pointer {
  position: absolute;
  transform: translate(-2px, -2px);
  filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.55));
  will-change: left, top;
}

.dpb-cursor-badge {
  position: absolute;
  left: 16px;
  top: 14px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.86);
  border: 1px solid rgba(96, 165, 250, 0.5);
  color: #e2e8f0;
  font-size: 10.5px;
  white-space: nowrap;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dpb-focus-ring {
  position: absolute;
  border-radius: 6px;
  border: 1.5px solid rgba(96, 165, 250, 0.9);
  background: rgba(96, 165, 250, 0.12);
  box-shadow: 0 0 12px rgba(96, 165, 250, 0.35);
  transition: left 0.12s ease, top 0.12s ease, width 0.12s ease, height 0.12s ease;
}

.dpb-click-ripple {
  position: absolute;
  width: 12px;
  height: 12px;
  margin-left: -6px;
  margin-top: -6px;
  border-radius: 50%;
  border: 2px solid rgba(96, 165, 250, 0.95);
  animation: dpb-ripple 0.55s ease-out forwards;
}

@keyframes dpb-ripple {
  0% { transform: scale(0.5); opacity: 0.95; }
  100% { transform: scale(3.4); opacity: 0; }
}

.dpb-canvas {
  width: 100%;
  height: 100%;
  display: block;
  cursor: default;
  outline: none;
}

.dpb-ime-sink {
  position: absolute;
  left: -9999px;
  top: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.dpb-overlay-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  background: radial-gradient(circle at 50% 35%, rgba(59, 130, 246, 0.08), transparent 65%);
}

.dpb-start-title {
  font-size: 16px;
  font-weight: 600;
  margin: 0 0 6px;
  color: #f3f5f8;
}

.dpb-start-sub {
  font-size: 12px;
  color: #9aa3b2;
  margin: 0 0 16px;
  max-width: 320px;
  line-height: 1.5;
}

.dpb-quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
}

.dpb-chip {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  color: #dce2ec;
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.dpb-chip:hover {
  background: rgba(96, 165, 250, 0.16);
  border-color: rgba(96, 165, 250, 0.45);
}

.dpb-error-banner {
  padding: 6px 12px;
  font-size: 12px;
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
  border-bottom: 1px solid rgba(239, 68, 68, 0.25);
  flex-shrink: 0;
}

.dpb-hud-pill {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(18, 22, 30, 0.78);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #e5e9f0;
  font-size: 11.5px;
  pointer-events: none;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
  max-width: calc(100% - 24px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dpb-hud-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #60a5fa;
  flex-shrink: 0;
}

.dpb-hud-pill[data-phase="idle"] .dpb-hud-dot {
  background: #34d399;
}

.dpb-hud-pill[data-phase="navigating"] .dpb-hud-dot {
  background: #60a5fa;
  animation: dpb-pulse 1s infinite ease-in-out;
}

.dpb-hud-pill[data-phase="observing"] .dpb-hud-dot {
  background: #a78bfa;
  animation: dpb-pulse 1s infinite ease-in-out;
}

.dpb-hud-pill[data-phase="acting"] .dpb-hud-dot {
  background: #38bdf8;
  animation: dpb-pulse 0.8s infinite ease-in-out;
}

.dpb-hud-pill[data-phase="waiting_human"] .dpb-hud-dot {
  background: #f59e0b;
  animation: dpb-pulse 0.9s infinite ease-in-out;
}

@keyframes dpb-pulse {
  0%, 100% { opacity: 0.45; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1.2); }
}

.dpb-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dpb-title-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`

export function ensureStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS_TEXT
  document.head.appendChild(style)
}
