/**
 * The reply as it is read aloud: the whole reply, without what is for the eye only. Ported from
 * ThinnyTT (`toSpeechText`), whose lesson was that a cap of 220 characters cut every conversation
 * reply: there is no cap here, ever.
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

export function toSpeechText(markdown: string): string {
  return (
    markdown
      .replace(/```[\s\S]*?```/g, "")
      // A picture and a link keep their label, never their address.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/^#+\s*/gm, "")
      .replace(/^[-*]\s+\[[ xX]\]\s+/gm, "")
      .replace(/^[-*]\s+/gm, "")
      .replace(/^>\s?/gm, "")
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
