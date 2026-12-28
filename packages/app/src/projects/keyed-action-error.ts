/**
 * A failure the app names in its own words: the error carries the translation key it reads, never
 * a sentence of the daemon. The screens of the projects render `key` when they catch this class
 * and their generic failure key for anything else.
 */
export class KeyedActionError extends Error {
  readonly key: string;

  constructor(key: string, options?: { cause?: unknown }) {
    super(key, options);
    this.key = key;
  }
}

/** True when the cause is a keyed failure, so the caller reads its key instead of a generic one. */
export function keyedActionKey(cause: unknown, fallback: string): string {
  return cause instanceof KeyedActionError ? cause.key : fallback;
}
