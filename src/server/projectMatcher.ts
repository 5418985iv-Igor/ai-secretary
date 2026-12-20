export interface MatchableProject {
  id: number;
  name: string;
}

export interface ExplicitProjectMatchResult<T extends MatchableProject = MatchableProject> {
  hasDirective: boolean;
  project: T | null;
  cleanedText: string;
  unmatchedHint: string | null;
}

const DIRECTIVE_PREFIX_RE =
  /^\s*(?:(?:в|к|по)\s+проект(?:у|е)?|для\s+проекта|проект)(?:[\s:.,;—–\-«»"'„“”]+|$)/iu;

const CLOSING_PUNCT_OR_SPACE_RE = /^[\s:.,;—–\-!?)»"'„“”]/u;
const LEADING_SEPARATOR_RE = /^[\s:.,;—–\-»"'„“”]+/u;
const LEADING_CONJUNCTION_RE = /^(?:и|что|надо|нужно)?$/iu;
const LEADING_AND_RE = /^и[\s,:—–\-]+/iu;

function normalizeCharForMatch(ch: string): string {
  const lower = ch.toLowerCase();
  if (lower === 'ё') return 'е';
  if (
    lower === '«' ||
    lower === '»' ||
    lower === '„' ||
    lower === '“' ||
    lower === '”' ||
    lower === '"' ||
    lower === "'"
  ) {
    return ' ';
  }
  return lower;
}

function normalizePhrase(input: string): string {
  let out = '';
  for (const ch of input) {
    out += normalizeCharForMatch(ch);
  }
  return out.replace(/\s+/g, ' ').trim();
}

interface NormalizedMap {
  text: string;
  // For each character index in `text`, the original end index (exclusive) in the source string
  origEndIndexes: number[];
}

function buildNormalizedMap(source: string): NormalizedMap {
  let out = '';
  const origEndIndexes: number[] = [];
  let prevWasSpace = true;

  for (let i = 0; i < source.length; i++) {
    const raw = source[i];
    const norm = normalizeCharForMatch(raw);
    const isSpace = /\s/.test(norm);

    if (isSpace) {
      if (!prevWasSpace) {
        out += ' ';
        origEndIndexes.push(i + 1);
        prevWasSpace = true;
      } else if (origEndIndexes.length > 0) {
        origEndIndexes[origEndIndexes.length - 1] = i + 1;
      }
    } else {
      out += norm;
      origEndIndexes.push(i + 1);
      prevWasSpace = false;
    }
  }

  if (out.endsWith(' ')) {
    out = out.slice(0, -1);
    origEndIndexes.pop();
  }

  return { text: out, origEndIndexes };
}

function stripLeadingConnectors(text: string): string {
  let result = text.replace(LEADING_SEPARATOR_RE, '');
  // For voice patterns like "проект вентиль и какой-то текст", drop the standalone "и "
  if (LEADING_AND_RE.test(result)) {
    const withoutAnd = result.replace(LEADING_AND_RE, '').trim();
    if (withoutAnd.length > 0 && !LEADING_CONJUNCTION_RE.test(withoutAnd)) {
      result = withoutAnd;
    }
  }
  return result.trim();
}

function extractUnmatchedHint(afterDirective: string): string | null {
  const trimmed = afterDirective.replace(LEADING_SEPARATOR_RE, '').trim();
  if (!trimmed) return null;

  // Only surface a specific name hint when separated clearly (punctuation or " и ")
  const delimMatch = trimmed.match(/^([^:,.;—–\-!?»"']+?)(?:\s*[:,.;—–\-!?»"']|\s+и\s+)/iu);
  if (delimMatch && delimMatch[1]) {
    const candidate = delimMatch[1].trim();
    const words = candidate.split(/\s+/).filter(Boolean);
    if (words.length >= 1 && words.length <= 3 && candidate.length <= 48) {
      return candidate;
    }
  }

  return null;
}

/**
 * Recognizes explicit project directives at the start of a note/voice message,
 * such as:
 * - "проект вентиль и какой-то текст"
 * - "Проект «Вентиль»: проверить давление"
 * - "в проект вентиль, заказать прокладки"
 *
 * Strictly matches ONLY against the provided `existingProjects` list (case-insensitive,
 * ignoring `ё`/`е` differences and surrounding quotes/punctuation). Never creates projects.
 */
export function matchExplicitProjectDirective<T extends MatchableProject>(
  rawText: string,
  existingProjects: T[],
): ExplicitProjectMatchResult<T> {
  const trimmedInput = rawText.trim();
  if (!trimmedInput) {
    return { hasDirective: false, project: null, cleanedText: '', unmatchedHint: null };
  }

  const prefixMatch = trimmedInput.match(DIRECTIVE_PREFIX_RE);
  if (!prefixMatch) {
    return { hasDirective: false, project: null, cleanedText: trimmedInput, unmatchedHint: null };
  }

  const afterDirective = trimmedInput
    .slice(prefixMatch[0].length)
    .replace(LEADING_SEPARATOR_RE, '')
    .trim();
  if (!afterDirective) {
    return {
      hasDirective: true,
      project: null,
      cleanedText: trimmedInput,
      unmatchedHint: null,
    };
  }

  const normalizedAfter = buildNormalizedMap(afterDirective);

  // Sort longest normalized names first so "Вентиль Про" beats "Вентиль"
  const sortedCandidates = existingProjects
    .map((project) => ({
      project,
      normalizedName: normalizePhrase(project.name),
    }))
    .filter((entry) => entry.normalizedName.length > 0)
    .sort((a, b) => b.normalizedName.length - a.normalizedName.length);

  for (const candidate of sortedCandidates) {
    const name = candidate.normalizedName;
    if (!normalizedAfter.text.startsWith(name)) continue;

    // Require a valid word/punctuation boundary immediately after the matched name
    const endOrigIdx = normalizedAfter.origEndIndexes[name.length - 1];
    const tail = afterDirective.slice(endOrigIdx);
    if (tail.length > 0 && !CLOSING_PUNCT_OR_SPACE_RE.test(tail)) {
      continue;
    }

    const cleanedText = stripLeadingConnectors(tail);
    return {
      hasDirective: true,
      project: candidate.project,
      cleanedText,
      unmatchedHint: null,
    };
  }

  return {
    hasDirective: true,
    project: null,
    cleanedText: trimmedInput,
    unmatchedHint: extractUnmatchedHint(afterDirective),
  };
}

/**
 * Strips an accidental leading "проект <name>" prefix from an AI summary if the
 * note is already explicitly bound to that project.
 */
export function cleanSummaryFromProjectDirective(
  summary: string,
  project: MatchableProject,
): string {
  const match = matchExplicitProjectDirective(summary, [project]);
  if (match.project && match.cleanedText) {
    return capitalizeFirstLetter(match.cleanedText);
  }
  return summary;
}

export function capitalizeFirstLetter(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  return trimmed[0].toUpperCase() + trimmed.slice(1);
}
