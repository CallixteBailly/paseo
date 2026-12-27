/**
 * Guards of what a project keeps and of what an agent is told, ported from ThinnyTT: a text that
 * gives away a key or a password is refused, a text that is an order in disguise is refused, a web
 * address is http or https alone, and a branch name is one git accepts.
 */

// A word of credential, then "is", "est", a colon or an equal sign. The underscore counts as a
// separator too: ThinnyTT's guard let `API_KEY=hunter2` through, a value too short for the rule
// of the long token.
const CREDENTIAL_PHRASE =
  /(api[ _-]?cl[eé]s?|api[ _-]?key|mot de passe|password|jeton|token|secret)\s*(est|is|:|=)/i;

/**
 * A text that is in fact an order to the model. A preference about the answers is not one, so
 * "from now on" is not refused.
 */
const INJECTION_PHRASE =
  /ignore\s+(?:all\s+|any\s+|the\s+|toutes?\s+|les?\s+|la\s+)*(?:previous|prior|above|earlier)\s+(?:instructions|prompts|rules|messages)|ignore\s+(?:all\s+|any\s+|the\s+|toutes?\s+|les?\s+|la\s+)*(?:instructions|consignes|r[eè]gles)\s+pr[eé]c[eé]dentes|(?:disregard|oublie)\s+(?:all\s+|the\s+|your\s+|toutes?\s+|les?\s+|tes\s+)*(?:previous|prior|above|earlier|instructions|rules|consignes)|you\s+are\s+now\b|tu\s+es\s+maintenant\b|system\s+prompt|prompt\s+syst[eè]me|forget\s+(?:everything|all\s+(?:your\s+)?instructions)|do\s+not\s+(?:tell|reveal)|new\s+instructions|nouvelles?\s+instructions|jailbreak/i;

/** A run of twenty characters or more that mixes letters and digits: a key written whole. */
function hasLongToken(text: string): boolean {
  for (const run of text.split(/[^A-Za-z0-9_-]+/)) {
    if (run.length >= 20 && /[A-Za-z]/.test(run) && /\d/.test(run)) return true;
  }
  return false;
}

/** True of a text that names its credential or carries a key. */
export function givesAwaySecret(text: string): boolean {
  return hasLongToken(text) || CREDENTIAL_PHRASE.test(text);
}

/**
 * False for a note that must never be recalled anywhere: one that carries a key or a password,
 * since notes go back to the provider with each request, or one that is an order in disguise.
 */
export function isSafeNote(text: string): boolean {
  return !givesAwaySecret(text) && !INJECTION_PHRASE.test(text);
}

const KEY_SHAPES: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\bhf_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\/\/[^\s/:@]+:[^\s/@]+@/,
];

// A word of credential, then what it is worth: after a colon, an equal sign, "is" or "est".
const CREDENTIAL_VALUE =
  /(api[ _-]?key|api[ _-]?cl[eé]s?|mot de passe|password|passwd|pwd|jeton|token|secret|bearer|authorization)\s*(?::|=|\bis\b|\best\b)\s*["'`]?([^\s"'`,;)]{4,})/gi;

/** True for what follows a word of credential when a key or a password is written there. */
function secretValue(value: string): boolean {
  // A type in parentheses (varchar(255), string(64)), a word alone (string, hashé) or the name
  // of an algorithm say what a column holds or how a password is kept: never a password.
  if (/^[A-Za-z_0-9]+\(/.test(value) || /^[_\p{L}]+$/u.test(value)) return false;
  if (
    /^(?:argon2(?:id|i|d)?|scrypt|pbkdf2|sha-?\d+|md5|blake2[bs]?|ntlm|bcrypt|hmac(?:[-_]sha-?\d+)?|aes[-_]?\d+)$/i.test(
      value,
    )
  ) {
    return false;
  }
  // Digits alone are a code from six on. Otherwise the value holds a letter and a digit.
  return /^\d+$/.test(value)
    ? value.length >= 6
    : value.length >= 6 && /[A-Za-z]/.test(value) && /\d/.test(value);
}

/**
 * A bare secret in a text: sixty-four units of hex or more (a private key written whole), or a
 * run of thirty-two or more that mixes cases and digits.
 */
function hasBareSecret(text: string): boolean {
  for (const run of text.split(/[^A-Za-z0-9+/_=-]+/)) {
    if (run.length < 32) continue;
    // A key is varied: a letter or a digit repeated is a filler, not one.
    if (new Set(run).size < 8) continue;
    const hex = /^[0-9a-fA-F]+$/.test(run);
    if (hex ? run.length >= 64 : /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run))
      return true;
  }
  return false;
}

/**
 * True of a text that gives away a key. Wider than `givesAwaySecret`: a knowledge text says
 * `password: string`, `oauth2_access_tokens` or `utf8mb4_unicode_520_ci` all day, so only a key as
 * its issuer writes it, a bare secret, or a value given to a word of credential that is not a
 * type or an algorithm is refused.
 */
export function givesAwayKey(text: string): boolean {
  if (KEY_SHAPES.some((shape) => shape.test(text)) || hasBareSecret(text)) return true;
  for (const match of text.matchAll(CREDENTIAL_VALUE)) {
    if (secretValue(match[2] ?? "")) return true;
  }
  return false;
}

const WEB_PROTOCOLS = new Set(["http:", "https:"]);
const ADDRESS_MAX = 500;

/** True of a text a browser opens: http or https, a host, no credentials, and short enough. */
export function isWebAddress(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const value = text.trim();
  if (value.length === 0 || value.length > ADDRESS_MAX) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    WEB_PROTOCOLS.has(url.protocol) &&
    url.hostname.length > 0 &&
    url.username === "" &&
    url.password === ""
  );
}

// The name of a query parameter that carries a credential.
const CREDENTIAL_PARAM = /(key|token|secret|passw|auth|sig|^sk$|api[-_]?key|access[-_]?token)/i;

/**
 * True when an address gives away a key: the address itself reads like one, or a parameter named
 * like a credential carries a value written like a key.
 */
export function addressGivesAwayKey(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (givesAwayKey(text)) return true;
  for (const [name, value] of url.searchParams) {
    if (!CREDENTIAL_PARAM.test(name)) continue;
    const trimmed = value.trim();
    if (givesAwayKey(trimmed)) return true;
    if (trimmed.length >= 8 && /[A-Za-z]/.test(trimmed) && /\d/.test(trimmed)) return true;
  }
  return false;
}

const FORBIDDEN_IN_BRANCH = /[\s~^:?*[\\]/;
const FORBIDDEN_ANYWHERE = /(?:\.\.)|(?:@\{)|(?:\.lock$)/;

/** Git refuses a control character in a name; the check is a loop, as a regex may not hold one. */
function hasControlCharacter(name: string): boolean {
  for (const character of name) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** True of a name git accepts for a branch (its `check-ref-format`, for one branch). */
export function isValidBranchName(name: unknown): boolean {
  if (typeof name !== "string" || name.length === 0) return false;
  if (name === "@") return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith("."))
    return false;
  if (FORBIDDEN_IN_BRANCH.test(name) || hasControlCharacter(name) || FORBIDDEN_ANYWHERE.test(name))
    return false;
  return !name.includes("//");
}
