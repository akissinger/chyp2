import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { parser } from '../lib/parser.ts';
import { ChypReader } from '../lib/reader.ts';
import { LetPart, State } from '../lib/state.ts';
import { graphToTerm } from '../lib/term.ts';

/** Read and evaluate `let t = <term>`, in a context with generators m, f, and g */
function readLet(term: string): LetPart {
    const source = `gen m : 2 -> 1\ngen f : 1 -> 1\ngen g : 1 -> 1\nlet t = ${term}`;
    const state = new State();
    new ChypReader(state).readSource(source, parser.parse(source));
    state.evalAll();
    assert.deepEqual(state.errors.map(e => e.message), []);
    const part = state.parts[3];
    assert.ok(part instanceof LetPart);
    return part;
}

describe('reading permutations', () => {
    it('reads a bare "sw" as "sw[1, 0]"', () => {
        for (const term of ['sw', 'sw[1, 0]']) {
            const g = readLet(term).lhs!;
            const [i0, i1] = g.inputs();
            assert.deepEqual(g.outputs(), [i1, i0], term);
        }
    });

    it('writes swaps as "sw"', () => {
        assert.equal(readLet('sw[1, 0] ; m').term.toString(), 'sw ; m');
        assert.equal(readLet('sw ; m').term.toString(), 'sw ; m');
        assert.equal(readLet('f * sw * g').term.toString(), 'f * sw * g');
        assert.equal(readLet('(sw ; m) * f').term.toString(), '(sw ; m) * f');
    });

    it('keeps the indices of other permutations', () => {
        assert.equal(readLet('sw[2, 0, 1]').term.toString(), 'sw[2, 0, 1]');
        assert.equal(readLet('sw[0, 1] ; m').term.toString(), 'sw[0, 1] ; m');
    });

    it('round trips a swap through a graph', () => {
        assert.equal(graphToTerm(readLet('sw ; m').lhs!).toString(), 'sw ; m');
    });
});
