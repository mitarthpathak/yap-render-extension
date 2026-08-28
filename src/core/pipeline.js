/**
 * Thin pipeline helpers shared by the app and the extension. The heavy lifting
 * (speech recognition, 3D animation) lives at the edges; this module only owns
 * the deterministic middle: English text -> ISL gloss tokens -> per-token plan
 * describing whether each token has a dedicated sign or will be fingerspelled.
 */

import { textToGloss } from './textToGloss.js';
import * as words from './animations/words.js';

const wordAnimations = words;

/**
 * @param {string} text
 * @returns {{ tokens: string[], plan: Array<{ token: string, supported: boolean }> }}
 */
export function analyzePhrase(text) {
  const { tokens } = textToGloss(text || '');
  const plan = tokens.map((token) => ({
    token,
    supported: Boolean(wordAnimations[token.toUpperCase()]),
  }));
  return { tokens, plan };
}

export { textToGloss };
