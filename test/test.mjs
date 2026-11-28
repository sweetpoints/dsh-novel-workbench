/**
 * Offline tests for the sharded project model: scaffolding, chapter cards,
 * audit, and brief. Run with `node test/test.mjs`; nothing is installed.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { scaffoldNovel } from '../index.js'
import { audit, buildBrief, impactChapters, loadProject, LAYOUT, parseChapterCard } from '../lib/project.js'

const root = await mkdtemp(join(tmpdir(), 'novel-workbench-test-'))
let failures = 0

async function step(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${name}\n     ${error.message}`)
  }
}

const card = (n, body) => writeFile(join(root, LAYOUT.cards, `第${String(n).padStart(3, '0')}章.md`), body, 'utf8')

try {
  await step('scaffold writes the fixed tree and substitutes variables', async () => {
    const created = await scaffoldNovel(root, {
      TITLE: '测试长篇',
      GENRE: '悬疑',
      DATE: '2026-11-28',
      VOLUMES: '3',
      CHAPTER_WORDS: '1200',
      PROTAGONIST: '林岸',
      ANTAGONIST: '周岐',
    })
    assert.equal(created.length, 19)
    for (const relative of created) assert.ok(existsSync(join(root, relative)), `missing ${relative}`)
    const brief = await readFile(join(root, LAYOUT.brief), 'utf8')
    assert.match(brief, /测试长篇/)
    assert.match(brief, /悬疑/)
  })

  await step('one chapter card, one manuscript, one decision, two foreshadows', async () => {
    await writeFile(join(root, LAYOUT.cards, '第001章.md'), [
      '# 第 1 章 雨夜',
      '',
      '- 章号：1',
      '- 标题：雨夜',
      '- 状态：草稿',
      '- 目标字数：1200',
      '- POV：主角',
      '- 目标：拿回借条',
      '- 转折：被赶出家门',
      '- 钩子：借条被撕',
      '- 回应对接：（开篇）',
      '- 伏笔：F001 埋',
      '- 规则：R1',
      '',
      '## 场次',
      '',
      '1. 雨夜门口：林岸要借条，被赶走。',
      '',
      '## 本章事实',
      '- 摘要：林岸被赶出家门，只抢回半张借条。',
      '- 出场人物：林岸',
    ].join('\n'), 'utf8')

    await writeFile(join(root, LAYOUT.chapters, '第001章.md'), '林岸站在雨里，借条在指间碎成两半。\n'.repeat(30), 'utf8')

    const briefPath = join(root, LAYOUT.brief)
    const premiseText = await readFile(briefPath, 'utf8')
    await writeFile(briefPath, premiseText.replace('## 一句话故事（≤15 字，不含人名）', '## 一句话故事（≤15 字，不含人名）\n\n一个记者追查父亲死因。'), 'utf8')

    const volumePath = join(root, LAYOUT.volumes)
    const volumeText = await readFile(volumePath, 'utf8')
    await writeFile(volumePath, volumeText.replace('| 1 |  |  |  |  |', '| 1 | 1-12 | 借条与身世 | 拿到借条 | 证人失踪 |'), 'utf8')

    await writeFile(join(root, LAYOUT.decisions), [
      '# 决策记录',
      '',
      '| 日期 | 编号 | 决定 | 备选 | 理由 | 影响章节 | 状态 |',
      '|---|---|---|---|---|---|---|',
      '| 2026-11-28 | D001 | 视角锁定主角 | 双 POV 交替 | 读者必须与他同步才知道借条存在 | 1-2 | 生效 |',
      '',
    ].join('\n'), 'utf8')

    await writeFile(join(root, LAYOUT.foreshadow), [
      '# 伏笔账本',
      '',
      '| 编号 | 描述 | 层级 | 埋设章 | 计划回收章 | 实际回收章 | 关联人物 | 状态 |',
      '|---|---|---|---|---|---|---|---|',
      '| F001 | 借条背面的电话号码 | 中 | 1 | 1 |  | 林岸 | 未收 |',
      '| F002 | 证人手上的疤 | 表 | 1 |  |  | 证人 | 未收 |',
      '',
    ].join('\n'), 'utf8')
  })

  await step('loadProject reads cards and manuscripts as separate shards', async () => {
    const project = await loadProject(root)
    assert.equal(project.title, '测试长篇')
    assert.equal(project.cards.length, 1)
    assert.equal(project.manuscripts.length, 1)
    assert.equal(project.current, 1)
    assert.ok(project.totalChars > 100)
    assert.equal(project.cards[0].goal, '拿回借条')
    assert.equal(project.cards[0].target, 1200)
    assert.ok(project.cards[0].scenes.includes('雨夜门口'))
    assert.equal(project.foreshadows.length, 2)
    assert.equal(project.decisions.length, 1)
    assert.ok(project.decisions[0].impact.has(2))
    assert.equal(project.missing.length, 0)
  })

  await step('audit flags the unanswered hook, overdue pay-off, and missing plan', async () => {
    await card(2, [
      '# 第 2 章 证人',
      '',
      '- 章号：2',
      '- 标题：证人',
      '- 状态：草稿',
      '- 目标字数：1200',
      '- POV：主角',
      '- 目标：找到证人',
      '- 转折：证人翻供',
      '- 钩子：证人失踪',
      '- 回应对接：',
      '- 伏笔：F002 埋',
    ].join('\n'))
    const project = await loadProject(root)
    const report = audit(project)
    const codes = report.issues.map(entry => entry.code)
    assert.ok(codes.includes('HOOK_UNANSWERED'), `codes: ${codes.join(',')}`)
    assert.ok(codes.includes('FORESHADOW_OVERDUE'), `codes: ${codes.join(',')}`)
    assert.ok(codes.includes('FORESHADOW_NO_PLAN'), `codes: ${codes.join(',')}`)
    assert.equal(report.counts.error, 0)
    assert.equal(report.summary.cards, 2)
    assert.equal(report.summary.overdueForeshadows, 1)
  })

  await step('audit flags a manuscript with no chapter card', async () => {
    await writeFile(join(root, LAYOUT.chapters, '第003章.md'), '孤儿章节。', 'utf8')
    const project = await loadProject(root)
    const report = audit(project)
    assert.ok(report.issues.some(entry => entry.code === 'CHAPTER_NO_CARD' && entry.message.includes('第 3 章')))
    assert.equal(report.counts.error, 1)
  })

  await step('buildBrief is bounded and carries the sharded material', async () => {
    await rm(join(root, LAYOUT.chapters, '第003章.md'))
    const project = await loadProject(root)
    const text = buildBrief(project, 1, 3500)
    assert.ok(text.includes('# 第 1 章 上下文卡'))
    assert.ok(text.includes('## 上游约束'))
    assert.ok(text.includes('一个记者追查父亲死因'))
    assert.ok(text.includes('借条与身世'))
    assert.ok(text.includes('### 场次细纲'))
    assert.ok(text.includes('雨夜门口'))
    assert.ok(text.includes('D001'))
    assert.ok(text.includes('## 本章规则'))
    assert.ok(!text.includes('四个字段缺一'), 'template notes leaked into the world section')
    assert.ok(!text.includes('。；'), 'double punctuation in the rule line')
    assert.equal(text.split('借条只有在双方都承认时才能兑现').length - 1, 1, 'declared rule duplicated in the world section')
    assert.ok(text.includes('R1'))
    assert.ok(text.includes('02-结构/章/第001章.md'))
    assert.ok(text.length <= 3500 + 40)
  })

  await step('rule cards are parsed, audited, and linked to chapters', async () => {
    const worldPath = join(root, LAYOUT.world)
    const worldText = await readFile(worldPath, 'utf8')
    await writeFile(worldPath, worldText.replace('- 代价：调更早的档案要馆长签字，欠一次人情。', '- 代价：'), 'utf8')

    const cardPath = join(root, LAYOUT.cards, '第001章.md')
    const cardText = await readFile(cardPath, 'utf8')
    await writeFile(cardPath, cardText.replace('- 规则：R1', '- 规则：R1、R9'), 'utf8')

    const project = await loadProject(root)
    assert.equal(project.rules.length, 2)
    assert.equal(project.rules[0].id, 'R1')
    assert.deepEqual(project.rules[0].keywords, ['借条', '兑现', '签名'])

    const report = audit(project)
    const codes = report.issues.map(entry => entry.code)
    assert.ok(codes.includes('RULE_INCOMPLETE'), `codes: ${codes.join(',')}`)
    assert.ok(codes.includes('CARD_RULE_UNKNOWN'), `codes: ${codes.join(',')}`)
    assert.ok(codes.includes('RULE_UNUSED'), `codes: ${codes.join(',')}`)
  })

  await step('card parser tolerates missing optional fields', async () => {
    const parsed = parseChapterCard(9, '# 第 9 章\n\n- 目标：找到母亲\n\n## 场次\n\n1. 客厅')
    assert.equal(parsed.n, 9)
    assert.equal(parsed.goal, '找到母亲')
    assert.equal(parsed.hook, '')
    assert.ok(parsed.scenes.includes('客厅'))
    assert.deepEqual([...impactChapters('第 3–5 章')].sort((a, b) => a - b), [3, 4, 5])
  })
} finally {
  await rm(root, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} test(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall tests passed')
}
