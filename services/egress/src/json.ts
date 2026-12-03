// JSON.parse keeps the last of two equal keys, while other parsers keep the
// first. A body with two "model" fields could then be checked against one
// model and served by another. The service therefore refuses any body whose
// top-level object repeats a key.

/**
 * Lists the keys of the top-level object in text that JSON.parse has
 * already accepted as an object. Escaped keys are decoded, so "model"
 * is reported as "model".
 */
export function topLevelKeys(text: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let expectKey = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      if (depth === 1 && expectKey) {
        keys.push(JSON.parse(text.slice(start, i + 1)) as string);
        expectKey = false;
      }
    } else if (ch === '{' || ch === '[') {
      depth += 1;
      if (depth === 1 && ch === '{') expectKey = true;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
    } else if (ch === ',' && depth === 1) {
      expectKey = true;
    }
    i += 1;
  }
  return keys;
}

export function hasDuplicateTopLevelKey(text: string): boolean {
  const keys = topLevelKeys(text);
  return new Set(keys).size !== keys.length;
}
