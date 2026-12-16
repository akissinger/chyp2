// chyp - An interactive theorem prover for string diagrams
// Copyright (C) 2022 - Aleks Kissinger
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import loadHighs from 'highs';
import type { Highs } from 'highs';
import { Graph } from './graph.ts';
import { layerDecomp } from './term.ts';

/** Weight for keeping neighbouring boxes/boundaries close, relative to straightening wires */
const GAP_WEIGHT = 0.1;

let highsPromise: Promise<Highs> | null = null;

/** Load the HiGHS WebAssembly module on first use, and share it between all layouts */
function getHighs(): Promise<Highs> {
    highsPromise ??= loadHighs().catch(e => {
        highsPromise = null; // allow a later layout to retry
        throw e;
    });
    return highsPromise;
}

/** The y-offset, relative to the centre of a box, of the i-th of n wires attached to one side */
function wireShift(i: number, n: number): number {
    return n <= 1 ? 0 : i / (n - 1) - 0.5;
}

/**
 * A linear program for choosing y-coordinates.
 *
 * The first `numPositions` columns are the (unbounded) y-coordinates. Absolute values in
 * the objective are encoded using extra non-negative columns.
 */
class PositionProblem {
    private colCost: number[];
    private colLower: number[];
    private rowLower: number[] = [];
    private rowUpper: number[] = [];
    private starts: number[] = [0];
    private indices: number[] = [];
    private values: number[] = [];
    private numPositions: number;

    constructor(numPositions: number) {
        this.numPositions = numPositions;
        this.colCost = new Array<number>(numPositions).fill(0);
        this.colLower = new Array<number>(numPositions).fill(-Infinity);
    }

    private addRow(entries: [col: number, value: number][], lower: number, upper: number): void {
        for (const [col, value] of entries) {
            this.indices.push(col);
            this.values.push(value);
        }
        this.starts.push(this.indices.length);
        this.rowLower.push(lower);
        this.rowUpper.push(upper);
    }

    /** Require y[b] - y[a] >= dist, where dist >= 0, and add GAP_WEIGHT * |y[b] - y[a]| to the objective */
    separate(a: number, b: number, dist: number): void {
        if (a === b) return; // e.g. a vertex occurring twice in a row as an input
        this.addRow([[b, 1], [a, -1]], dist, Infinity);
        // the constraint makes the difference non-negative, so there is no need to encode |.|
        this.colCost[b] += GAP_WEIGHT;
        this.colCost[a] -= GAP_WEIGHT;
    }

    /** Add |(y[a] + shiftA) - (y[b] + shiftB)| to the objective */
    align(a: number, shiftA: number, b: number, shiftB: number): void {
        // write the difference as pos - neg with pos, neg >= 0, and minimise pos + neg
        const pos = this.colCost.length;
        const neg = pos + 1;
        this.colCost.push(1, 1);
        this.colLower.push(0, 0);
        const rhs = shiftB - shiftA;
        this.addRow([[a, 1], [b, -1], [pos, -1], [neg, 1]], rhs, rhs);
    }

    /** Solve the problem, returning the y-coordinates, or null if no optimal solution was found */
    solve(highs: Highs): Float64Array | null {
        const numCols = this.colCost.length;
        const numRows = this.rowLower.length;
        return highs.withModel({
            numCols,
            numRows,
            colCost: this.colCost,
            colLower: this.colLower,
            colUpper: new Array<number>(numCols).fill(Infinity),
            rowLower: this.rowLower,
            rowUpper: this.rowUpper,
            matrix: {
                format: 'csr',
                numRows,
                numCols,
                starts: this.starts,
                indices: this.indices,
                values: this.values,
            },
        }, model => {
            // There are usually many optimal solutions. An interior point method finds one in the
            // middle of them, whereas presolve, simplex, and crossover all favour extreme ones,
            // which look lopsided.
            model.options.set({
                output_flag: false,
                solver: 'ipm',
                presolve: 'off',
                run_crossover: 'off',
            });
            model.run();

            // very occasionally, this stops just short of optimality, so fall back on simplex
            const { optimal } = highs.constants.modelStatus;
            if (model.getModelStatus() !== optimal) {
                model.clearSolver();
                model.options.set({ solver: 'simplex', presolve: 'choose' });
                model.run();
                if (model.getModelStatus() !== optimal) return null;
            }
            return model.getSolution().colValue.slice(0, this.numPositions);
        });
    }
}

/**
 * A layout based on `layerDecomp` and convex optimisation.
 *
 * Vertices and edges are placed in layers according to `layerDecomp`. Their y-coordinates
 * are chosen by convex optimisation to try to make connections as straight as possible
 * subject to the constraints that inputs and outputs must be in order and at least 1.0
 * apart, and edges must be in order and not overlapping.
 *
 * This is asynchronous because the solver is loaded on first use. The graph is not touched
 * until the solver is available, and is then laid out in one go. Note `layerDecomp` can
 * modify `g` by introducing extra vertices and identity boxes.
 */
export async function convexLayout(g: Graph, force: boolean = false): Promise<void> {
    if (g.laidOut && !force) return;
    const highs = await getHighs();
    // the graph could have been laid out by another call while we were waiting
    if (g.laidOut && !force) return;

    const eLayers = layerDecomp(g);

    // initialise x-coordinates and rough y-coordinates
    let x = -(eLayers.length + 1) * 1.5;

    const placeVertices = (vs: number[], vx: number) => {
        for (const [i, v] of vs.entries()) {
            const vd = g.vertexData(v);
            vd.x = vx;
            vd.y = i - (vs.length - 1) / 2;
        }
    };

    placeVertices(g.inputs(), x + 1.5);
    x += 3.0;

    for (const eLayer of eLayers) {
        for (const [i, e] of eLayer.entries()) {
            const ed = g.edgeData(e);
            ed.x = x;
            ed.y = 2 * i - (eLayer.length - 1);
        }
        placeVertices(eLayer.flatMap(e => g.target(e)), x + 0.7);
        x += 3.0;
    }

    placeVertices(g.outputs(), x - 1.5);
    g.laidOut = true;

    if (g.numVertices() === 0 || g.numEdges() === 0) return;

    // solve for better y-coordinates using convex optimisation

    // maintain tables from vertex/edge names to variable indices
    const vtab = new Map([...g.vertices()].map((v, i) => [v, i]));
    const etab = new Map([...g.edges()].map((e, i) => [e, vtab.size + i]));
    const problem = new PositionProblem(vtab.size + etab.size);

    for (const vList of [g.inputs(), g.outputs()]) {
        for (let i = 0; i < vList.length - 1; i++) {
            problem.separate(vtab.get(vList[i])!, vtab.get(vList[i + 1])!, 1);
        }
    }

    for (const eLayer of eLayers) {
        for (let i = 0; i < eLayer.length - 1; i++) {
            const [e1, e2] = [eLayer[i], eLayer[i + 1]];
            const dist = (g.edgeData(e1).boxSize() + g.edgeData(e2).boxSize()) * 0.5;
            problem.separate(etab.get(e1)!, etab.get(e2)!, dist);
        }
    }

    // each wire runs from its in-edge (or itself, for inputs) to its out-edge (or itself, for outputs)
    for (const [v, vi] of vtab) {
        let [pos1, shift1] = [vi, 0];
        let [pos2, shift2] = [vi, 0];

        const [inEdge] = g.inEdges(v);
        if (inEdge !== undefined) {
            const t = g.target(inEdge);
            [pos1, shift1] = [etab.get(inEdge)!, wireShift(t.indexOf(v), t.length)];
        }

        const [outEdge] = g.outEdges(v);
        if (outEdge !== undefined) {
            const s = g.source(outEdge);
            [pos2, shift2] = [etab.get(outEdge)!, wireShift(s.indexOf(v), s.length)];
        }

        if (pos1 !== pos2) problem.align(pos1, shift1, pos2, shift2);
    }

    const ys = problem.solve(highs);
    if (!ys) {
        console.warn('Could not optimise graph layout, using approximate positions.');
        return;
    }

    for (const [v, i] of vtab) g.vertexData(v).y = ys[i];
    for (const [e, i] of etab) {
        const ed = g.edgeData(e);
        ed.y = ys[i];

        // the positions of interior vertices are not part of the optimisation problem, so just
        // place them next to their in-edge
        for (const [j, v] of ed.t.entries()) {
            if (!g.isBoundary(v)) g.vertexData(v).y = ed.y + wireShift(j, ed.t.length);
        }
    }

    // centre the result vertically
    let min = Infinity;
    let max = -Infinity;
    for (const v of g.vertices()) {
        min = Math.min(min, g.vertexData(v).y);
        max = Math.max(max, g.vertexData(v).y);
    }
    const yShift = (min + max) / 2;
    for (const v of g.vertices()) g.vertexData(v).y -= yShift;
    for (const e of g.edges()) g.edgeData(e).y -= yShift;
}
