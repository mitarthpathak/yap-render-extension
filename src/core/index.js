/** Framework-agnostic Yap & Render core, shared by the Next.js app and the extension. */
export { SignEngine } from './signEngine.js';
export { analyzePhrase } from './pipeline.js';
export { textToGloss, SUPPORTED_SIGNS, lemmatizeWord } from './textToGloss.js';
export { getDictionaryGloss, ISL_GLOSS_DICTIONARY, DICTIONARY_COUNTS } from './glossDictionary.js';
