/** Injects scoped CSS for dsh-pilot-browser into document.head once. */

const STYLE_ID = 'dsh-pilot-browser-styles'

const CSS_TEXT = `
.dpb-root,
.dpb-root *,
.dpb-settings-root,
.dpb-settings-root * {
  box-sizing: border-box;
}

.dpb-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--dsw-alias-bg-layer-1, var(--dsh-bg-primary, #111318));
  color: var(--dsw-alias-label-primary, var(--dsh-text-primary, #e6e9ef));
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  position: relative;
  overflow: hidden;
  container-type: inline-size;
  container-name: dpb-root;
}

.dpb-tabstrip {
  position: relative;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px 6px 0;
  background: var(--dsw-alias-bg-module-platform, var(--dsh-bg-secondary, #14171f));
  border-bottom: 1px solid var(--dsw-alias-border-l2, var(--dsh-border-subtle, rgba(255, 255, 255, 0.08)));
  flex-shrink: 0;
  min-width: 0;
  height: 30px;
}

.dpb-tabstrip-list {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  scroll-behavior: smooth;
}

.dpb-tabstrip-list::-webkit-scrollbar {
  display: none;
}

.dpb-tabstrip-list[data-fade-left="true"][data-fade-right="true"] {
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 18px, #000 calc(100% - 18px), transparent 100%);
  mask-image: linear-gradient(to right, transparent 0, #000 18px, #000 calc(100% - 18px), transparent 100%);
}

.dpb-tabstrip-list[data-fade-left="true"][data-fade-right="false"] {
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 18px, #000 100%);
  mask-image: linear-gradient(to right, transparent 0, #000 18px, #000 100%);
}

.dpb-tabstrip-list[data-fade-left="false"][data-fade-right="true"] {
  -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 18px), transparent 100%);
  mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 18px), transparent 100%);
}

.dpb-tab-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 1 1 148px;
  max-width: 172px;
  min-width: 56px;
  height: 25px;
  padding: 0 5px 0 8px;
  border-radius: 6px 6px 0 0;
  border: 1px solid transparent;
  border-bottom: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--dsh-text-secondary, #9aa3b2));
  font-size: 11px;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
  overflow: hidden;
}

.dpb-tab-item:hover {
  background: rgba(128, 128, 128, 0.12);
}

.dpb-tab-item[data-active="true"] {
  flex-shrink: 0.6;
  min-width: 80px;
  background: var(--dsw-alias-bg-layer-1, var(--dsh-bg-primary, #1b1f29));
  border-color: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.1));
  color: var(--dsw-alias-label-primary, var(--dsh-text-primary, #f1f5f9));
  font-weight: 500;
}

.dpb-tabstrip[data-compact="true"] .dpb-tab-item[data-active="false"] .dpb-tab-close {
  display: none;
}

.dpb-tabstrip[data-compact="true"] .dpb-tab-item[data-active="false"]:hover .dpb-tab-close {
  display: inline-flex;
}

.dpb-tab-scroll-btn,
.dpb-tab-overview-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 22px;
  margin-bottom: 3px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #a8b0bf);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}

.dpb-tab-scroll-btn {
  width: 20px;
  padding: 0;
  font-size: 15px;
}

.dpb-tab-scroll-btn:hover:not(:disabled),
.dpb-tab-overview-btn:hover,
.dpb-tab-overview-btn[data-active="true"] {
  background: rgba(128, 128, 128, 0.16);
  color: var(--dsw-alias-label-primary, #f3f5f8);
}

.dpb-tab-scroll-btn:disabled {
  opacity: 0.3;
  cursor: default;
}

.dpb-tab-count {
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.dpb-tab-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 6px;
  width: min(300px, calc(100% - 12px));
  max-height: 320px;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.14));
  background: var(--dsw-alias-bg-layer-1, #1a1e28);
  color: var(--dsw-alias-label-primary, #f1f5f9);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
  z-index: 20;
  overflow: hidden;
}

.dpb-tab-menu-search-wrap {
  padding: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
}

.dpb-tab-menu-search {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.28));
  background: var(--dsh-bg-input, rgba(0, 0, 0, 0.22));
  color: inherit;
  font-size: 12px;
  outline: none;
}

.dpb-tab-menu-search:focus {
  border-color: rgba(96, 165, 250, 0.65);
}

.dpb-tab-menu-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dpb-tab-menu-empty {
  padding: 16px 8px;
  text-align: center;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #94a3b8);
}

.dpb-tab-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.12s ease;
}

.dpb-tab-menu-item:hover {
  background: rgba(128, 128, 128, 0.14);
}

.dpb-tab-menu-item[data-active="true"] {
  background: rgba(56, 189, 248, 0.14);
}

.dpb-tab-menu-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dpb-tab-menu-title {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dpb-tab-menu-url {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #94a3b8);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dpb-tab-menu-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
}

.dpb-tab-menu-action {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #cbd5e1);
  font-size: 11.5px;
  padding: 3px 6px;
  border-radius: 5px;
  cursor: pointer;
}

.dpb-tab-menu-action:hover {
  background: rgba(128, 128, 128, 0.16);
  color: var(--dsw-alias-label-primary, #f8fafc);
}

.dpb-tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.5);
  flex-shrink: 0;
}

.dpb-tab-dot[data-state="loading"] {
  background: #60a5fa;
  animation: dpb-pulse 1s infinite ease-in-out;
}

.dpb-tab-dot[data-state="ai"] {
  background: #38bdf8;
  animation: dpb-pulse 0.8s infinite ease-in-out;
}

.dpb-tab-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dpb-tab-close {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.55;
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
  border-radius: 3px;
  flex-shrink: 0;
}

.dpb-tab-close:hover {
  opacity: 1;
  background: rgba(239, 68, 68, 0.22);
}

.dpb-tab-add {
  width: 22px;
  height: 22px;
  margin-bottom: 3px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #a8b0bf);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}

.dpb-tab-add:hover {
  background: rgba(128, 128, 128, 0.16);
  color: var(--dsw-alias-label-primary, #f3f5f8);
}

.dpb-takeover-toast {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 8;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  border: 1px solid rgba(245, 158, 11, 0.65);
  color: #fde68a;
  font-size: 11.5px;
  font-weight: 500;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42);
  pointer-events: none;
  white-space: nowrap;
}

.dpb-dialog-backdrop {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(10, 12, 18, 0.56);
  backdrop-filter: blur(4px);
}

.dpb-dialog-card {
  width: min(360px, 100%);
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: var(--dsw-alias-bg-layer-1, #1a1e28);
  color: var(--dsw-alias-label-primary, #f1f5f9);
  padding: 14px 16px;
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dpb-dialog-title {
  font-size: 13px;
  font-weight: 600;
}

.dpb-dialog-message {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary, #cbd5e1);
  word-break: break-word;
  max-height: 160px;
  overflow-y: auto;
}

.dpb-dialog-input {
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid rgba(96, 165, 250, 0.45);
  background: rgba(0, 0, 0, 0.25);
  color: inherit;
  font-size: 12.5px;
  outline: none;
}

.dpb-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.dpb-cookie-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dpb-cookie-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 190px;
  overflow-y: auto;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16));
  padding-top: 8px;
}

.dpb-cookie-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.dpb-cookie-domain {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dpb-cookie-count {
  color: var(--dsw-alias-label-secondary, #94a3b8);
  font-size: 11px;
  flex-shrink: 0;
}

.dpb-cookie-clear-btn {
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.26));
  background: transparent;
  color: inherit;
  border-radius: 5px;
  padding: 2px 7px;
  font-size: 11px;
  cursor: pointer;
  flex-shrink: 0;
}

.dpb-cookie-clear-btn:hover:not(:disabled) {
  border-color: rgba(239, 68, 68, 0.55);
  color: #fca5a5;
}

.dpb-picker-btn[data-active="true"] {
  background: rgba(14, 165, 233, 0.24);
  color: #38bdf8;
}

.dpb-picker-box {
  position: absolute;
  pointer-events: none;
  z-index: 7;
  border: 2px solid #0ea5e9;
  background: rgba(14, 165, 233, 0.14);
  border-radius: 3px;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.25);
}

.dpb-picker-label {
  position: absolute;
  left: 0;
  top: -20px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: 4px;
  background: #0284c7;
  color: #ffffff;
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
}

.dpb-star-btn[data-active="true"] {
  color: #fbbf24;
}

.dpb-findbar {
  position: absolute;
  top: 8px;
  right: 10px;
  z-index: 15;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.16));
  background: var(--dsw-alias-bg-layer-1, rgba(22, 26, 35, 0.94));
  backdrop-filter: blur(10px);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.42);
}

.dpb-find-input {
  width: 150px;
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.28));
  background: var(--dsh-bg-input, rgba(0, 0, 0, 0.25));
  color: inherit;
  font-size: 12px;
  outline: none;
}

.dpb-find-count {
  min-width: 34px;
  text-align: center;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #94a3b8);
  font-variant-numeric: tabular-nums;
}

.dpb-find-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 12px;
}

.dpb-find-btn:hover:not(:disabled) {
  background: rgba(128, 128, 128, 0.18);
}

.dpb-find-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.dpb-ctx-menu {
  position: absolute;
  z-index: 25;
  min-width: 176px;
  padding: 5px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.16));
  background: var(--dsw-alias-bg-layer-1, #1a1e28);
  color: var(--dsw-alias-label-primary, #f1f5f9);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dpb-ctx-item {
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 12px;
  padding: 6px 10px;
  border-radius: 5px;
  cursor: pointer;
}

.dpb-ctx-item:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.18);
}

.dpb-ctx-item:disabled {
  opacity: 0.38;
  cursor: default;
}

.dpb-ctx-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
}

.dpb-bh-popover {
  position: absolute;
  top: 6px;
  right: 8px;
  z-index: 18;
  width: min(310px, calc(100% - 16px));
  max-height: 360px;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.16));
  background: var(--dsw-alias-bg-layer-1, #1a1e28);
  color: var(--dsw-alias-label-primary, #f1f5f9);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
  overflow: hidden;
}

.dpb-bh-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
}

.dpb-bh-tab {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #94a3b8);
  font-size: 11.5px;
  padding: 4px 8px 6px;
  border-bottom: 2px solid transparent;
  cursor: pointer;
}

.dpb-bh-tab[data-active="true"] {
  color: var(--dsw-alias-label-primary, #f8fafc);
  border-bottom-color: #38bdf8;
  font-weight: 500;
}

.dpb-bh-clear {
  margin-left: auto;
  border: none;
  background: transparent;
  color: #f87171;
  font-size: 11px;
  cursor: pointer;
  padding: 2px 6px;
}

.dpb-bh-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dpb-bh-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.dpb-bh-row:hover {
  background: rgba(128, 128, 128, 0.14);
}

.dpb-doctor-grid {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16));
  padding-top: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #94a3b8);
}

.dpb-doctor-warn {
  color: #f59e0b;
}

.dpb-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, var(--dsh-border-subtle, rgba(255, 255, 255, 0.08)));
  background: var(--dsw-alias-bg-module-platform, var(--dsh-bg-secondary, #171a21));
  flex-shrink: 0;
  min-width: 0;
}

.dpb-toolbar-nav,
.dpb-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dpb-vp-btn {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: var(--dsw-alias-label-secondary, #cbd5e1);
  border-radius: 6px;
  padding: 3px 7px;
  font-size: 11px;
  cursor: pointer;
  flex-shrink: 0;
  white-space: nowrap;
}

.dpb-vp-btn[data-active="true"] {
  border-color: rgba(96, 165, 250, 0.5);
  color: var(--dsw-alias-state-business-primary, #93c5fd);
  background: rgba(59, 130, 246, 0.14);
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
  box-shadow: inset 0 0 0 1.5px rgba(96, 165, 250, 0.6);
}

.dpb-viewport-wrap[data-phase="thinking"] {
  animation: dpb-glow-thinking 2.2s infinite ease-in-out;
}

.dpb-viewport-wrap[data-phase="observing"] {
  box-shadow: inset 0 0 0 1.5px rgba(167, 139, 250, 0.7), inset 0 0 18px rgba(167, 139, 250, 0.14);
}

.dpb-viewport-wrap[data-phase="acting"] {
  animation: dpb-glow-acting 1.4s infinite ease-in-out;
}

.dpb-viewport-wrap[data-phase="waiting_human"] {
  animation: dpb-glow-human 1.5s infinite ease-in-out;
}

.dpb-viewport-wrap[data-phase="paused_by_user"] {
  box-shadow: inset 0 0 0 2px rgba(59, 130, 246, 0.8), inset 0 0 20px rgba(59, 130, 246, 0.14);
}

@keyframes dpb-glow-thinking {
  0%, 100% { box-shadow: inset 0 0 0 1.5px rgba(96, 165, 250, 0.55), inset 0 0 16px rgba(96, 165, 250, 0.12); }
  50% { box-shadow: inset 0 0 0 2px rgba(167, 139, 250, 0.85), inset 0 0 28px rgba(139, 92, 246, 0.22); }
}

@keyframes dpb-glow-acting {
  0%, 100% { box-shadow: inset 0 0 0 1.5px rgba(56, 189, 248, 0.65), inset 0 0 18px rgba(56, 189, 248, 0.12); }
  50% { box-shadow: inset 0 0 0 2px rgba(56, 189, 248, 0.95), inset 0 0 28px rgba(56, 189, 248, 0.24); }
}

@keyframes dpb-glow-human {
  0%, 100% { box-shadow: inset 0 0 0 2px rgba(245, 158, 11, 0.72), inset 0 0 18px rgba(245, 158, 11, 0.12); }
  50% { box-shadow: inset 0 0 0 2.5px rgba(251, 191, 36, 0.98), inset 0 0 30px rgba(245, 158, 11, 0.25); }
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
  filter: drop-shadow(0 3px 8px rgba(15, 23, 42, 0.72));
  will-change: left, top;
}

.dpb-cursor-svg {
  display: block;
  transform-origin: 3px 2px;
}

.dpb-cursor-press {
  animation: dpb-cursor-click-press 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes dpb-cursor-click-press {
  0% { transform: scale(1) rotate(0deg); }
  35% { transform: scale(0.74) rotate(-8deg); }
  75% { transform: scale(1.1) rotate(2deg); }
  100% { transform: scale(1) rotate(0deg); }
}

.dpb-cursor-badge {
  position: absolute;
  left: 18px;
  top: 15px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  border: 1px solid rgba(56, 189, 248, 0.65);
  color: #e0f2fe;
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
}

.dpb-focus-ring {
  position: absolute;
  border-radius: 6px;
  border: 1.5px solid rgba(56, 189, 248, 0.92);
  background: rgba(56, 189, 248, 0.14);
  box-shadow: 0 0 12px rgba(56, 189, 248, 0.35);
  transition: left 0.12s ease, top 0.12s ease, width 0.12s ease, height 0.12s ease;
}

.dpb-click-burst {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.dpb-click-ring {
  position: absolute;
  width: 14px;
  height: 14px;
  margin-left: -7px;
  margin-top: -7px;
  border-radius: 50%;
  border: 2px solid rgba(56, 189, 248, 0.96);
  box-shadow: 0 0 10px rgba(56, 189, 248, 0.45);
}

.dpb-click-ring-1 {
  animation: dpb-ripple 0.62s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

.dpb-click-ring-2 {
  border-color: rgba(147, 197, 253, 0.85);
  animation: dpb-ripple-outer 0.68s 0.08s cubic-bezier(0.16, 1, 0.3, 1) both;
}

.dpb-click-dot {
  position: absolute;
  width: 8px;
  height: 8px;
  margin-left: -4px;
  margin-top: -4px;
  border-radius: 50%;
  background: rgba(56, 189, 248, 0.95);
  animation: dpb-click-dot-pop 0.4s ease-out forwards;
}

@keyframes dpb-ripple {
  0% { transform: scale(0.4); opacity: 1; }
  100% { transform: scale(3.6); opacity: 0; }
}

@keyframes dpb-ripple-outer {
  0% { transform: scale(0.3); opacity: 0.9; }
  100% { transform: scale(4.8); opacity: 0; }
}

@keyframes dpb-click-dot-pop {
  0% { transform: scale(1.2); opacity: 0.95; }
  100% { transform: scale(0.2); opacity: 0; }
}

.dpb-stage {
  position: relative;
  flex-shrink: 0;
  max-width: 100%;
  max-height: 100%;
  overflow: hidden;
}

.dpb-canvas {
  width: 100%;
  height: 100%;
  display: block;
  cursor: default;
  outline: none;
}

.dpb-tab-item[data-sleeping="true"],
.dpb-tab-menu-item[data-sleeping="true"] {
  opacity: 0.6;
}

.dpb-zoom-group {
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 6px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.04);
}

.dpb-zoom-btn {
  border: none;
  background: transparent;
  color: #cbd5e1;
  font-size: 11px;
  line-height: 1;
  padding: 4px 5px;
  cursor: pointer;
}

.dpb-zoom-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.dpb-err-badge {
  position: relative;
}

.dpb-err-count {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: #ef4444;
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  pointer-events: none;
}

.dpb-mini-popover {
  position: absolute;
  top: 8px;
  right: 8px;
  width: min(320px, calc(100% - 16px));
  max-height: 300px;
  display: flex;
  flex-direction: column;
  background: rgba(15, 23, 42, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  z-index: 40;
  overflow: hidden;
  font-size: 11px;
  color: #e2e8f0;
}

.dpb-mini-popover-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-weight: 600;
}

.dpb-mini-popover-body {
  overflow-y: auto;
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dpb-mini-item {
  padding: 5px 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  word-break: break-all;
}

.dpb-mini-actions {
  display: inline-flex;
  gap: 4px;
}

.dpb-drop-overlay {
  position: absolute;
  inset: 8px;
  border: 2px dashed rgba(96, 165, 250, 0.85);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.72);
  color: #dbeafe;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 600;
  pointer-events: none;
  z-index: 50;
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

.dpb-install-btn {
  padding: 7px 14px;
  border-radius: 8px;
  border: 1px solid rgba(96, 165, 250, 0.6);
  background: rgba(59, 130, 246, 0.25);
  color: #dbeafe;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  margin-bottom: 10px;
}

.dpb-install-btn:hover:not(:disabled) {
  background: rgba(59, 130, 246, 0.4);
}

.dpb-install-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.dpb-install-progress {
  width: 240px;
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
  margin: 8px 0;
}

.dpb-install-bar {
  height: 100%;
  background: linear-gradient(90deg, #3b82f6, #8b5cf6);
  transition: width 0.2s ease;
}

.dpb-install-msg {
  font-size: 11.5px;
  color: #93c5fd;
  margin: 4px 0;
}

.dpb-error-banner {
  padding: 6px 12px;
  font-size: 12px;
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
  border-bottom: 1px solid rgba(239, 68, 68, 0.25);
  flex-shrink: 0;
}

.dpb-hud-container {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: calc(100% - 16px);
  max-width: calc(100% - 16px);
  z-index: 6;
  pointer-events: none;
}

.dpb-hud-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 10px 5px 12px;
  border-radius: 999px;
  background: rgba(18, 22, 30, 0.84);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #e5e9f0;
  font-size: 11.5px;
  pointer-events: auto;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
}

.dpb-hud-label {
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dpb-hud-detail {
  color: #94a3b8;
  font-size: 11px;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dpb-hud-action-btn {
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #e2e8f0;
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.dpb-hud-action-btn:hover {
  background: rgba(255, 255, 255, 0.16);
}

.dpb-hud-btn-takeover {
  border-color: rgba(245, 158, 11, 0.45);
  color: #fcd34d;
}

.dpb-hud-btn-resume {
  background: rgba(59, 130, 246, 0.28);
  border-color: rgba(96, 165, 250, 0.65);
  color: #bfdbfe;
  font-weight: 500;
}

.dpb-hud-btn-resume:hover {
  background: rgba(59, 130, 246, 0.42);
}

.dpb-timeline-drawer {
  width: min(360px, 100%);
  border-radius: 10px;
  background: rgba(16, 20, 28, 0.92);
  backdrop-filter: blur(14px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  padding: 8px 10px;
  pointer-events: auto;
  font-size: 11.5px;
}

.dpb-timeline-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
  color: #cbd5e1;
  font-weight: 600;
}

.dpb-timeline-close {
  border: none;
  background: transparent;
  color: #94a3b8;
  cursor: pointer;
  font-size: 11px;
}

.dpb-timeline-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 180px;
  overflow-y: auto;
}

.dpb-timeline-item {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #e2e8f0;
}

.dpb-timeline-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #60a5fa;
  flex-shrink: 0;
}

.dpb-timeline-dot[data-kind="human"] {
  background: #f59e0b;
}

.dpb-timeline-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dpb-timeline-detail {
  color: #94a3b8;
}

.dpb-timeline-time {
  color: #64748b;
  font-size: 10.5px;
  flex-shrink: 0;
}

.dpb-timeline-empty {
  color: #64748b;
  text-align: center;
  padding: 8px 0;
}

.dpb-mode-pill {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #cbd5e1;
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
  flex-shrink: 0;
}

.dpb-mode-pill[data-mode="ai"] {
  border-color: rgba(56, 189, 248, 0.45);
  color: #7dd3fc;
}

.dpb-mode-pill[data-paused="true"] {
  border-color: rgba(245, 158, 11, 0.55);
  color: #fcd34d;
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

.dpb-hud-pill[data-phase="thinking"] .dpb-hud-dot {
  background: #a78bfa;
  animation: dpb-pulse 1s infinite ease-in-out;
}

.dpb-hud-pill[data-phase="paused_by_user"] .dpb-hud-dot {
  background: #3b82f6;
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

@container dpb-root (max-width: 460px) {
  .dpb-toolbar {
    flex-wrap: wrap;
    row-gap: 5px;
    padding: 5px 6px;
  }
  .dpb-toolbar-actions {
    margin-left: auto;
  }
  .dpb-addr-form {
    order: 10;
    flex: 1 0 100%;
  }
  .dpb-btn {
    width: 26px;
    height: 26px;
  }
  .dpb-mode-pill,
  .dpb-vp-btn {
    padding: 2px 6px;
    font-size: 10.5px;
  }
}

@container dpb-root (max-width: 380px) {
  .dpb-hud-detail {
    display: none;
  }
  .dpb-hud-pill {
    padding: 4px 8px 4px 10px;
    gap: 5px;
    font-size: 11px;
  }
}

.dpb-settings-root {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 4px 0 16px;
  color: var(--dsw-alias-label-primary, var(--dsh-text-primary, inherit));
}

.dpb-settings-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dpb-settings-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.dpb-settings-subtitle {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary, var(--dsh-text-secondary, #8b949e));
}

.dpb-settings-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsh-border-subtle, rgba(128, 128, 128, 0.22)));
  background: var(--dsw-alias-bg-module-platform, var(--dsh-bg-secondary, rgba(128, 128, 128, 0.06)));
}

.dpb-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.dpb-settings-label-col {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.dpb-settings-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.dpb-settings-label {
  font-size: 12.5px;
  font-weight: 500;
}

.dpb-settings-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, var(--dsh-text-secondary, #8b949e));
  word-break: break-all;
}

.dpb-settings-input {
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, var(--dsh-border-subtle, rgba(128, 128, 128, 0.28)));
  background: var(--dsw-alias-bg-layer-1, var(--dsh-bg-input, rgba(128, 128, 128, 0.08)));
  color: var(--dsw-alias-label-primary, var(--dsh-text-primary, inherit));
  font-size: 12.5px;
  outline: none;
}

.dpb-settings-input option {
  background: var(--dsw-alias-bg-layer-1, #1e222b);
  color: var(--dsw-alias-label-primary, #eef1f6);
}

.dpb-settings-input:focus {
  border-color: var(--dsw-alias-state-business-primary, rgba(96, 165, 250, 0.7));
}

.dpb-settings-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
  cursor: pointer;
}

.dpb-settings-actions {
  display: flex;
  gap: 8px;
}

.dpb-settings-btn {
  height: 32px;
  padding: 0 14px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, var(--dsh-border-subtle, rgba(128, 128, 128, 0.28)));
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--dsw-alias-label-primary, var(--dsh-text-primary, inherit));
  font-size: 12.5px;
  cursor: pointer;
}

.dpb-settings-btn-primary {
  background: var(--dsw-alias-state-business-primary, #3b82f6);
  border-color: var(--dsw-alias-state-business-primary, #3b82f6);
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
  font-weight: 500;
}

.dpb-settings-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.dpb-settings-notice {
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
}

.dpb-settings-notice[data-kind="ok"] {
  background: rgba(52, 211, 153, 0.14);
  color: #6ee7b7;
  border: 1px solid rgba(52, 211, 153, 0.3);
}

.dpb-settings-notice[data-kind="err"] {
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
  border: 1px solid rgba(239, 68, 68, 0.3);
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
