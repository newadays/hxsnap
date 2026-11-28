/**
 * The dictation text rules in public/dictation.js: what each heard phrase becomes in a report
 * field. The browser's speech recognition is not involved; these are the pure functions app.js
 * calls with what it hears.
 */
import { describe, expect, it } from 'vitest';
import '../../public/dictation.js';

type Token = { type: 'text' | 'punct' | 'break' | 'cmd'; text?: string; cmd?: string };
type Chunk = { start: number; end: number; text: string };
const D = (globalThis as unknown as {
	HxDictation: {
		parse(t: string): Token[];
		insert(value: string, caret: number | null, tokens: Token[]): { value: string; caret: number; chunk: Chunk };
		remove(value: string, chunk: Chunk): { value: string; caret: number } | null;
		words(t: string): number;
	};
}).HxDictation;

const say = (value: string, caret: number | null, phrase: string) => D.insert(value, caret, D.parse(phrase));

describe('parse', () => {
	it('splits spoken commands out of the words', () => {
		expect(D.parse('mild cardiomegaly period new paragraph no effusion comma no pneumothorax')).toEqual([
			{ type: 'text', text: 'mild cardiomegaly' },
			{ type: 'punct', text: '.', cmd: undefined },
			{ type: 'break', text: '\n\n', cmd: undefined },
			{ type: 'text', text: 'no effusion' },
			{ type: 'punct', text: ',', cmd: undefined },
			{ type: 'text', text: 'no pneumothorax' },
		]);
	});

	it('recognises the field commands in any case and spacing', () => {
		expect(D.parse('Next  Field').map((t) => t.cmd)).toEqual(['next']);
		expect(D.parse('delete that').map((t) => t.cmd)).toEqual(['undo']);
		expect(D.parse('stop dictating').map((t) => t.cmd)).toEqual(['stop']);
	});

	it('keeps "colon" as a word: in a report it is usually the organ', () => {
		expect(D.parse('the colon is unremarkable')).toEqual([{ type: 'text', text: 'the colon is unremarkable' }]);
	});

	it('does not treat parts of words as commands', () => {
		expect(D.parse('periodic follow-up')).toEqual([{ type: 'text', text: 'periodic follow-up' }]);
	});
});

describe('insert', () => {
	it('starts an empty field with a capital and joins later phrases with a space', () => {
		let r = say('', null, 'no acute intracranial hemorrhage period');
		expect(r.value).toBe('No acute intracranial hemorrhage.');
		r = say(r.value, r.caret, 'ventricles are normal in size period');
		expect(r.value).toBe('No acute intracranial hemorrhage. Ventricles are normal in size.');
	});

	it('handles new lines and paragraphs, and capitalises after them', () => {
		expect(say('', null, 'liver normal new line spleen normal new paragraph impression colon normal').value).toBe(
			'Liver normal\nSpleen normal\n\nImpression colon normal',
		);
	});

	it('inserts at the cursor and never replaces what is already there', () => {
		const typed = 'Lungs are clear. Heart size is normal.';
		const r = say(typed, 'Lungs are clear.'.length, 'no pleural effusion period');
		expect(r.value).toBe('Lungs are clear. No pleural effusion. Heart size is normal.');
		expect(r.value.replace(' No pleural effusion.', '')).toBe(typed);
	});

	it('adds a space before following text when dictating into the middle of a word run', () => {
		expect(say('Findings unremarkable', 'Findings'.length, 'are').value).toBe('Findings are unremarkable');
	});

	it('lowercases the capital Safari puts on a phrase that carries on a sentence', () => {
		let r = say('', null, 'I want to add a note about how to');
		r = say(r.value, r.caret, 'Investigate the MRI images');
		expect(r.value).toBe('I want to add a note about how to investigate the MRI images');
		expect(say('Mild edema,', null, 'Resolving').value).toBe('Mild edema, resolving');
		expect(say('Mild edema', null, 'A small effusion').value).toBe('Mild edema a small effusion');
	});

	it('keeps "I", acronyms and sequence names, and capitals after a full stop or a colon', () => {
		expect(say('Compared with the prior', null, 'MRI there is no change').value).toBe('Compared with the prior MRI there is no change');
		expect(say('Increased signal on', null, 'T2 images').value).toBe('Increased signal on T2 images');
		expect(say('As discussed', null, "I'm concerned").value).toBe("As discussed I'm concerned");
		expect(say('No change.', null, 'Stable').value).toBe('No change. Stable');
		expect(say('Impression:', null, 'Normal').value).toBe('Impression: Normal');
	});

	it('keeps punctuation the recogniser already wrote', () => {
		expect(say('Mild edema', null, ', resolving.').value).toBe('Mild edema, resolving.');
	});
});

describe('delete that', () => {
	it('removes only the last dictated chunk, and only while it is unchanged', () => {
		const first = say('Typed by hand.', null, 'dictated sentence period');
		expect(first.value).toBe('Typed by hand. Dictated sentence.');
		expect(D.remove(first.value, first.chunk)).toEqual({ value: 'Typed by hand.', caret: 'Typed by hand.'.length });
		expect(D.remove(first.value + ' edited', { ...first.chunk, start: 0, end: first.chunk.text.length })).toBeNull();
	});
});

describe('words', () => {
	it('counts dictated words for the activity log', () => {
		expect(D.words('No acute infarct.\n\nVentricles normal.')).toBe(5);
	});
});
