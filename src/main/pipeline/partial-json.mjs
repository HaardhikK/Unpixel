// Reads a JSON object while it is still being written. For each top-level key it reports the value once
// complete (onValue), and for top-level arrays each element as soon as that element is complete (onItem).
// Text before the first "{" (such as a code fence) is ignored; an element that does not parse is skipped.
export function createPartialJson({ onValue = () => {}, onItem = () => {} } = {}) {
  let text = '';
  let pos = 0;
  let inString = false;
  let escaped = false;
  const stack = [];
  let lastString = '';
  let stringStart = -1;
  let key = null;
  let valueStart = -1;
  let itemStart = -1;
  let itemIndex = 0;
  let done = false;

  const parse = (slice) => {
    try {
      return { ok: true, value: JSON.parse(slice) };
    } catch {
      return { ok: false };
    }
  };
  const finishValue = (end) => {
    const v = parse(text.slice(valueStart, end).trim());
    if (v.ok) onValue(key, v.value);
    key = null;
  };

  function step(c) {
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') {
        inString = false;
        lastString = text.slice(stringStart, pos + 1);
      }
      return;
    }
    const depth = stack.length;
    if (c === '"') {
      inString = true;
      stringStart = pos;
    } else if (c === ':' && depth === 1 && key === null) {
      const k = parse(lastString);
      key = k.ok ? String(k.value) : '';
      valueStart = pos + 1;
      itemIndex = 0;
    } else if (c === '{' || c === '[') {
      if (depth === 0 && c !== '{') return;
      stack.push(c);
      if (depth === 2 && stack[1] === '[') itemStart = pos;
    } else if (c === '}' || c === ']') {
      if (!depth) return;
      if (depth === 1 && key !== null) finishValue(pos);
      stack.pop();
      if (depth === 3 && stack[1] === '[') {
        const item = parse(text.slice(itemStart, pos + 1));
        if (item.ok) onItem(key, itemIndex, item.value);
        itemIndex++;
      }
      if (depth === 2 && key !== null) finishValue(pos + 1);
      if (depth === 1) done = true;
    } else if (c === ',' && depth === 1 && key !== null) {
      finishValue(pos);
    }
  }

  return {
    push(chunk) {
      text += chunk;
      for (; pos < text.length && !done; pos++) step(text[pos]);
    },
    get done() {
      return done;
    },
    get text() {
      return text;
    },
  };
}
