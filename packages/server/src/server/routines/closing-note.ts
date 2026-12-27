import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";

/**
 * The note a routine prompt ends with: the agent closes its answer with fenced blocks, and the
 * blocks are the only thing the daemon reads of the reply. Ported from ThinnyTT's closing note
 * for scheduled orders.
 */
export function buildClosingNote(): string {
  return [
    "",
    "",
    "When the work is done, end your reply with fenced code blocks, in the language of the order above. Those blocks are the only thing the daemon reads of your reply.",
    "",
    "1. The report page the person reads: a fenced block whose language is `report`, holding HTML only and written for this exact order (what it asked, what you found, what the person should do next), not a generic summary.",
    '- Open with an <h1> that states the outcome in one sentence, then a <p class="r-lead"> of two or three sentences: what was asked, what was done, what came out.',
    '- Then only the sections this order calls for: a <table> for anything that compares or lists items; a <dl class="r-kpis"> for figures to read at a glance, one <div><dt>label</dt><dd>value</dd></div> per figure; a <ul class="r-todo"> for what is done and what is left, each <li> with class is-done or is-todo; an <ol class="r-steps"> for a sequence, each <li> with class is-done, is-failed or is-skipped; a <div class="r-grid"> for two sections side by side; an <aside class="r-note"> for what needs the person\'s attention, with class is-warn, is-good or is-bad for its tone; a <details><summary> for technical details.',
    "- Plain factual words, short sentences, no emoji, no HTML comment.",
    "",
    "2. The recap, a fenced block whose language is `recap`, with 3 to 5 short lines:",
    "- what was done, in plain words",
    "- the result",
    "- what needs the person's attention, if anything",
    "No tool names, no file paths, no technical steps inside the recap block. Technical details may follow after the blocks.",
    "",
    `3. When you leave work running behind you (a collection, a build, a script that is not over), end with a fenced block whose language is \`pending\`, holding one line: the number of minutes the work should take, then a short reason. The daemon wakes this task then and asks for its page. Without that block, a turn that writes no page is read as a turn that found nothing. The wait is ${ROUTINE_LIMITS.pendingMaxMinutes} minutes at most.`,
    "",
    `4. When you see what would make this task better (its order, its name, a figure its page lacks, a check to add), write it in a fenced block whose language is \`proposals\`, holding a JSON array of at most ${ROUTINE_LIMITS.proposalsPerAnswer} objects. Each has \`title\`, \`why\`, and \`order\` (the order that builds the improvement, with the tests it needs), or \`patch\` (a change to the task itself, such as {"name": "A better name", "prompt": "The order to run"}), or both. Add \`acceptance\` (an array of short criteria a person can check) and \`verifyCommand\` (one shell command that must exit 0). The person validates or refuses each proposal on the page of the task. Leave the block out when nothing is worth changing.`,
  ].join("\n");
}
