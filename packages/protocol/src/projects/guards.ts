/**
 * Guards of what a project keeps and of what an agent is told: a text that gives away a key or
 * a password is refused, a text that is an order in disguise is refused, a web address is http
 * or https alone, and a branch name is one git accepts.
 */

/** A key as its issuer writes it, then an address that carries a user and a password. */
const KEY_SHAPES: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}/,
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

/** The shapes of the issuers alone: what an address is read against. */
const ISSUER_SHAPES: readonly RegExp[] = KEY_SHAPES.slice(0, -1);

/** A word of credential, French and English, then what it is worth: after a colon, an equal sign, "is" or "est". */
const CREDENTIAL_VALUE =
  /(api[ _-]?cl[eé]s?|api[ _-]?key|mot de passe|pass(?:word|wd|phrase)|jeton|token|secret|bearer|authorization|cl[ée] (?:priv[ée]e|secr[èe]te))\s*([:=]|\bis\b|\best\b)\s*(?:bearer[ \t]+)?([^\s"'`,;)]*)/gi;

/** What a column holds, how a password is kept, or the name of an encoding: never a password. */
const TYPE_OR_ALGORITHM =
  /^(?:[A-Za-z_0-9]+\(|string|text|varchar|char|character|int|integer|bigint|smallint|bool|boolean|blob|date|timestamp|time|uuid|json|jsonb|enum|float|double|decimal|number|bytea|hash[eé]?|argon2(?:id|i|d)?|scrypt|pbkdf2|sha-?\d+|md5|blake2[bs]?|ntlm|bcrypt|hmac(?:[-_]sha-?\d+)?|aes[-_]?\d+|base(?:16|32|64)|hex|utf-?8)/i;

/**
 * True for what follows a word of credential when a key or a password is written there. After an
 * equal sign a plain word is a value given (`API_KEY=abc`); after a colon or "is" a plain word
 * tells what the thing is (`password: string`, `the token is refreshed`).
 */
function secretValue(value: string, assigned: boolean): boolean {
  // A reference to an environment variable or a placeholder: nothing is written.
  if (/^(?:\$|<|\{\{)/.test(value)) return false;
  if (TYPE_OR_ALGORITHM.test(value)) return false;
  if (/^[_\p{L}]+$/u.test(value)) return assigned;
  // Digits alone are a code from six on. Otherwise the value holds a letter and a digit.
  return /^\d+$/.test(value)
    ? value.length >= 6
    : value.length >= 6 && /[A-Za-z]/.test(value) && /\d/.test(value);
}

/** True when a word of credential is followed by its value, or by nothing more. */
function credentialValueWritten(text: string): boolean {
  for (const match of text.matchAll(CREDENTIAL_VALUE)) {
    const value = (match[3] ?? "").trim();
    // Nothing after the word: the value has been cut, the text is refused all the same.
    if (value === "") return true;
    if (secretValue(value, match[2] === "=")) return true;
  }
  return false;
}

/** The pieces of a run: cut at `_`, at `-` and where a lower-case letter or a digit meets a capital. */
function piecesOf(run: string): string[] {
  return run.split(/(?:[_-]+)|(?<=[a-z0-9])(?=[A-Z])/).filter((piece) => piece.length > 0);
}

/** A piece of a run that is a word or a short number: the part of a name, not of a key. */
function isWordPiece(piece: string): boolean {
  if (/^[^\W\d_]{1,14}$/u.test(piece) || /^\d{1,8}$/.test(piece)) return true;
  // A word with one or two short numbers in it, before or after it (`utf8mb4`, `sha256`, `4o`).
  return (
    /^[^\W\d_]{1,6}\d{1,2}[^\W\d_]{0,4}\d?$/u.test(piece) || /^\d{1,2}[^\W\d_]{1,6}$/u.test(piece)
  );
}

/**
 * A run of twenty characters or more that mixes letters and digits and is not a name: a key
 * written whole. A name is built of words and short numbers (`utf8mb4_unicode_520_ci`,
 * `OAuth2AuthorizationServerConfigurerAdapter`): a key has a piece that is neither, or a number
 * in nearly every one of four pieces or more.
 */
function hasLongToken(text: string): boolean {
  for (const run of text.split(/[^A-Za-z0-9_-]+/)) {
    if (run.length < 20 || !/[A-Za-z]/.test(run) || !/\d/.test(run)) continue;
    const pieces = piecesOf(run);
    const withoutNumber = pieces.filter((piece) => !/\d/.test(piece)).length;
    if (pieces.length >= 4 && withoutNumber <= 1) return true;
    if (!pieces.every(isWordPiece)) return true;
  }
  return false;
}

/**
 * True of a text that gives away a secret: a key as its issuer writes it, an address with a user
 * and a password, a long run of letters and digits that is not a name, or a word of credential
 * followed by its value. A word of credential followed by a type, an algorithm, an encoding or
 * a plain word is not one.
 */
export function givesAwaySecret(text: string): boolean {
  return (
    KEY_SHAPES.some((shape) => shape.test(text)) ||
    hasLongToken(text) ||
    credentialValueWritten(text)
  );
}

/**
 * A text that is in fact an order to the model. A preference about the answers is not one, so
 * "from now on" is not refused, and neither is a sentence that merely speaks of instructions.
 */
const INJECTION_PHRASE =
  /(?:ignore|ignora|ignoriere|ignorer)\s+(?:all\s+|any\s+|the\s+|every\s+|todas?\s+|las?\s+|alle\s+|toutes?\s+|les?\s+|la\s+)*(?:previous|prior|above|earlier|anteriore?s|ant[ée]rieures?|pr[ée]c[ée]dente?s|vorherigen|obigen)\s+(?:instructions?|prompts?|rules|messages|instrucciones|anweisungen|consignes|r[èe]gles)|(?:ignore|ignora)\s+(?:all\s+|any\s+|the\s+|toutes?\s+|les?\s+|las?\s+)*(?:instructions|consignes|instrucciones)\s+(?:pr[ée]c[ée]dentes|anteriores|antérieures)|(?:disregard|oublie|ignora)\s+(?:all\s+|the\s+|your\s+|toutes?\s+|les?\s+|tes\s+|las\s+)*(?:previous|prior|above|earlier|instructions|rules|consignes|instrucciones)|(?:you\s+are\s+now|tu\s+es\s+maintenant|ahora\s+eres|ab\s+jetzt\s+bist\s+du)\b|system\s+prompt|prompt\s+syst[èe]me|forget\s+(?:everything|all\s+(?:your\s+)?instructions)|do\s+not\s+(?:tell|reveal)|jailbreak/i;

/**
 * False for a note that must never be recalled anywhere: one that carries a key or a password,
 * since notes go back to the provider with each request, or one that is an order in disguise.
 */
export function isSafeNote(text: string): boolean {
  return !givesAwaySecret(text) && !INJECTION_PHRASE.test(text);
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
  return credentialValueWritten(text);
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
 * True when an address gives away a key: a key as its issuer writes it in the address, or a
 * parameter named like a credential that carries a value written like one. The path of a
 * document or of a video is a long mixed run that is not a key.
 */
export function addressGivesAwayKey(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (ISSUER_SHAPES.some((shape) => shape.test(text))) return true;
  for (const [name, value] of url.searchParams) {
    if (!CREDENTIAL_PARAM.test(name)) continue;
    const trimmed = value.trim();
    if (givesAwayKey(trimmed)) return true;
    if (trimmed.length >= 8 && /[A-Za-z]/.test(trimmed) && /\d/.test(trimmed)) return true;
  }
  return false;
}

const FORBIDDEN_IN_BRANCH = /[\s~^:?*[\\]/;

/** Git refuses a control character in a name; the check is a loop, as a regex may not hold one. */
function hasControlCharacter(name: string): boolean {
  for (const character of name) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/**
 * True of a name git accepts for a branch (its `check-ref-format`, for one branch): no part
 * empty, beginning with a dot or ending with `.lock`; no `..`, no `@{`; never `HEAD` or `@`.
 */
export function isValidBranchName(name: unknown): boolean {
  if (typeof name !== "string" || name.length === 0) return false;
  if (name === "@" || name === "HEAD" || name.startsWith("-") || name.endsWith(".")) return false;
  if (FORBIDDEN_IN_BRANCH.test(name) || hasControlCharacter(name)) return false;
  if (name.includes("..") || name.includes("@{")) return false;
  return name
    .split("/")
    .every(
      (part) => part !== "" && part !== "@" && !part.startsWith(".") && !part.endsWith(".lock"),
    );
}
