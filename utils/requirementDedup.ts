/**
 * Removes repeated requirement blocks (for example the same user story pasted
 * twice, possibly under a different ID) before a document is split into AI
 * sections. Duplicates multiplied the sections sent to the model, the cases it
 * returned and the processing time, so a document with repeated stories could
 * keep test case generation loading for more than 15 minutes.
 */

const BLOCK_BOUNDARY = /(?=^\s*(?:#{1,3}\s+|User\s*Story\b|US[-_ ]?\d+\b|Story\s*\d+\b|Epic\b|Feature\b|Scenario\b)\s*)/im;

/** Comparison key: identifiers, numbering, punctuation and spacing do not count. */
export const normalizeRequirementBlock = (block: string): string =>
  block
    .toLowerCase()
    .replace(/^\s*(?:#{1,6}\s*)?(?:user\s*story|us|story|epic|feature|scenario|req(?:uirement)?)\s*[-_#:]?\s*[a-z]*[-_]?\d+(?:\.\d+)*\s*[:.)-]?/i, '')
    .replace(/\b(?:us|req|story)[-_ ]?\d+\b/g, '')
    .replace(/^\s*\d+(?:\.\d+)*[.)]\s*/gm, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export interface RequirementDedupResult {
  text: string;
  removedBlocks: number;
}

const splitParagraphs = (text: string) => text.split(/\n\s*\n/);

export const removeDuplicateRequirementBlocks = (text: string, minBlockLength = 40): RequirementDedupResult => {
  const source = String(text || '');
  if (!source.trim()) return { text: source, removedBlocks: 0 };

  const seen = new Set<string>();
  let removedBlocks = 0;
  const keepUnique = (block: string): boolean => {
    const key = normalizeRequirementBlock(block);
    if (key.length < minBlockLength) return true;
    if (seen.has(key)) {
      removedBlocks += 1;
      return false;
    }
    seen.add(key);
    return true;
  };

  // 1. Whole user-story / section blocks.
  const blocks = source.split(BLOCK_BOUNDARY);
  const uniqueBlocks = blocks.filter(keepUnique);

  // 2. Repeated paragraphs inside the remaining blocks.
  const paragraphSeen = new Set<string>();
  const result = uniqueBlocks
    .map(block => splitParagraphs(block).filter(paragraph => {
      const key = normalizeRequirementBlock(paragraph);
      if (key.length < Math.max(minBlockLength, 80)) return true;
      if (paragraphSeen.has(key)) {
        removedBlocks += 1;
        return false;
      }
      paragraphSeen.add(key);
      return true;
    }).join('\n\n'))
    .join('');

  return { text: result, removedBlocks };
};
