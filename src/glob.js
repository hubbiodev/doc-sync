// Dependency-free glob matcher for include/exclude patterns.
//
// Supported syntax (documented in architecture-spec.md):
//   `**`  any number of path segments, including zero (`**/x` matches `x`;
//         `a/**/b` matches `a/b`).
//   `*`   any run of characters within a single segment (never crosses `/`).
//   `?`   exactly one character within a single segment (never crosses `/`).
//   everything else is matched literally (all regex metacharacters escaped).
//
// Dot-segment behavior: `*`, `**`, and `?` never match a leading `.` in a
// path segment (i.e. dotfiles/dot-directories such as `.git` or `.env` are
// only matched by a pattern that spells the leading dot literally, e.g.
// `.config/*` or `.*`). This mirrors common shell "dotglob off" behavior and
// keeps hidden files out of the corpus unless a caller opts in explicitly.
//
// Patterns are POSIX-relative: no leading `/`, no `..` traversal segments,
// no backslashes, no NUL/control characters.

/** Typed error thrown by compileGlob() for structurally invalid patterns. */
export class GlobError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GlobError';
    this.code = code;
  }
}

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const REGEX_SPECIAL_RE = /[.+^${}()|[\]\\]/g;

// One path segment that does not start with a leading dot.
const SEG = '(?:(?!\\.)[^/]+)';

function assertValidPattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new GlobError('E_PATTERN_INVALID', 'Glob pattern must be a non-empty string (rule: patterns cannot be empty; measured: empty string; remediation: remove the blank line or provide a pattern).');
  }
  if (pattern.startsWith('/')) {
    throw new GlobError('E_PATTERN_INVALID', `Glob pattern must be repo-relative and must not start with "/" (rule: no absolute patterns; measured: ${JSON.stringify(pattern)}; remediation: remove the leading slash).`);
  }
  if (pattern.includes('\\')) {
    throw new GlobError('E_PATTERN_INVALID', `Glob pattern must not contain backslashes (rule: forward slashes only; measured: ${JSON.stringify(pattern)}; remediation: replace "\\" with "/").`);
  }
  if (CONTROL_CHARS_RE.test(pattern)) {
    throw new GlobError('E_PATTERN_INVALID', `Glob pattern contains NUL/control characters (rule: printable characters only; measured: ${JSON.stringify(pattern)}; remediation: remove the control character).`);
  }
  const segments = pattern.split('/');
  if (segments.some((s) => s === '..')) {
    throw new GlobError('E_PATTERN_INVALID', `Glob pattern must not contain ".." path-traversal segments (rule: no traversal; measured: ${JSON.stringify(pattern)}; remediation: remove the ".." segment).`);
  }
  return segments;
}

/** Escape every regex metacharacter in a literal run of characters. */
function escapeLiteral(ch) {
  return ch.replace(REGEX_SPECIAL_RE, '\\$&');
}

/**
 * Build the regex fragment for a single non-`**` path segment. `*` and `?`
 * only apply within the segment (they never match `/`). If the segment's
 * first character is a wildcard (`*` or `?`), a negative lookahead is added
 * so it cannot match a leading dot; a literal leading character (including
 * a literal `.`) needs no such guard.
 */
function segmentToRegexSource(seg) {
  let body = '';
  for (const ch of seg) {
    if (ch === '*') body += '[^/]*';
    else if (ch === '?') body += '[^/]';
    else body += escapeLiteral(ch);
  }
  const guardDot = seg.length > 0 && (seg[0] === '*' || seg[0] === '?');
  return guardDot ? `(?!\\.)${body}` : body;
}

/**
 * Translate the (already validated, `**`-collapsed) segment list into a
 * full anchored regex source string. See module comment for `**` semantics.
 */
function segmentsToRegexSource(segments) {
  const collapsed = [];
  for (const seg of segments) {
    if (seg === '**' && collapsed[collapsed.length - 1] === '**') continue; // collapse `**/**`
    collapsed.push(seg);
  }

  const last = collapsed.length - 1;
  let out = '';
  for (let i = 0; i <= last; i++) {
    const seg = collapsed[i];
    if (seg === '**') {
      const isFirst = i === 0;
      const isLast = i === last;
      if (isFirst && isLast) {
        // Whole pattern is `**`: matches one or more segments (a relative
        // path is never empty), none of which may start with a dot.
        out += `(?:${SEG}/)*${SEG}`;
      } else if (isFirst) {
        // `**/x`: zero or more leading "segment/" groups, then whatever
        // follows is appended directly (the trailing `/` is already baked
        // into the repeated group, so no extra separator is needed).
        out += `(?:${SEG}/)*`;
      } else {
        // `a/**` (last) or `a/**/b` (middle): zero or more "/segment"
        // groups appended directly after the previous literal. When there
        // is a following literal, normal separator handling below adds the
        // mandatory `/` before it.
        out += `(?:/${SEG})*`;
      }
      continue;
    }

    if (i > 0) {
      const prev = collapsed[i - 1];
      const prevWasLeadingGlobstar = prev === '**' && i - 1 === 0;
      // A leading `**` already ends its repeat group with a trailing `/`
      // (see the `isFirst` branch above), so no extra separator is needed.
      // Every other predecessor (a literal, or a middle/last `**` which
      // uses the leading-slash-in-repeat form) requires an explicit `/`.
      if (!prevWasLeadingGlobstar) out += '/';
    }
    out += segmentToRegexSource(seg);
  }
  return out;
}

/**
 * Compile a glob pattern into a matcher function.
 * @param {string} pattern
 * @returns {(relPath: string) => boolean}
 */
export function compileGlob(pattern) {
  const segments = assertValidPattern(pattern);
  const source = `^${segmentsToRegexSource(segments)}$`;
  const re = new RegExp(source);
  return (relPath) => typeof relPath === 'string' && re.test(relPath);
}

/**
 * @param {Array<(relPath: string) => boolean>} matchers
 * @param {string} relPath
 * @returns {boolean}
 */
export function matchAny(matchers, relPath) {
  return matchers.some((m) => m(relPath));
}
