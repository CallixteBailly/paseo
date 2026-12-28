import type { ProjectJournal, ProjectJournalEntry } from "@getpaseo/protocol/projects/types";

/**
 * The journal of a project, pure so a test reads it: its three lists in display order (what runs,
 * what waits for the owner, what ended) and whether the daemon said more ended runs exist than
 * the list shows.
 */

export interface ProjectJournalView {
  running: readonly ProjectJournalEntry[];
  waiting: readonly ProjectJournalEntry[];
  done: readonly ProjectJournalEntry[];
  /** True when the daemon cut the ended list. */
  moreDone: boolean;
}

/** The journal as the tab draws it: the three lists in their order and the cut of the ended list. */
export function projectJournalView(journal: ProjectJournal): ProjectJournalView {
  return {
    running: journal.running,
    waiting: journal.waiting,
    done: journal.done,
    moreDone: journal.moreDone,
  };
}

/** True when the three lists hold nothing: the tab shows its empty line instead of the sections. */
export function journalIsEmpty(view: ProjectJournalView): boolean {
  return view.running.length === 0 && view.waiting.length === 0 && view.done.length === 0;
}

/** The word of an entry's state, as its row reads it beside the title. */
export function journalEntryStatusKey(status: ProjectJournalEntry["status"]): string {
  return `projects.page.journal.status.${status}`;
}
