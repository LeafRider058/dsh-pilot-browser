/** Token-saving main-content Markdown reader with local BM25 ranking for EN + CJK queries. */

import { raceWithTimeoutAndSignal } from './abort-utils.ts'
import type { ManagedTab } from './browser-session-manager.ts'

export interface ReadableBlock {
  readonly kind: 'heading' | 'paragraph' | 'list' | 'code' | 'table'
  readonly text: string
  readonly heading?: string
}

export interface RankedReadResult {
  readonly markdown: string
  readonly matchedBlocks: number
  readonly totalBlocks: number
  readonly totalChars: number
  readonly returnedChars: number
  readonly savedPercent: number
}

export interface PageReadResult extends RankedReadResult {
  readonly url: string
  readonly title: string
}

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]+/g
const WORD_RE = /[a-z0-9_]+/g

export function tokenizeForBm25(text: string): string[] {
  const lower = (text || '').toLowerCase()
  const tokens: string[] = []
  const words = lower.match(WORD_RE)
  if (words) {
    for (const w of words) {
      if (w.length > 0) tokens.push(w)
    }
  }
  const cjkRuns = lower.match(CJK_RE)
  if (cjkRuns) {
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length; i += 1) {
        tokens.push(run[i])
        if (i + 1 < run.length) {
          tokens.push(run.slice(i, i + 2))
        }
      }
    }
  }
  return tokens
}

function formatBlock(block: ReadableBlock): string {
  return block.text.trim()
}

export function rankParagraphsByQuery(
  blocks: readonly ReadableBlock[],
  query: string,
  maxChars = 4500,
): RankedReadResult {
  const cleanBlocks = blocks.filter((b) => b.text.trim().length > 0)
  const cap = Math.max(400, Math.min(16_000, Math.round(maxChars)))
  const fullMarkdown = cleanBlocks.map(formatBlock).join('\n\n')
  const totalChars = fullMarkdown.length

  if (cleanBlocks.length === 0) {
    return {
      markdown: '',
      matchedBlocks: 0,
      totalBlocks: 0,
      totalChars: 0,
      returnedChars: 0,
      savedPercent: 0,
    }
  }

  const trimmedQuery = query.trim()
  if (!trimmedQuery) {
    const sliced = totalChars > cap ? `${fullMarkdown.slice(0, cap - 1)}…` : fullMarkdown
    const savedPercent = totalChars > 0 ? Math.max(0, Math.round((1 - sliced.length / totalChars) * 100)) : 0
    return {
      markdown: sliced,
      matchedBlocks: cleanBlocks.length,
      totalBlocks: cleanBlocks.length,
      totalChars,
      returnedChars: sliced.length,
      savedPercent,
    }
  }

  const qTokens = [...new Set(tokenizeForBm25(trimmedQuery))]
  const docTokens = cleanBlocks.map((b) => tokenizeForBm25(`${b.heading ?? ''} ${b.text}`))
  const docLens = docTokens.map((t) => Math.max(1, t.length))
  const avgLen = docLens.reduce((a, b) => a + b, 0) / docLens.length

  const df = new Map<string, number>()
  for (const qt of qTokens) {
    let count = 0
    for (const dt of docTokens) {
      if (dt.includes(qt)) count += 1
    }
    df.set(qt, count)
  }

  const k1 = 1.2
  const b = 0.75
  const N = cleanBlocks.length

  const scored = cleanBlocks.map((block, idx) => {
    const tokens = docTokens[idx]
    const len = docLens[idx]
    const tfMap = new Map<string, number>()
    for (const t of tokens) tfMap.set(t, (tfMap.get(t) ?? 0) + 1)

    const headingTokens = new Set(block.heading ? tokenizeForBm25(block.heading) : [])
    let score = 0
    for (const qt of qTokens) {
      const tf = tfMap.get(qt) ?? 0
      if (tf === 0) continue
      const nq = df.get(qt) ?? 0
      const idf = Math.log((N - nq + 0.5) / (nq + 0.5) + 1)
      const denom = tf + k1 * (1 - b + b * (len / avgLen))
      let termScore = idf * ((tf * (k1 + 1)) / denom)
      if (headingTokens.has(qt) || block.kind === 'heading') {
        termScore *= 1.4
      }
      score += termScore
    }
    return { idx, block, score }
  })

  const matched = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score)
  if (matched.length === 0) {
    const fallbackBudget = Math.min(cap, 1200)
    const fallback = fullMarkdown.length > fallbackBudget ? `${fullMarkdown.slice(0, fallbackBudget - 1)}…` : fullMarkdown
    const note = `> 未在正文中找到与「${trimmedQuery}」直接匹配的段落，以下为页面开头摘要：\n\n${fallback}`
    const savedPercent = totalChars > 0 ? Math.max(0, Math.round((1 - note.length / totalChars) * 100)) : 0
    return {
      markdown: note,
      matchedBlocks: 0,
      totalBlocks: cleanBlocks.length,
      totalChars,
      returnedChars: note.length,
      savedPercent,
    }
  }

  const pickedIdx: number[] = []
  let usedChars = 0
  for (const item of matched) {
    const text = formatBlock(item.block)
    const cost = text.length + 2
    if (pickedIdx.length > 0 && usedChars + cost > cap) continue
    pickedIdx.push(item.idx)
    usedChars += cost
    if (usedChars >= cap) break
  }

  pickedIdx.sort((a, b) => a - b)
  const outParts: string[] = []
  let lastHeading: string | undefined
  for (const idx of pickedIdx) {
    const block = cleanBlocks[idx]
    if (block.kind !== 'heading' && block.heading && block.heading !== lastHeading) {
      outParts.push(`### ${block.heading}`)
      lastHeading = block.heading
    } else if (block.kind === 'heading') {
      lastHeading = block.text.replace(/^#+\s*/, '')
    }
    outParts.push(formatBlock(block))
  }

  const markdown = outParts.join('\n\n')
  const savedPercent = totalChars > 0 ? Math.max(0, Math.round((1 - markdown.length / totalChars) * 100)) : 0
  return {
    markdown,
    matchedBlocks: matched.length,
    totalBlocks: cleanBlocks.length,
    totalChars,
    returnedChars: markdown.length,
    savedPercent,
  }
}

export async function readPageAsMarkdown(
  tab: ManagedTab,
  opts?: { readonly query?: string; readonly maxChars?: number; readonly signal?: AbortSignal },
): Promise<PageReadResult> {
  const maxChars = Math.max(400, Math.min(16_000, Math.round(opts?.maxChars ?? 4500)))
  const raw = await raceWithTimeoutAndSignal(
    tab.page.evaluate(() => {
      const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'canvas', 'iframe', 'nav', 'footer', 'aside'])
      const clean = (s: string): string => s.replace(/\s+/g, ' ').trim()

      const root =
        document.querySelector('article') ||
        document.querySelector('main') ||
        document.querySelector('[role="main"]') ||
        document.body

      const blocks: Array<{ kind: 'heading' | 'paragraph' | 'list' | 'code' | 'table'; text: string; heading?: string }> = []
      let currentHeading = ''

      const formatInlineLinks = (el: Element): string => {
        const parts: string[] = []
        for (const node of el.childNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            parts.push(node.textContent || '')
          } else if (node.nodeType === Node.ELEMENT_NODE) {
            const child = node as Element
            const tag = child.tagName.toLowerCase()
            if (SKIP_TAGS.has(tag)) continue
            if (tag === 'a') {
              const label = clean(child.textContent || '')
              const href = child.getAttribute('href') || ''
              if (label && href && /^https?:\/\//i.test(href)) {
                parts.push(`[${label}](${href})`)
              } else {
                parts.push(label)
              }
            } else {
              parts.push(formatInlineLinks(child))
            }
          }
        }
        return clean(parts.join(''))
      }

      const walk = (node: Element): void => {
        const tag = node.tagName.toLowerCase()
        if (SKIP_TAGS.has(tag)) return
        const style = window.getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return

        if (/^h[1-6]$/.test(tag)) {
          const text = clean(node.textContent || '')
          if (text) {
            const level = Number(tag[1])
            currentHeading = text
            blocks.push({ kind: 'heading', text: `${'#'.repeat(level)} ${text}`, heading: text })
          }
          return
        }
        if (tag === 'pre') {
          const code = (node.textContent || '').trim()
          if (code) {
            blocks.push({
              kind: 'code',
              text: `\`\`\`\n${code.slice(0, 1200)}\n\`\`\``,
              ...(currentHeading ? { heading: currentHeading } : {}),
            })
          }
          return
        }
        if (tag === 'p') {
          const text = formatInlineLinks(node)
          if (text.length >= 12) {
            blocks.push({ kind: 'paragraph', text, ...(currentHeading ? { heading: currentHeading } : {}) })
          }
          return
        }
        if (tag === 'li') {
          const text = formatInlineLinks(node)
          if (text.length >= 6) {
            blocks.push({ kind: 'list', text: `- ${text}`, ...(currentHeading ? { heading: currentHeading } : {}) })
          }
          return
        }
        if (tag === 'table') {
          const rows: string[] = []
          for (const tr of node.querySelectorAll('tr')) {
            const cells = [...tr.querySelectorAll('th,td')].map((c) => clean(c.textContent || ''))
            if (cells.some(Boolean)) rows.push(`| ${cells.join(' | ')} |`)
            if (rows.length >= 25) break
          }
          if (rows.length > 0) {
            blocks.push({ kind: 'table', text: rows.join('\n'), ...(currentHeading ? { heading: currentHeading } : {}) })
          }
          return
        }
        for (const child of node.children) {
          walk(child)
        }
      }

      if (root) walk(root)
      return {
        url: window.location.href,
        title: document.title || '',
        blocks,
      }
    }),
    8_000,
    'readPageAsMarkdown',
    opts?.signal,
  )

  const ranked = rankParagraphsByQuery(raw.blocks, opts?.query ?? '', maxChars)
  return {
    url: raw.url,
    title: raw.title,
    ...ranked,
  }
}
