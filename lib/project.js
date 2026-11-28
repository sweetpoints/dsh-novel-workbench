/**
 * Novel workbench project model.
 *
 * Process material is sharded per chapter: one card per chapter under
 * `02-结构/章/`, one manuscript file per chapter under `03-正文/`. An index
 * like `04-追踪/总表.md` is hand-writable and never the source of truth; the
 * chapter card is. This module owns the layout, scaffolding, tolerant
 * parsing, the continuity audit, and the bounded chapter brief.
 *
 * @module @sweetpoints/dsh-novel-workbench/lib/project
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** Relative paths that make up a project. */
export const LAYOUT = Object.freeze({
  brief: '00-立项.md',
  world: '01-设定/世界.md',
  style: '01-设定/文风.md',
  glossary: '01-设定/术语表.md',
  timeline: '01-设定/时间线.md',
  characters: '01-设定/人物',
  structure: '02-结构/全书结构.md',
  volumes: '02-结构/卷纲.md',
  cards: '02-结构/章',
  changeLog: '02-结构/结构变更日志.md',
  chapters: '03-正文',
  ledger: '04-追踪/总表.md',
  foreshadow: '04-追踪/伏笔账本.md',
  review: '05-审校/审校清单.md',
  decisions: '06-工作台/决策记录.md',
  drafts: '06-工作台/草稿',
  material: '06-工作台/素材.md',
})

/** Files every scaffolded project gets; chapter cards are created per chapter. */
export const SCAFFOLD = Object.freeze([
  '00-立项.md',
  '01-设定/世界.md',
  '01-设定/文风.md',
  '01-设定/术语表.md',
  '01-设定/时间线.md',
  '01-设定/人物/主角.md',
  '01-设定/人物/对手.md',
  '02-结构/全书结构.md',
  '02-结构/卷纲.md',
  '02-结构/章/说明.md',
  '02-结构/结构变更日志.md',
  '04-追踪/总表.md',
  '04-追踪/伏笔账本.md',
  '05-审校/审校清单.md',
  '06-工作台/决策记录.md',
  '06-工作台/素材.md',
  '06-工作台/草稿/说明.md',
  '06-工作台/审校报告/说明.md',
  '项目说明.md',
])

const CHAPTER_FILE = /^第(\d+)章.*\.md$/u

/* ------------------------------------------------------------------ numbers */

/** First integer inside a table cell or field; undefined when there is none. */
export function toInteger(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  const match = String(value ?? '').match(/-?\d+/u)
  if (match === null) return undefined
  return Number.parseInt(match[0], 10)
}

/** Non-whitespace character count, the unit Chinese serialization uses. */
export function countChars(text) {
  return (text.match(/\S/gu) ?? []).length
}

/**
 * Chapter numbers a range or list affects: `12`, `10-15`, `12、14`, `第 3–5 章`.
 * A range expands to every chapter inside it.
 */
export function impactChapters(raw) {
  const text = String(raw ?? '').replace(/[–—~～]/gu, '-')
  const chapters = new Set()
  for (const match of text.matchAll(/(\d+)\s*-\s*(\d+)/gu)) {
    const from = Number.parseInt(match[1], 10)
    const to = Number.parseInt(match[2], 10)
    for (let n = Math.min(from, to); n <= Math.max(from, to) && n <= Math.min(from, to) + 365; n += 1) chapters.add(n)
  }
  for (const match of text.replace(/\d+\s*-\s*\d+/gu, ' ').matchAll(/\d+/gu)) {
    chapters.add(Number.parseInt(match[0], 10))
  }
  return chapters
}

/* ------------------------------------------------------------------- tables */

function splitRow(line) {
  const trimmed = line.trim()
  const body = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const inner = body.endsWith('|') ? body.slice(0, -1) : body
  return inner.split('|').map(cell => cell.trim())
}

function normalizeHeader(cell) {
  return cell.replace(/[*`]/gu, '').replace(/\s+/gu, '')
}

function isSeparator(cells) {
  return cells.length > 0 && cells.every(cell => cell === '' || /^:?-{2,}:?$/u.test(cell))
}

/**
 * Read the first pipe table whose header contains `anchor`.
 *
 * Tolerant by design: a renamed column or a stray blank row should degrade a
 * check to a warning, never throw. Returns an empty table when nothing matches.
 */
export function parseTable(text, anchor) {
  const lines = String(text ?? '').split(/\r?\n/u)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.includes('|')) continue
    const headerCells = splitRow(line).map(normalizeHeader)
    if (!headerCells.includes(anchor)) continue
    const rows = []
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const next = lines[cursor]
      if (!next.includes('|')) break
      const cells = splitRow(next)
      if (isSeparator(cells)) continue
      if (cells.every(cell => cell === '')) continue
      const row = {}
      headerCells.forEach((header, column) => {
        if (header !== '') row[header] = cells[column] ?? ''
      })
      rows.push(row)
    }
    return { headers: headerCells.filter(Boolean), rows }
  }
  return { headers: [], rows: [] }
}

/* ------------------------------------------------------------------ markdown */

/** Text under one heading, stopping at the next heading of the same or higher level. */
export function sectionText(markdown, title) {
  const lines = String(markdown ?? '').split(/\r?\n/u)
  const start = lines.findIndex(line => /^#{2,3}\s/u.test(line) && line.includes(title))
  if (start === -1) return ''
  const collected = []
  for (let cursor = start + 1; cursor < lines.length; cursor += 1) {
    if (/^#{1,3}\s/u.test(lines[cursor])) break
    collected.push(lines[cursor])
  }
  return collected.join('\n').trim()
}

/**
 * Body under one `##` heading, stopping at the next `##` or `#`.
 * Unlike sectionText this keeps `###` sub-blocks, which rule cards use.
 */
export function sectionBody(markdown, title) {
  const lines = String(markdown ?? '').split(/\r?\n/u)
  const start = lines.findIndex(line => /^##\s/u.test(line) && line.includes(title))
  if (start === -1) return ''
  const collected = []
  for (let cursor = start + 1; cursor < lines.length; cursor += 1) {
    if (/^#{1,2}\s/u.test(lines[cursor])) break
    collected.push(lines[cursor])
  }
  return collected.join('\n').trim()
}

/**
 * Rule cards under `## 规则`: one `###` per rule, with `规则 / 代价 / 边界 /
 * 关键词` bullets. The first token of the heading is the rule id (`R1`).
 */
export function parseRules(worldText) {
  const body = sectionBody(worldText, '规则')
  const blocks = body.split(/^###\s+/mu).map(block => block.trim()).filter(block => block !== '')
  const rules = []
  for (const block of blocks) {
    const lines = block.split(/\r?\n/u)
    const heading = lines[0].trim()
    const idMatch = heading.match(/^([A-Za-z]+\d+|\d+)/u)
    const rule = {
      id: idMatch === null ? heading : idMatch[1],
      title: heading,
      rule: '',
      cost: '',
      boundary: '',
      keywords: [],
    }
    for (const line of lines.slice(1)) {
      const match = line.match(/^\s*[-*]\s*(规则|代价|边界|关键词)\s*[：:]\s*(.*)$/u)
      if (match === null) continue
      if (match[1] === '规则') rule.rule = match[2].trim()
      if (match[1] === '代价') rule.cost = match[2].trim()
      if (match[1] === '边界') rule.boundary = match[2].trim()
      if (match[1] === '关键词') rule.keywords = match[2].split(/[、,，/;；\s]+/u).filter(Boolean)
    }
    if (rule.rule === '' && rule.cost === '' && rule.boundary === '' && rule.keywords.length === 0) continue
    rules.push(rule)
  }
  return rules
}

function sectionWords(markdown, title) {
  return sectionText(markdown, title)
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('>') && !/^[-*]\s*$/u.test(line))
}

/* --------------------------------------------------------------- characters */

const CHARACTER_FIELDS = Object.freeze({
  姓名: 'fullName',
  别名: 'aliases',
  动机: 'motivation',
  目标: 'goal',
  缺陷: 'flaw',
  秘密: 'secret',
  弧光: 'arc',
  口吻: 'voice',
  首次出场: 'firstSeen',
  最近出场: 'lastSeen',
})

function parseCharacter(name, text) {
  const card = { name, fullName: '', aliases: '', motivation: '', goal: '', flaw: '', secret: '', arc: '', voice: '', firstSeen: '', lastSeen: '' }
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    const match = line.match(/^\s*[-*]\s*([^：:]{1,24})\s*[：:]\s*(.*)$/u)
    if (match === null) continue
    // Field labels may carry a parenthetical hint, as the templates do:
    // `- 动机（抽象地想要什么）：` reads as the `动机` field.
    const field = CHARACTER_FIELDS[match[1].replace(/[（(][^）)]*[）)]/gu, '').trim()]
    if (field === undefined) continue
    if (card[field] === '') card[field] = match[2].trim()
  }
  return card
}

function readCharacterCards(dir) {
  const folder = join(dir, LAYOUT.characters)
  if (!existsSync(folder)) return []
  const cards = []
  for (const entry of readdirSync(folder).sort()) {
    if (!entry.endsWith('.md')) continue
    cards.push(parseCharacter(basename(entry, '.md'), readFileSync(join(folder, entry), 'utf8')))
  }
  return cards
}

/* ------------------------------------------------------------------ chapters */

export function chapterFileName(number) {
  return `第${String(number).padStart(3, '0')}章.md`
}

const CARD_FIELDS = Object.freeze({
  章号: 'n',
  标题: 'title',
  状态: 'status',
  目标字数: 'target',
  POV: 'pov',
  目标: 'goal',
  转折: 'turn',
  钩子: 'hook',
  回应对接: 'answer',
  伏笔: 'foreshadow',
  规则: 'rules',
  摘要: 'summary',
  出场人物: 'cast',
  埋设伏笔: 'planted',
  回收伏笔: 'resolved',
})

/** Parse one chapter card: bullet fields plus the `## 场次` block. */
export function parseChapterCard(fallbackNumber, text) {
  const card = {
    n: fallbackNumber,
    title: '',
    status: '',
    target: undefined,
    pov: '',
    goal: '',
    turn: '',
    hook: '',
    answer: '',
    foreshadow: '',
    rules: '',
    summary: '',
    cast: '',
    planted: '',
    resolved: '',
    scenes: sectionText(text, '场次'),
  }
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    const match = line.match(/^\s*[-*]\s*([^：:]{1,8})\s*[：:]\s*(.*)$/u)
    if (match === null) continue
    const key = match[1].trim()
    if (key === '目标' && /^\s*[-*]\s*目标/u.test(line) === false) continue
    const field = CARD_FIELDS[key]
    if (field === undefined) continue
    if (field === 'n') continue
    if (field === 'target') {
      if (card.target === undefined) card.target = toInteger(match[2])
      continue
    }
    if (card[field] === '') card[field] = match[2].trim()
  }
  return card
}

function readChapterCards(dir) {
  const folder = join(dir, LAYOUT.cards)
  if (!existsSync(folder)) return []
  const cards = []
  for (const entry of readdirSync(folder).sort()) {
    const match = entry.match(CHAPTER_FILE)
    if (match === null) continue
    const n = Number.parseInt(match[1], 10)
    if (entry === '说明.md') continue
    cards.push(parseChapterCard(n, readFileSync(join(folder, entry), 'utf8')))
  }
  return cards.sort((a, b) => a.n - b.n)
}

function listManuscripts(dir) {
  const folder = join(dir, LAYOUT.chapters)
  if (!existsSync(folder)) return []
  const chapters = []
  for (const entry of readdirSync(folder).sort()) {
    const match = entry.match(CHAPTER_FILE)
    if (match === null) continue
    const text = readFileSync(join(folder, entry), 'utf8')
    chapters.push({ n: Number.parseInt(match[1], 10), chars: countChars(text), text })
  }
  return chapters.sort((a, b) => a.n - b.n)
}

/* ------------------------------------------------------------------- project */

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function projectTitle(briefText) {
  const match = String(briefText ?? '').match(/^\s*[-*]\s*书名\s*[：:]\s*(.+)$/mu)
  return match === null ? '' : match[1].trim()
}

function projectGenre(briefText) {
  const match = String(briefText ?? '').match(/^\s*[-*]\s*(?:类型|类型\/题材)\s*[：:]\s*(.+)$/mu)
  return match === null ? '' : match[1].trim()
}

export function isNovelProject(dir) {
  return existsSync(join(dir, LAYOUT.brief))
}

/**
 * Load a project into plain data. Chapter cards and manuscripts are sharded per
 * chapter; the ledger table is a hand-writable index and is not required.
 */
export async function loadProject(dir) {
  if (!existsSync(dir)) throw new Error(`project directory not found: ${dir}`)
  const brief = readText(join(dir, LAYOUT.brief))
  if (brief === undefined) {
    throw new Error(`not a novel workbench project (missing ${LAYOUT.brief}): ${dir}. Run novel_init first, or point dir at the project root.`)
  }
  const missing = []
  for (const [key, relative] of Object.entries(LAYOUT)) {
    if (key === 'brief' || key === 'chapters' || key === 'characters' || key === 'cards') continue
    if (!existsSync(join(dir, relative))) missing.push(relative)
  }

  const volumeTable = parseTable(readText(join(dir, LAYOUT.volumes)) ?? '', '卷')
  const volumesPlan = volumeTable.rows.filter(row => String(row['卷'] ?? '').trim() !== '')

  const decisionTable = parseTable(readText(join(dir, LAYOUT.decisions)) ?? '', '编号')
  const decisions = []
  for (const row of decisionTable.rows) {
    const id = String(row['编号'] ?? '').trim()
    if (id === '') continue
    decisions.push({
      id,
      date: row['日期'] ?? '',
      decision: row['决定'] ?? '',
      alternatives: row['备选'] ?? '',
      reason: row['理由'] ?? '',
      impact: impactChapters(row['影响章节']),
      status: String(row['状态'] ?? '').trim(),
    })
  }

  const foreshadowTable = parseTable(readText(join(dir, LAYOUT.foreshadow)) ?? '', '编号')
  const foreshadows = []
  for (const row of foreshadowTable.rows) {
    const id = String(row['编号'] ?? '').trim()
    if (id === '') continue
    foreshadows.push({
      id,
      description: row['描述'] ?? '',
      level: row['层级'] ?? '',
      planted: toInteger(row['埋设章']),
      plan: toInteger(row['计划回收章']),
      actual: toInteger(row['实际回收章']),
      people: row['关联人物'] ?? '',
      status: String(row['状态'] ?? '').trim(),
    })
  }

  const worldText = readText(join(dir, LAYOUT.world)) ?? ''
  const rules = parseRules(worldText)

  const cards = readChapterCards(dir)
  const manuscripts = listManuscripts(dir)
  const current = manuscripts.length === 0 ? 0 : manuscripts[manuscripts.length - 1].n
  const totalChars = manuscripts.reduce((sum, chapter) => sum + chapter.chars, 0)

  return {
    dir,
    title: projectTitle(brief),
    genre: projectGenre(brief),
    brief,
    world: worldText,
    rules,
    style: readText(join(dir, LAYOUT.style)) ?? '',
    glossary: readText(join(dir, LAYOUT.glossary)) ?? '',
    structure: readText(join(dir, LAYOUT.structure)) ?? '',
    volumes: readText(join(dir, LAYOUT.volumes)) ?? '',
    volumesPlan,
    decisions,
    foreshadows,
    characters: readCharacterCards(dir),
    cards,
    manuscripts,
    current,
    totalChars,
    missing,
  }
}

/* ------------------------------------------------------------------- audit */

const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 }

function issue(severity, code, message, hint) {
  return { severity, code, message, ...hint === undefined ? {} : { hint } }
}

/**
 * Deterministic continuity audit. Returns issues ordered by severity. The
 * chapter card is the gate: prose without a card is an error, a card without
 * prose is just planning ahead.
 */
export function audit(project) {
  const issues = []
  const { current, cards, manuscripts, foreshadows } = project
  const cardByN = new Map(cards.map(card => [card.n, card]))
  const proseByN = new Map(manuscripts.map(chapter => [chapter.n, chapter]))

  if (project.missing.length > 0) {
    issues.push(issue('error', 'CORE_FILE_MISSING', `缺少核心文件：${project.missing.join('、')}`, '用 novel_init 重新生成模板，或从备份恢复这些文件'))
  }

  for (const chapter of manuscripts) {
    if (!cardByN.has(chapter.n)) {
      issues.push(issue('error', 'CHAPTER_NO_CARD', `第 ${chapter.n} 章已写正文，但没有章节卡（02-结构/章/${chapterFileName(chapter.n)}）`, '先补章节卡四节点，再继续；没有卡的正文最容易在后期返工'))
    }
  }

  for (const card of cards) {
    if (!proseByN.has(card.n)) {
      issues.push(issue('info', 'CARD_NO_PROSE', `第 ${card.n} 章有章节卡，正文尚未开写`, '如果这是规划中的章，忽略；若是废弃章，删卡并在结构变更日志登记'))
    }
    const next = cardByN.get(card.n + 1)
    if (next !== undefined && card.hook.trim() !== '' && next.answer.trim() === '') {
      issues.push(issue('warn', 'HOOK_UNANSWERED', `第 ${card.n} 章留了钩子，但第 ${card.n + 1} 章的回应对接为空`, '在下一章卡里先填“回应对接”，再填钩子'))
    }
  }

  if (manuscripts.length > 0) {
    for (let n = 1; n <= current; n += 1) {
      if (!proseByN.has(n) && !cardByN.has(n)) {
        issues.push(issue('warn', 'CHAPTER_GAP', `第 ${n} 章既没有正文也没有章节卡（章号不连续）`, '补写，或确认整章合并后更新章号与索引'))
      }
    }
    for (const card of cards) {
      if (card.n > current + 1) {
        issues.push(issue('info', 'CARD_FAR_AHEAD', `章节卡第 ${card.n} 章超出当前进度（已写 ${current} 章）`, '滚动章纲的价值在未来 3–5 章；更远的规划放卷纲'))
      }
    }
  }

  if (cards.length === 0) {
    issues.push(issue('warn', 'CARDS_EMPTY', '还没有章节卡：可以写设定，但不能开写正文', `先建 02-结构/章/${chapterFileName(1)}，填四节点`))
  }

  const open = foreshadows.filter(item => item.status !== '已收' && item.status !== '失效')
  for (const item of open) {
    if (item.plan === undefined) {
      issues.push(issue('warn', 'FORESHADOW_NO_PLAN', `伏笔 ${item.id} 没有计划回收章`, '在账本里补“计划回收章”，否则它不会被任何检查提醒'))
    } else if (item.plan <= current) {
      issues.push(issue('warn', 'FORESHADOW_OVERDUE', `伏笔 ${item.id}（${item.description || '无描述'}）计划在第 ${item.plan} 章回收，现已到第 ${current} 章`, '尽快安排回收，或改计划并在账本注明原因'))
    }
  }
  for (const item of foreshadows) {
    if (item.status === '已收' && item.actual === undefined) {
      issues.push(issue('info', 'FORESHADOW_NO_ACTUAL', `伏笔 ${item.id} 标为已收，但没写实际回收章`, '补“实际回收章”，方便日后检查对称性'))
    }
  }

  const rules = project.rules ?? []
  const knownRules = new Set(rules.map(rule => rule.id))
  const usedRules = new Set()
  for (const card of cards) {
    for (const ref of card.rules.split(/[、,，/;；\s]+/u).filter(Boolean)) {
      if (knownRules.has(ref)) usedRules.add(ref)
      else issues.push(issue('warn', 'CARD_RULE_UNKNOWN', `第 ${card.n} 章卡引用了规则 ${ref}，但世界设定里没有这条规则`, '补规则卡，或从章卡删掉这个引用'))
    }
  }
  for (const rule of rules) {
    const missing = []
    if (rule.rule === '') missing.push('规则')
    if (rule.cost === '') missing.push('代价')
    if (rule.boundary === '') missing.push('边界')
    if (missing.length > 0) {
      issues.push(issue('warn', 'RULE_INCOMPLETE', `规则 ${rule.id}（${rule.title}）缺少：${missing.join('、')}`, '没有代价的规则不会逼人物做选择；没有边界的规则迟早被写崩'))
    }
    if (rule.keywords.length === 0) {
      issues.push(issue('info', 'RULE_NO_KEYWORDS', `规则 ${rule.id} 没有关键词，无法做正文核对`, '补一行“关键词：”，至少一个正文里会出现的词'))
    }
    const hits = manuscripts.filter(chapter => rule.keywords.some(keyword => chapter.text.includes(keyword))).map(chapter => chapter.n)
    if (usedRules.has(rule.id)) continue
    if (hits.length === 0) {
      issues.push(issue('info', 'RULE_UNUSED', `规则 ${rule.id} 没有被任何章卡引用，正文里也没出现关键词`, '要么让它进入某一章，要么删掉——设定通胀从这里开始'))
    } else {
      issues.push(issue('info', 'RULE_UNREGISTERED', `第 ${hits.slice(0, 5).join('、')} 章的正文出现了规则 ${rule.id} 的关键词，但章卡没登记这条规则`, '在对应章卡的“规则：”字段里补上，否则规则与正文会失联'))
    }
  }

  for (const card of cards) {
    const chapter = proseByN.get(card.n)
    if (chapter === undefined || card.target === undefined || card.target <= 0) continue
    const drift = Math.abs(chapter.chars - card.target) / card.target
    if (drift > 0.5) {
      issues.push(issue('info', 'WORD_DRIFT', `第 ${card.n} 章 ${chapter.chars} 字，目标是 ${card.target} 字（偏差 ${Math.round(drift * 100)}%）`, '确认是节奏需要，还是该拆章/并章'))
    }
  }

  for (const card of project.characters) {
    const lastSeen = toInteger(card.lastSeen)
    if (lastSeen !== undefined && current - lastSeen > 15) {
      issues.push(issue('info', 'CHARACTER_STALE', `人物「${card.name}」最近出场在第 ${lastSeen} 章，已 ${current - lastSeen} 章没出现`, '要么安排出场，要么在设定里标为“暂退场”，避免读者遗忘'))
    }
  }

  issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])

  const counts = { error: 0, warn: 0, info: 0 }
  for (const entry of issues) counts[entry.severity] += 1

  return {
    issues,
    counts,
    summary: {
      chapters: manuscripts.length,
      current,
      words: project.totalChars,
      cards: cards.length,
      openForeshadows: open.length,
      overdueForeshadows: open.filter(item => item.plan !== undefined && item.plan <= current).length,
      rules: rules.length,
      incompleteRules: rules.filter(rule => rule.rule === '' || rule.cost === '' || rule.boundary === '').length,
    },
  }
}

/* ------------------------------------------------------------------- brief */

function clip(text, limit) {
  const value = String(text ?? '').trim()
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}…`
}

function sectionLines(text, keywords, limit) {
  const lines = String(text ?? '')
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#') && !line.startsWith('>'))
    .filter(line => !/[：:]\s*$/u.test(line))
  const hits = lines.filter(line => keywords.some(keyword => line.includes(keyword)))
  return hits.slice(0, limit).map(line => clip(line.replace(/^[-*]\s*/u, ''), 160))
}

/**
 * Build one bounded chapter brief from sharded material: upstream constraints,
 * the chapter card (fields plus its `## 场次` block), decisions that affect the
 * chapter, the previous two cards' summaries, the cast, due foreshadows, and
 * the world/style constraints.
 */
export function buildBrief(project, chapterNumber, maxChars = 4500) {
  const card = project.cards.find(item => item.n === chapterNumber)
  const parts = []
  const push = text => parts.push(text)

  const oneLine = clip(sectionText(project.brief, '一句话故事').replace(/^[-*]\s*/gmu, '').split(/\r?\n/u).filter(Boolean).join(' '), 90)
  const conflict = clip(sectionText(project.brief, '核心冲突').split(/\r?\n/u).filter(line => !/^\s*>/u.test(line)).map(line => line.replace(/^[-*]\s*/u, '').trim()).filter(line => line !== '' && !/[：:]\s*$/u.test(line)).join(' '), 200)
  const volume = (project.volumesPlan ?? []).find(item => impactChapters(item['章范围']).has(chapterNumber))

  push(`# 第 ${chapterNumber} 章 上下文卡`)
  push(`- 作品：${project.title || '（未命名）'}${project.genre === '' ? '' : ` · ${project.genre}`}`)
  push(`- 进度：已写 ${project.manuscripts.length} 章 / 共 ${project.totalChars} 字；本章目标 ${card?.target ?? '未设'} 字`)

  push('')
  push('## 上游约束')
  push(`- 全书：${oneLine || '（立项缺一句话故事）'}`)
  push(`- 本卷：${clip(volume?.['核心冲突'] ?? '', 80) || '（卷纲没有覆盖本章的行）'}`)
  if (conflict !== '') push(`- 核心冲突：${conflict}`)
  push('- 世界观：01-设定/世界.md；术语表：01-设定/术语表.md；时间线：01-设定/时间线.md')

  if (card === undefined) {
    push('')
    push(`> 本章还没有章节卡。先建 02-结构/章/${chapterFileName(chapterNumber)}，填四节点再写正文。`)
  } else {
    push('')
    push('## 本章细纲')
    push(`- POV：${card.pov || '未指定'}`)
    push(`- 目标：${card.goal || '（空）'}`)
    push(`- 转折：${card.turn || '（空）'}`)
    push(`- 钩子：${card.hook || '（空）'}`)
    push(`- 回应对接：${card.answer || '（空）'}`)
    push(`- 伏笔：${card.foreshadow || '（无）'}`)
    if (card.scenes !== '') {
      push('')
      push('### 场次细纲')
      push(clip(card.scenes, 1400))
    }
  }

  const cardRuleRefs = card === undefined ? [] : card.rules.split(/[、,，/;；\s]+/u).filter(Boolean)
  const declaredRules = (project.rules ?? []).filter(rule => cardRuleRefs.includes(rule.id))
  if (declaredRules.length > 0) {
    push('')
    push('## 本章规则')
    const trimStop = text => String(text).replace(/[。．.]\s*$/u, '')
    for (const rule of declaredRules) {
      push(`- ${rule.id}：${trimStop(clip(rule.rule, 100))}；代价：${trimStop(clip(rule.cost, 80))}；边界：${trimStop(clip(rule.boundary, 80))}`)
    }
  }

  const relevantDecisions = project.decisions
    .filter(item => item.status !== '失效' && item.impact.has(chapterNumber))
    .slice(0, 6)
  if (relevantDecisions.length > 0) {
    push('')
    push('## 本章相关决定')
    for (const item of relevantDecisions) {
      const details = [clip(item.decision, 90)]
      if (item.reason !== '') details.push(`理由：${clip(item.reason, 90)}`)
      if (item.alternatives !== '') details.push(`备选：${clip(item.alternatives, 60)}`)
      push(`- ${item.id}：${details.join('；')}`)
    }
  }

  const previous = project.cards
    .filter(item => item.n < chapterNumber && item.summary !== '')
    .slice(-2)
  if (previous.length > 0) {
    push('')
    push('## 前情（最近两章）')
    for (const item of previous) {
      push(`- 第 ${item.n} 章${item.title === '' ? '' : `《${item.title}》`}：${clip(item.summary, 220)}`)
    }
  }

  const cast = new Set()
  if (card !== undefined) {
    for (const name of card.pov.split(/[、,，/;；\s]+/u)) {
      if (name !== '') cast.add(name)
    }
  }
  const relevant = project.characters.filter(person => cast.has(person.name) || person.aliases.split(/[、,，/;；\s]+/u).some(alias => cast.has(alias)))
  const cards = relevant.length > 0 ? relevant : project.characters.filter(person => person.name === '主角').slice(0, 1)
  if (cards.length > 0) {
    push('')
    push('## 在场人物（当前状态）')
    for (const person of cards) {
      const line = [
        person.motivation === '' ? '' : `动机：${clip(person.motivation, 80)}`,
        person.goal === '' ? '' : `目标：${clip(person.goal, 80)}`,
        person.flaw === '' ? '' : `缺陷：${clip(person.flaw, 60)}`,
        person.voice === '' ? '' : `口吻：${clip(person.voice, 60)}`,
      ].filter(Boolean)
      push(`- ${person.name}${person.fullName === '' ? '' : `（${person.fullName}）`}${line.length === 0 ? '' : ` —— ${line.join('；')}`}`)
    }
  }

  const due = project.foreshadows
    .filter(item => item.status !== '已收' && item.status !== '失效')
    .filter(item => (item.plan !== undefined && item.plan <= chapterNumber + 2) || item.planted === chapterNumber)
    .slice(0, 6)
  if (due.length > 0) {
    push('')
    push('## 待处理伏笔')
    for (const item of due) {
      push(`- ${item.id}（${item.level || '未分层'}）：${clip(item.description, 100)}；计划第 ${item.plan ?? '?'} 章回收${item.planted === chapterNumber ? '；本章埋设' : ''}`)
    }
  }

  const declaredText = declaredRules.map(rule => `${rule.rule}${rule.cost}${rule.boundary}`).join('')
  const constraints = sectionLines(project.world, ['不能', '禁止', '禁忌', '代价', '规则'], 6)
    .filter(line => {
      if (declaredText === '') return true
      const bare = line.replace(/^(规则|代价|边界|关键词)\s*[：:]/u, '').replace(/[。．.]\s*$/u, '')
      return !declaredText.includes(bare)
    })
    .slice(0, 5)
  if (constraints.length > 0) {
    push('')
    push('## 世界规则与禁忌')
    for (const line of constraints) push(`- ${line}`)
  }

  const styleLines = sectionLines(project.style, ['视角', '句式', '用词', '禁忌', '样本', '节奏'], 6)
  if (styleLines.length > 0) {
    push('')
    push('## 文风约束')
    for (const line of styleLines) push(`- ${line}`)
  }

  push('')
  push('## 工作材料')
  push(`- 章节卡：02-结构/章/${chapterFileName(chapterNumber)}（四节点 + 场次 + 本章事实）`)
  push('- 结构：02-结构/全书结构.md、卷纲.md')
  push('- 决策记录：06-工作台/决策记录.md（影响本章的已列在上面）')
  push('- 试写与废稿：06-工作台/草稿/（不参与字数统计与 novel_check）')
  push('- 素材：06-工作台/素材.md；审校报告：06-工作台/审校报告/')

  push('')
  push('## 本章底线')
  push('- 场景必须有目标—冲突—转折；没有转折的场景删掉。')
  push('- 只写读者此刻该知道的信息；角色不能说出他还不该知道的事。')
  push('- 写完回填章节卡的“本章事实”，再跑 novel_check。')

  let text = parts.join('\n')
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}\n\n…[上下文卡已截断，完整信息见项目文件]`
  }
  return text
}
