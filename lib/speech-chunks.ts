// Send a complete Urdu sentence as soon as its punctuation arrives; if a
// sentence is still growing, hand TTS a natural first 8-12-word phrase.
const EARLY_WORDS = 8;
const SENTENCE_END = /[۔؟.!?]+[”’»")]*(?=\s|$)/gu;

export function takeSpeechChunk(text: string, finished: boolean): { text: string; consumed: number } | null {
  SENTENCE_END.lastIndex = 0;
  const sentence = SENTENCE_END.exec(text);
  if (sentence) {
    const end = SENTENCE_END.lastIndex;
    return { text: text.slice(0, end).trim(), consumed: end };
  }

  // Don't ship a fragment just because a provider's token ended mid-word.
  const words = [...text.matchAll(/\S+/gu)];
  if (words.length >= EARLY_WORDS) {
    const end = words[EARLY_WORDS - 1].index! + words[EARLY_WORDS - 1][0].length;
    return { text: text.slice(0, end).trim(), consumed: end };
  }

  const tail = text.trim();
  return finished && tail ? { text: tail, consumed: text.length } : null;
}
