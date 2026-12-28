import type { ProjectJournal, ProjectJournalEntry } from "@getpaseo/protocol/projects/types";

/**
 * The journal of a project, pure so a test reads it: the sections the tab draws, built from the
 * three lists of the wire (what runs, what waits for the owner, what ended), empty ones left out,
 * and whether the daemon said more ended runs exist than its list shows.
 */

/** The three sections of the journal, in display order. */
export type JournalSectionKey = "running" | "waiting" | "done";

export interface JournalSectionView {
  key: JournalSectionKey;
  entries: readonly ProjectJournalEntry[];
}

export interface ProjectJournalView {
  /** The non-empty sections, in display order: an empty one draws nothing at all. */
  sections: readonly JournalSectionView[];
  /** True when the daemon cut the ended list: the tab says more ended runs exist. */
  moreDone: boolean;
}

/** The journal as the tab draws it: the sections to render, and the cut of the ended list. */
export function projectJournalView(journal: ProjectJournal): ProjectJournalView {
  const sections: JournalSectionView[] = [];
  const candidates: readonly { key: JournalSectionKey; entries: readonly ProjectJournalEntry[] }[] =
    [
      { key: "running", entries: journal.running },
      { key: "waiting", entries: journal.waiting },
      { key: "done", entries: journal.done },
    ];
  for (const candidate of candidates) {
    if (candidate.entries.length > 0) {
      sections.push({ key: candidate.key, entries: candidate.entries });
    }
  }
  return { sections, moreDone: journal.moreDone };
}

/** True when no section holds anything: the tab shows its empty line instead of the sections. */
export function journalIsEmpty(view: ProjectJournalView): boolean {
  return view.sections.length === 0;
}

/** The word of an entry's state, as its row reads it beside the title. */
export function journalEntryStatusKey(status: ProjectJournalEntry["status"]): string {
  return `projects.page.journal.status.${status}`;
}
