import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { Graph } from '../lib/graph.ts';
import { convexLayout } from '../lib/layout.ts';

const EPS = 1e-4;

const m = () => Graph.gen('m', 2, 1);
const n = () => Graph.gen('n', 1, 2);
const u = () => Graph.gen('u', 0, 1);
const id = () => Graph.identity();

function assertClose(actual: number, expected: number, message?: string) {
    assert.ok(Math.abs(actual - expected) < EPS, `${message ?? 'value'}: expected ${expected}, got ${actual}`);
}

/** Check the constraints every layout should satisfy: ordered boundaries and non-overlapping boxes */
function assertValidLayout(g: Graph) {
    for (const vs of [g.inputs(), g.outputs()]) {
        for (let i = 0; i < vs.length - 1; i++) {
            assert.ok(g.vertexData(vs[i + 1]).y - g.vertexData(vs[i]).y >= 1 - EPS, 'boundary spacing');
        }
    }

    const layers = new Map<number, number[]>();
    for (const e of g.edges()) {
        const x = g.edgeData(e).x;
        layers.set(x, [...(layers.get(x) ?? []), e]);
    }
    for (const layer of layers.values()) {
        const eds = layer.map(e => g.edgeData(e)).sort((a, b) => a.y - b.y);
        for (let i = 0; i < eds.length - 1; i++) {
            const dist = (eds[i].boxSize() + eds[i + 1].boxSize()) / 2;
            assert.ok(eds[i + 1].y - eds[i].y >= dist - EPS, 'box spacing');
        }
    }
}

describe('convexLayout()', () => {
    it('handles the empty graph', async () => {
        const g = new Graph();
        await convexLayout(g);
        assert.equal(g.numVertices(), 0);
    });

    it('lays out a single box', async () => {
        const g = m();
        await convexLayout(g);
        const [e] = g.edges();
        assertClose(g.edgeData(e).y, 0);
        assertClose(g.vertexData(g.inputs()[0]).y, -0.5);
        assertClose(g.vertexData(g.inputs()[1]).y, 0.5);
        assertClose(g.vertexData(g.outputs()[0]).y, 0);
    });

    it('draws wires straight when possible', async () => {
        // n * id ; id * m
        const g = n().tensor(id()).compose(id().tensor(m()));
        await convexLayout(g);
        assertValidLayout(g);
        const yOf = (value: string) =>
            [...g.edges()].map(e => g.edgeData(e)).find(ed => ed.value === value)!.y;
        assertClose(yOf('m') - yOf('n'), 1);
        const [i0, i1] = g.inputs().map(v => g.vertexData(v).y);
        assertClose(yOf('n'), i0);
        assertClose(yOf('m') + 0.5, i1);
    });

    it('prefers a centred solution when several are optimal', async () => {
        // sw ; m
        const g = Graph.perm([1, 0]).compose(m());
        await convexLayout(g);
        const [e] = g.edges();
        assertClose(g.edgeData(e).y, 0);
        for (const v of g.inputs()) assertClose(Math.abs(g.vertexData(v).y), 0.5);
    });

    it('keeps boxes and boundaries apart', async () => {
        const graphs = [
            m().tensor(id()).tensor(id()).compose(m().tensor(id())).compose(m()),
            u().tensor(n()).tensor(id()).compose(m().tensor(m())),
            n().tensor(n()).compose(id().tensor(Graph.perm([1, 0])).tensor(id())).compose(m().tensor(m())),
            m().tensor(m()).tensor(m()),
        ];
        for (const g of graphs) {
            await convexLayout(g);
            assertValidLayout(g);
        }
    });

    it('only lays out a graph once, unless forced', async () => {
        const g = m();
        await Promise.all([convexLayout(g), convexLayout(g)]);
        const vd = g.vertexData(g.outputs()[0]);
        vd.y = 42;
        await convexLayout(g);
        assert.equal(vd.y, 42);
        await convexLayout(g, true);
        assertClose(vd.y, 0);
    });
});
