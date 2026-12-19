/**
 * Unified diff parser with truncation support and intra-line change spans.
 */

function computeInlineDiff(oldText, newText) {
  if (oldText === newText) {
    return {
      oldSpans: [{ text: oldText, changed: false }],
      newSpans: [{ text: newText, changed: false }],
    };
  }
  const maxLen = Math.max(oldText.length, newText.length);
  if (maxLen > 1200) {
    return {
      oldSpans: [{ text: oldText, changed: false }],
      newSpans: [{ text: newText, changed: false }],
    };
  }

  let prefix = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) ===
      newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++;
  }

  const oldMidEnd = oldText.length - suffix;
  const newMidEnd = newText.length - suffix;

  const oldSpans = [];
  if (prefix > 0) oldSpans.push({ text: oldText.slice(0, prefix), changed: false });
  if (oldMidEnd > prefix) oldSpans.push({ text: oldText.slice(prefix, oldMidEnd), changed: true });
  if (suffix > 0) oldSpans.push({ text: oldText.slice(oldMidEnd), changed: false });

  const newSpans = [];
  if (prefix > 0) newSpans.push({ text: newText.slice(0, prefix), changed: false });
  if (newMidEnd > prefix) newSpans.push({ text: newText.slice(prefix, newMidEnd), changed: true });
  if (suffix > 0) newSpans.push({ text: newText.slice(newMidEnd), changed: false });

  return { oldSpans, newSpans };
}

function annotateInlineChanges(lines) {
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type !== 'del') {
      i++;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i].type === 'del') i++;
    const addStart = i;
    while (i < lines.length && lines[i].type === 'add') i++;
    const delCount = addStart - delStart;
    const addCount = i - addStart;
    const pairCount = Math.min(delCount, addCount);
    if (pairCount > 0 && pairCount <= 40) {
      for (let k = 0; k < pairCount; k++) {
        const delLine = lines[delStart + k];
        const addLine = lines[addStart + k];
        const { oldSpans, newSpans } = computeInlineDiff(delLine.content, addLine.content);
        delLine.spans = oldSpans;
        addLine.spans = newSpans;
      }
    }
  }
}

export function parseUnifiedDiff(rawPatch, maxBytes = 262144) {
  if (!rawPatch) {
    return {
      isBinary: false,
      truncated: false,
      totalBytes: 0,
      additions: 0,
      deletions: 0,
      hunks: [],
      rawPatch: '',
    };
  }

  const totalBytes = Buffer.byteLength(rawPatch, 'utf8');
  let truncated = false;
  let patch = rawPatch;

  if (maxBytes > 0 && totalBytes > maxBytes) {
    truncated = true;
    const sliced = Buffer.from(rawPatch, 'utf8').subarray(0, maxBytes).toString('utf8');
    const lastNewline = sliced.lastIndexOf('\n');
    patch = lastNewline > 0 ? sliced.slice(0, lastNewline) : sliced;
  }

  const rawLines = patch.split(/\r?\n/);
  const hunks = [];
  let isBinary = false;
  let additions = 0;
  let deletions = 0;
  let currentHunk = null;
  let oldLine = 0;
  let newLine = 0;

  const hunkHeaderRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

  for (const line of rawLines) {
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      isBinary = true;
      continue;
    }

    const headerMatch = hunkHeaderRe.exec(line);
    if (headerMatch) {
      if (currentHunk) {
        annotateInlineChanges(currentHunk.lines);
        hunks.push(currentHunk);
      }
      oldLine = Number.parseInt(headerMatch[1], 10);
      const oldCount = headerMatch[2] ? Number.parseInt(headerMatch[2], 10) : 1;
      newLine = Number.parseInt(headerMatch[3], 10);
      const newCount = headerMatch[4] ? Number.parseInt(headerMatch[4], 10) : 1;
      currentHunk = {
        header: line,
        section: headerMatch[5]?.trim() || '',
        oldStart: oldLine,
        oldCount,
        newStart: newLine,
        newCount,
        lines: [],
      };
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('+')) {
      additions++;
      currentHunk.lines.push({
        type: 'add',
        oldLine: null,
        newLine: newLine++,
        content: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      deletions++;
      currentHunk.lines.push({
        type: 'del',
        oldLine: oldLine++,
        newLine: null,
        content: line.slice(1),
      });
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'ctx',
        oldLine: oldLine++,
        newLine: newLine++,
        content: line.slice(1),
      });
    } else if (line.startsWith('\\ No newline at end of file')) {
      currentHunk.lines.push({
        type: 'meta',
        oldLine: null,
        newLine: null,
        content: line,
      });
    }
  }

  if (currentHunk) {
    annotateInlineChanges(currentHunk.lines);
    hunks.push(currentHunk);
  }

  return {
    isBinary,
    truncated,
    totalBytes,
    additions,
    deletions,
    hunks,
    rawPatch: patch,
  };
}

export function buildUntrackedFileDiff(contentBuffer, maxBytes = 262144) {
  const totalBytes = contentBuffer.length;
  const probeLen = Math.min(totalBytes, 8192);
  for (let i = 0; i < probeLen; i++) {
    if (contentBuffer[i] === 0) {
      return {
        isBinary: true,
        truncated: false,
        totalBytes,
        additions: 0,
        deletions: 0,
        hunks: [],
        rawPatch: '',
      };
    }
  }

  let truncated = false;
  let buf = contentBuffer;
  if (maxBytes > 0 && totalBytes > maxBytes) {
    truncated = true;
    buf = contentBuffer.subarray(0, maxBytes);
  }

  const text = buf.toString('utf8');
  const linesArr = text.length === 0 ? [] : text.split(/\r?\n/);
  if (linesArr.length > 0 && linesArr[linesArr.length - 1] === '' && text.endsWith('\n')) {
    linesArr.pop();
  }

  const hunkLines = linesArr.map((content, idx) => ({
    type: 'add',
    oldLine: null,
    newLine: idx + 1,
    content,
  }));

  const header = `@@ -0,0 +1,${linesArr.length} @@ (new untracked file)`;
  const rawPatch = `${header}\n` + linesArr.map((l) => `+${l}`).join('\n');

  return {
    isBinary: false,
    truncated,
    totalBytes,
    additions: linesArr.length,
    deletions: 0,
    hunks:
      linesArr.length > 0
        ? [
            {
              header,
              section: 'new file',
              oldStart: 0,
              oldCount: 0,
              newStart: 1,
              newCount: linesArr.length,
              lines: hunkLines,
            },
          ]
        : [],
    rawPatch,
  };
}
