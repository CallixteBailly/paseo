/**
 * What the wire accepts of what the owner writes to a project or to a routine, far above what
 * the daemon keeps: a write too long for a project is refused in words by the daemon (`too_long`,
 * `note_refused`, `invalid_links`, `invalid_scope`), never by the wire. The wire only stops what
 * no project would ever hold, so a frame near the limit of the transport never reaches a guard.
 */
export const OWNER_WIRE_LIMITS = Object.freeze({
  /** An identifier: of a project, a schedule, a run, a proposal, a note, an address. */
  idChars: 1024,
  /** A path of a folder, as its owner writes it. */
  pathChars: 4096,
  /** A text of the configuration, or an order shown as it will be dressed. */
  textChars: 100_000,
  /** A note of the memory, or the word added to a wake. */
  noteChars: 20_000,
  /** A name: of a provider, of a branch, of a source or a skill, of the label of an address. */
  nameChars: 500,
  urlChars: 2000,
  /** Addresses in one patch; the daemon keeps eight. */
  linksMax: 64,
  /** Sources, skills, exclusions or notes of one scope; the daemon keeps far fewer. */
  listMax: 400,
});
