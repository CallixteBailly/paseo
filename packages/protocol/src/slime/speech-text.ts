/**
 * The reply as it is read aloud: the whole reply, without what is for the eye only. There is no
 * cap on its length, ever: a reply cut at 220 characters cut every conversation reply.
 */

/* eslint-disable no-misleading-character-class -- the joiner and the selector sit inside the class on purpose: they must be swallowed with their emoji */
// An emoji with everything that completes it (skin tone, joiner, keycap, selector) and the flags.
// A digit, # or * counts only as the base of a keycap, so a number is never touched.
const EMOJI =
  /[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\u20E3\uFE0F]+/gu;
// The signs that are pictographs too: the voice reads them as words, they stay.
const SIGN = /^[\u00A9\u00AE\u2122\uFE0F]+$/u;
/* eslint-enable no-misleading-character-class */
// A keycap emoji: its digit is a number, so only the cap goes.
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u;
// A bare address: said by its host, with whatever punctuation closed it kept.
const BARE_ADDRESS = /https?:\/\/[^\s]+/g;
// What may close an address without being part of it.
const CLOSING_MARKS = /[.,;:!?)\]]+$/;

function addressToHost(address: string): string {
  const core = address.replace(CLOSING_MARKS, "");
  const closing = address.slice(core.length);
  return (
    (core
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split(/[/?#]/, 1)[0] ?? "") + closing
  );
}

/**
 * What the voice reads. Stable: read again, the result gives the same text, since every mark it
 * leaves is one a second pass would leave too.
 */
export function toSpeechText(markdown: string): string {
  return (
    markdown
      // A block of code, closed, or left open to the end of the reply.
      .replace(/```[\s\S]*?```/g, "")
      .replace(/```[\s\S]*$/g, "")
      // A picture and a link keep their label, never their address; a reference keeps its label.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/^\s*\[[^\]]+\]:\s+.*$/gm, "")
      // A tag of HTML.
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      // What marks a title, a quote, an item of a list, a rule or a table.
      .replace(/^\s*#+\s*/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, "")
      .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, "")
      .replace(/^\s*\|(.+)\|\s*$/gm, (_row, cells: string) => cells.split("|").join(","))
      // What marks emphasis and code within a line.
      .replace(/``([^`]+)``/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/(?<!\w)_([^_]+)_(?!\w)/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(BARE_ADDRESS, (address: string) => addressToHost(address))
      .replace(EMOJI, (emoji) => {
        if (KEYCAP.test(emoji)) return emoji[0]!;
        return SIGN.test(emoji) ? emoji.replace(/\uFE0F/gu, "") : "";
      })
      .replace(/\s+/g, " ")
      .replace(/ ([,.)\]])/g, "$1")
      .trim()
  );
}
