import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { inlineText } from '../../src/lib/normalize'
import { copyText } from '../../src/lib/clipboard'
import { formatReferences, parseReference } from '../../src/lib/references'
import ScriptureChapter from '../../src/components/ScriptureChapter.vue'
import ReaderSettings from '../../src/components/ReaderSettings.vue'
import type { BibleBook } from '../../src/lib/types'
import { importUsj, type UsjNode } from '../../scripts/import-usj'
import { defaults } from '../../src/lib/persistence'
import assets from '../../src/data/bsb-assets.json'
const book = (id: string): BibleBook =>
	JSON.parse(
		readFileSync(`public${(assets as Record<string, string>)[id]}`, 'utf8'),
	) as BibleBook
const chapter = book('jhn').chapters[2]!
const node = (type: string, marker: string, content: (UsjNode | string)[] = []): UsjNode => ({ type, marker, content })
const chapterFrom = (content: UsjNode[]) => importUsj({ type: 'USJ', content: [{ type: 'chapter', number: '1' }, ...content] }, 'gen', 'Genesis').chapters[0]!
const milestone: UsjNode = { type: 'verse', marker: 'v', number: '1' }
describe('Scripture semantic normalization', () => {
	it('preserves a verse that continues across paragraphs and poetry', () => {
		const data = chapterFrom([
			node('para', 'p', [milestone, 'In ', node('char', 'it', ['the beginning']), '.']),
			node('para', 'q2', ['God created.']),
			node('para', 'p', [{ type: 'verse', number: '2' }, 'Next.']),
		])
		expect(data.blocks[0]!.fragments[0]!.id).toBe('gen.1.1')
		expect(data.blocks[1]!.fragments[0]!.id).toBe('gen.1.1')
		expect(data.blocks[1]!.kind).toBe('poetry')
		expect(data.blocks[1]!.indent).toBe(2)
		expect(data.blocks[0]!.fragments[0]!.nodes[1]!.kind).toBe('em')
	})
	it('preserves Psalm verse markers inside source descriptive headings', () => {
		const c = book('psa').chapters[2]!
		expect(c.blocks.find(b => b.kind === 'heading' && b.fragments.some(f => f.number === 1))).toBeDefined()
		expect(c.blocks.find(b => b.kind === 'poetry')!.fragments[0]!.id).toBe('psa.3.1')
	})
	it('preserves emphasis, small caps, source note markers and note content', () => {
		const c = chapterFrom([node('para', 'p', [milestone, node('char', 'sc', ['LORD']), ' ', node('char', 'it', ['word']), { type: 'note', marker: 'f', caller: 'a', content: ['Note ', node('char', 'it', ['italic'])] }])])
		const nodes = c.blocks[0]!.fragments[0]!.nodes
		expect(nodes.map(n => n.kind)).toEqual(['smallcaps', 'text', 'em', 'note'])
		expect(inlineText(nodes)).toBe('LORD word')
		expect(inlineText(nodes, true)).toBe('LORD wordNote italic')
		expect(nodes.at(-1)).toMatchObject({ marker: 'a' })
	})
	it('rejects unsupported source markup and never forwards arbitrary attributes', () => {
		expect(() => chapterFrom([node('para', 'p', [milestone, node('script', 'evil', ['bad()'])])])).toThrow('Unsupported inline')
		const c = chapterFrom([{ ...node('para', 'p', [milestone, 'Text']), ...{ onclick: 'bad()', href: 'javascript:bad()' } }])
		expect(JSON.stringify(c)).not.toMatch(/bad|evil|onclick|href/)
		expect(inlineText(c.blocks[0]!.fragments[0]!.nodes)).toBe('Text')
	})
})
describe('plain-text Scripture copying', () => {
	it('copies skipped verses as John 3:16, 18–19 with subsequent inline numbers', () => {
		const p = parseReference('John3:19,16,18')!
		const text = copyText(p.verses, [chapter])
		expect(text).toMatch(/^For God so loved/)
		expect(text).toContain('¹⁸ Whoever believes')
		expect(text).toContain('¹⁹ And this is the verdict')
		expect(text).toMatch(/^[^\n]+ John 3:16, 18–19 BSB$/)
		expect(text).not.toContain('16 For')
		expect(text).not.toContain('God’s Love for the World')
	})
	it('joins selected text into one paragraph without putting every verse on its own line', () => {
		const text = copyText(
			parseReference('John3:16-18')!.verses,
			[chapter],
		)
		expect(text).toMatch(/¹⁷ For God/)
		expect(text).not.toMatch(/\n¹⁷ /)
	})
	it.each(['Genesis1:31', 'Genesis1:26-31'])('flattens source paragraph breaks when copying %s', (reference) => {
		const text = copyText(parseReference(reference)!.verses, [book('gen').chapters[0]!])
		const lines = text.split('\n')
		expect(lines).toHaveLength(1)
		expect(lines[0]).toContain('And God looked upon all that He had made')
		expect(lines[0]).toContain('And there was evening, and there was morning — the sixth day.')
	})
	it('flattens poetry and excludes notes and section headings', () => {
		const c = book('psa').chapters[22]!
		const text = copyText(parseReference('Psalm23:1-6')!.verses, [c])
		expect(text).toMatch(/^The LORD is my shepherd/)
		expect(text).toContain('² He makes me lie down')
		expect(text.split('\n')).toHaveLength(1)
		expect(text).not.toContain('A Psalm of David')
	})
	it('numbers a split semantic verse only once', () => {
		const c = book('gen').chapters[0]!
		const text = copyText(parseReference('Gen1:26-28')!.verses, [c])
		expect(text.match(/²⁷ /g)).toHaveLength(1)
		expect(text).not.toContain('Cited in Matthew')
	})
})
describe('Copy and Share formatting', () => {
	const formats = [true, false].flatMap((includeVerseNumbers) =>
		[true, false].flatMap((boldReference) =>
			[true, false].map((superscriptNumbers) => ({ ...defaults, includeVerseNumbers, boldReference, superscriptNumbers })),
		),
	)
	it.each(formats)('formats skipped verses with %j', (format) => {
		const refs = parseReference('John3:19,16,18')!.verses
		const text = copyText(refs, [chapter], format)
		expect(text).toMatch(/^For God so loved/)
		const prefix = format.superscriptNumbers ? '¹⁸' : '18'
		expect(text.includes(`${prefix} Whoever believes`)).toBe(format.includeVerseNumbers)
		expect(text).not.toContain('16 For God')
		expect(text).not.toContain('¹⁶ For God')
		expect(text.endsWith(format.boldReference ? '**John 3:16, 18–19 BSB**' : 'John 3:16, 18–19 BSB')).toBe(true)
		expect(text.includes('**')).toBe(format.boldReference)
		if (!format.includeVerseNumbers) expect(text.slice(0, text.indexOf('John 3:'))).not.toMatch(/[0-9⁰¹²³⁴⁵⁶⁷⁸⁹]/)
		expect(text).not.toMatch(/\n|God’s Love for the World/)
	})
	it.each([true, false])('links the full reference with bold set to %s', (boldReference) => {
		const refs = parseReference('John3:16,18')!.verses
		const url = 'https://bible.example/instant-bible/John/3/16,18'
		const text = copyText(refs, [chapter], { ...defaults, boldReference, linkReference: true }, url)
		const label = boldReference ? '**John 3:16, 18 BSB**' : 'John 3:16, 18 BSB'
		expect(text.endsWith(` [${label}](${url})`)).toBe(true)
	})
	it.each([
		'Genesis1:1', 'John3:16', 'Genesis1:26-28', 'Psalm23:1-6',
		'John3:36-4:2', 'John21:25;Acts1:1-2', 'Psalm119:99-101',
	])('preserves semantic prose and references for %s', (reference) => {
		const refs = parseReference(reference)!.verses
		const chapters = [...new Map(refs.map((r) => [`${r.book}.${r.chapter}`, book(r.book).chapters[r.chapter - 1]!])).values()]
		const unnumbered = copyText(refs, chapters, { ...defaults, includeVerseNumbers: false, superscriptNumbers: false })
		const text = copyText(refs, chapters, { ...defaults, boldReference: true })
		const label = `${formatReferences(refs)} BSB`
		const prose = text.slice(0, -` **${label}**`.length)
		expect(prose.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+ /g, '')).toBe(unnumbered.slice(0, -` ${label}`.length))
		expect(prose.match(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+ /g) ?? []).toHaveLength(refs.length - 1)
		expect(text).toContain(`**${label}**`)
		expect(text).not.toMatch(/\n|Cited in Matthew|A Psalm of David/)
		if (reference === 'Psalm119:99-101') {
			expect(text).toContain('¹⁰⁰ ')
			expect(text).toContain('¹⁰¹ ')
		}
	})
	it('updates accessible formatting checkboxes and retains disabled superscripts', async () => {
		vi.stubGlobal('__APP_VERSION__', '0.1.0')
		vi.stubGlobal('__BUILD_SHA__', 'test')
		const w = mount(ReaderSettings, { props: { modelValue: { ...defaults } } })
		for (const [label, key] of [
			['Include verse numbers', 'includeVerseNumbers'],
			['Bold reference (md)', 'boldReference'],
			['Superscript numbers', 'superscriptNumbers'],
			['Link reference (md)', 'linkReference'],
		] as const) {
			const checkbox = w.findAll('label').find((row) => row.text() === label)!.find('input')
			await checkbox.setValue(!defaults[key])
			expect(w.emitted('update:modelValue')!.at(-1)![0]).toEqual({ ...defaults, [key]: !defaults[key] })
		}
		await w.setProps({ modelValue: { ...defaults, superscriptNumbers: false } })
		await w.setProps({ modelValue: { ...defaults, includeVerseNumbers: false, superscriptNumbers: true } })
		const superscript = w.findAll('label').find((row) => row.text() === 'Superscript numbers')!.find('input')
		expect(superscript.attributes('disabled')).toBeDefined()
		expect((superscript.element as HTMLInputElement).checked).toBe(true)
		await w.setProps({ modelValue: { ...defaults, superscriptNumbers: true } })
		expect(superscript.attributes('disabled')).toBeUndefined()
		expect((superscript.element as HTMLInputElement).checked).toBe(true)
	})
})
describe('semantic Scripture rendering', () => {
	it('keeps paragraphs inline, displays every verse number including verse 1, and renders headings', () => {
		const w = mount(ScriptureChapter, {
			props: {
				chapter,
				selected: new Set<string>(),
			},
		})
		expect(w.findAll('.verse-number')).toHaveLength(36)
		expect(w.find('.verse-number').text()).toBe('1')
		expect(w.find('h3').exists()).toBe(true)
		expect(w.find('p .verse + .verse').exists()).toBe(true)
		expect(w.findAll('p').length).toBeLessThan(36)
	})
	it.each([3, 23])('places Psalm %i verse 1 on Scripture rather than its descriptive heading', (number) => {
		const data = book('psa').chapters[number - 1]!
		const source = JSON.stringify(data)
		const w = mount(ScriptureChapter, {
			props: {
				chapter: data,
				selected: new Set([`psa.${number}.1`]),
			},
		})
		expect(w.findAll('h3 .verse-number')).toHaveLength(0)
		expect(w.findAll('h3 [data-verse]')).toHaveLength(0)
		expect(
			w.findAll('h3').some((heading) => heading.text().includes('A Psalm of David')),
		).toBe(true)
		const fragments = w.findAll(`[data-verse="psa.${number}.1"]`)
		expect(fragments[0]!.find('.verse-number').text()).toBe('1')
		expect(w.findAll('[aria-label="Verse 1"]')).toHaveLength(1)
		expect(
			fragments.every(
				(fragment) =>
					fragment.classes().includes('selected'),
			),
		).toBe(true)
		expect(JSON.stringify(data)).toBe(source)
	})
	it('selects every fragment of an entire semantic verse without cards', () => {
		const w = mount(ScriptureChapter, {
			props: {
				chapter: book('gen').chapters[0]!,
				selected: new Set(['gen.1.27']),
			},
		})
		expect(w.findAll('.selected')).toHaveLength(3)
		expect(
			w.findAll('.selected').every((f) => f.element.tagName === 'SPAN'),
		).toBe(true)
	})
	it('renders poetry indentation and a clear new-book heading', () => {
		const w = mount(ScriptureChapter, {
			props: {
				chapter: book('psa').chapters[22]!,
				selected: new Set<string>(),
			},
		})
		expect(w.find('.poetry.indent-2').exists()).toBe(true)
		const start = mount(ScriptureChapter, {
			props: {
				chapter: book('gen').chapters[0]!,
				selected: new Set<string>(),
			},
		})
		expect(start.find('h1').text()).toBe('Genesis')
	})
	it('emits an accessible footnote without selecting a verse', async () => {
		const w = mount(ScriptureChapter, {
			props: {
				chapter: book('gen').chapters[0]!,
				selected: new Set<string>(),
			},
		})
		const marker = w.find('button.note-marker')
		expect(marker.attributes('aria-label')).toContain('Footnote')
		await marker.trigger('click')
		expect(w.emitted('note')).toHaveLength(1)
	})
	it('exposes discrete settings and attribution', async () => {
		vi.stubGlobal('__APP_VERSION__', '0.1.0')
		vi.stubGlobal('__BUILD_SHA__', 'test')
		const w = mount(ReaderSettings, {
			props: {
				modelValue: defaults,
			},
		})
		const b = w.findAll('button').find((b) => b.text() === 'Dark')!
		await b.trigger('click')
		expect(w.emitted('update:modelValue')?.[0]?.[0]).toMatchObject({
			theme: 'dark',
		})
		expect(w.findAll('button[aria-label^="Text size"]')).toHaveLength(6)
		expect(w.text()).toContain('BSB Publishing')
		expect(w.text()).not.toContain('Scripture via')
		expect(w.text()).toContain('v0.1.0 · test')
	})
})
