import { Graph } from './graph.ts';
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
export declare function convexLayout(g: Graph, force?: boolean): Promise<void>;
