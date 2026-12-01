/**
 * Where a note's cited words are (public/cites.js), for the source drawer's highlights: each
 * line that cites a note must get a mark it can jump to, even when lines quote the same words.
 */
import { describe, expect, it } from 'vitest';
import '../../public/cites.js';

type Mark = { a: number; b: number; lines: number[] };
const C = (globalThis as unknown as { HxCites: { marks(text: string, cites: { text: string; quote?: string }[]): { marks: Mark[]; found: boolean[] } } }).HxCites;
const NOTE = 'PMH: GERD.\nALLERGIES: NKDA\nPROCEDURE: Laparoscopic left\nadrenalectomy, 03/14/2021.';
const words = (m: Mark) => NOTE.slice(m.a, m.b);

describe('cited passages in a note', () => {
	it('finds a quote whatever its case, punctuation or line breaks, and a quote in pieces', () => {
		const { marks, found } = C.marks(NOTE, [{ text: 'L adrenalectomy', quote: 'laparoscopic left adrenalectomy' }, { text: 'GERD', quote: 'PMH: GERD … NKDA' }]);
		expect(found).toEqual([true, true]);
		expect(marks.map(words)).toEqual(['PMH: GERD', 'NKDA', 'Laparoscopic left\nadrenalectomy']);
	});

	it('gives every line a mark when two lines quote the same or overlapping words', () => {
		const cites = [
			{ text: 'Adrenalectomy', quote: 'Laparoscopic left adrenalectomy' },
			{ text: 'Left side', quote: 'left adrenalectomy, 03/14/2021' },
			{ text: 'Same words again', quote: 'Laparoscopic left adrenalectomy' },
		];
		const { marks, found } = C.marks(NOTE, cites);
		expect(found).toEqual([true, true, true]);
		expect(marks).toHaveLength(1);
		expect(words(marks[0])).toBe('Laparoscopic left\nadrenalectomy, 03/14/2021');
		expect(marks[0].lines.sort()).toEqual([0, 1, 2]);
	});

	it('reports a line whose words are not in the note, and falls back to the name without a quote', () => {
		const { marks, found } = C.marks(NOTE, [{ text: 'Nephrectomy', quote: 'right nephrectomy' }, { text: 'GERD · since 2015' }]);
		expect(found).toEqual([false, true]);
		expect(marks.map(words)).toEqual(['GERD']);
	});
});
