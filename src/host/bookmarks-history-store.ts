/** Atomic persistent bookmarks & browsing history store under ${DSH_HOME}/pilot-browser/. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BookmarkEntry, HistoryEntry } from '../shared/protocol.ts'
import { defaultBookmarksFilePath, defaultHistoryFilePath } from './settings-store.ts'

const MAX_HISTORY = 200
const MAX_BOOKMARKS = 300

function isHttpUrl(raw: string): boolean {
  try {
    const p = new URL(raw).protocol.toLowerCase()
    return p === 'http:' || p === 'https:'
  } catch {
    return false
  }
}

function readJsonArray<T>(filePath: string): T[] {
  try {
    if (!existsSync(filePath)) return []
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

export class BookmarksHistoryStore {
  private readonly bookmarksPath: string
  private readonly historyPath: string
  private bookmarks: BookmarkEntry[]
  private history: HistoryEntry[]

  constructor(
    bookmarksPath = defaultBookmarksFilePath(),
    historyPath = defaultHistoryFilePath(),
  ) {
    this.bookmarksPath = bookmarksPath
    this.historyPath = historyPath
    this.bookmarks = readJsonArray<BookmarkEntry>(this.bookmarksPath)
    this.history = readJsonArray<HistoryEntry>(this.historyPath)
  }

  listBookmarks(): BookmarkEntry[] {
    return [...this.bookmarks]
  }

  addBookmark(rawUrl: string, rawTitle: string): BookmarkEntry {
    const url = rawUrl.trim()
    if (!isHttpUrl(url)) {
      throw new Error('仅支持收藏 HTTP/HTTPS 网址')
    }
    const title = (rawTitle || url).trim().slice(0, 120)
    const existingIdx = this.bookmarks.findIndex((b) => b.url === url)
    if (existingIdx >= 0) {
      const updated: BookmarkEntry = { ...this.bookmarks[existingIdx], title }
      this.bookmarks[existingIdx] = updated
      writeJsonAtomic(this.bookmarksPath, this.bookmarks)
      return updated
    }
    const entry: BookmarkEntry = {
      id: `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      url,
      title,
      createdAt: Date.now(),
    }
    this.bookmarks.unshift(entry)
    if (this.bookmarks.length > MAX_BOOKMARKS) {
      this.bookmarks.length = MAX_BOOKMARKS
    }
    writeJsonAtomic(this.bookmarksPath, this.bookmarks)
    return entry
  }

  removeBookmark(idOrUrl: string): boolean {
    const target = idOrUrl.trim()
    if (!target) return false
    const before = this.bookmarks.length
    this.bookmarks = this.bookmarks.filter((b) => b.id !== target && b.url !== target)
    if (this.bookmarks.length === before) return false
    writeJsonAtomic(this.bookmarksPath, this.bookmarks)
    return true
  }

  listHistory(query?: string, limit = 100): HistoryEntry[] {
    const q = (query || '').trim().toLowerCase()
    const cap = Math.max(1, Math.min(MAX_HISTORY, Math.round(limit)))
    const filtered = q
      ? this.history.filter(
          (h) =>
            h.title.toLowerCase().includes(q) ||
            h.url.toLowerCase().includes(q),
        )
      : this.history
    return filtered.slice(0, cap)
  }

  recordVisit(rawUrl: string, rawTitle: string): void {
    const url = (rawUrl || '').trim()
    if (!isHttpUrl(url)) return
    const title = (rawTitle || url).trim().slice(0, 140)
    const now = Date.now()
    const existingIdx = this.history.findIndex((h) => h.url === url)
    if (existingIdx >= 0) {
      const prev = this.history[existingIdx]
      const updated: HistoryEntry = {
        ...prev,
        title: title || prev.title,
        visitedAt: now,
        visits: (prev.visits || 1) + 1,
      }
      this.history.splice(existingIdx, 1)
      this.history.unshift(updated)
    } else {
      this.history.unshift({
        id: `hi-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        url,
        title,
        visitedAt: now,
        visits: 1,
      })
      if (this.history.length > MAX_HISTORY) {
        this.history.length = MAX_HISTORY
      }
    }
    try {
      writeJsonAtomic(this.historyPath, this.history)
    } catch {
      // never fail navigation on history write error
    }
  }

  removeHistory(id?: string): number {
    if (!id) {
      const count = this.history.length
      this.history = []
      writeJsonAtomic(this.historyPath, this.history)
      return count
    }
    const before = this.history.length
    this.history = this.history.filter((h) => h.id !== id)
    const removed = before - this.history.length
    if (removed > 0) writeJsonAtomic(this.historyPath, this.history)
    return removed
  }
}
