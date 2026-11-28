import {createFixedBoardRunner} from './ai-v3-fixed-board.js';

// Preserve the original sphere-only entry point for callers with a routed manifest.
export function createSphere5Runner(manifest,open) {
 return createFixedBoardRunner({sha256:manifest.sha256,compact:manifest.compact,sphere5:manifest.sphere5},open);
}
