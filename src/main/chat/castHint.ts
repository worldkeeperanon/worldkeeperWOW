import { originalBlurb, pronounsOf } from './promptBuilder'
import { mentions, mentionsNamePart } from './memoryPicker'

// Who turns up when you mention people without naming them.
//
// "She hears a couple of other students down the corridor": small local models
// (Gemma) answer that with the most famous characters every time (the main cast
// of the series), never the side characters or the original characters. The player may want
// a surprise, so they don't name anyone. Instead the app picks a few characters who
// fit (students for "students", staff for "teachers"...), at random and favouring
// those who haven't been around lately, and adds ONE short note at the end of the
// prompt, where small models pay attention. The narrator chooses among them. The names
// are never shown to you.

/** How many names go in the note when your message brings in unnamed people. */
export const HINT_NAMES = 4
/** At most this many go in the "also here" list of canon characters from your own place. */
export const MAX_LOCAL_CANON = 24

export interface CastMember {
  name: string
  /** Their main text (character sheet). */
  summary: string
  /** Other names, so an appearance under a nickname counts. */
  aliases?: string[]
}

interface Group {
  /** Words in your message that mean this kind of people. */
  words: RegExp
  /** Words in a character's "who they are" line that make them fit. */
  fits: RegExp
}

const GROUPS: Group[] = [
  {
    words: /\b(students?|classmates?|first[- ]years?|second[- ]years?|third[- ]years?|upperclassm[ae]n|underclassm[ae]n|seniors?|juniors?|kids|pupils?|trainees?|cadets?)\b/i,
    fits: /\b(students?|first[- ]year|second[- ]year|third[- ]year|pupil|trainee|apprentice|cadet)\b/i
  },
  {
    words: /\b(teachers?|staff|faculty|instructors?|professors?|adults?|grown-?ups)\b/i,
    fits: /\b(teacher|staff|faculty|instructor|professor|principal|librarian|counsell?or|doctor|security|manager|headmaster)\b/i
  },
  // Anyone at all: the rest of the cast, by who fits the place best.
  {
    // "Someone dives in from above", "a girl walks in", "a stranger appears": any
    // unnamed person, however the arrival is worded.
    words:
      /\b(some(one|body)|any(one|body)|voices|(a|an|another|some)\s+(\w+\s+)?voice|footsteps|a group of|a knock|knocking|(a|an|another|some|two|three|a few|a couple of|a pair of)\s+(\w+\s+)?(girls?|boys?|m[ae]n|wom[ae]n|guys?|strangers?|figures?|persons?|people|kids?|sorcerers?|newcomers?))\b/i,
    fits: /./
  }
]

/** Places where anyone you meet is most likely a student. */
const STUDENT_PLACES = /\b(dorms?|dormitory|dormitories|classrooms?|homeroom|common room|cafeteria|lecture)\b/i

/** The group your newest message mentions without naming anyone, or null. */
export function mentionedGroup(message: string): Group | null {
  // Only narration counts, and only a sentence where someone actually shows up. Words
  // in speech ("You don't say that to someone you just met", "Will my classmates like
  // me?") are not people arriving: read as arrivals, they brought in two classmates, and
  // others before them, out of nowhere.
  // A quote ends a sentence too: in 'Mira walks in and bows "Erm hello..." She says
  // in her most feminine voice', her own walking in and her own voice were read as one
  // sentence about a stranger's voice arriving, and two strangers walked in. And only "a voice" or "voices" is someone else; "her voice" is not.
  const narration = withoutSpeech(message, '\n')
  const sentences = narration.split(/(?<=[.!?…])\s+|\n+/)
  for (const g of GROUPS) {
    if (sentences.some((s) => g.words.test(s) && (ARRIVING.test(s) || /\b(knock|knocks|knocked|knocking|footsteps)\b/i.test(s)))) return g
  }
  return null
}

/** Words that mean someone shows up, is heard or is seen. */
const ARRIVING =
  /\b(enter|enters|entered|entering|walk|walks|walked|walking|come|comes|came|coming|arrive|arrives|arrived|arriving|appear|appears|appeared|approach|approaches|approached|approaching|show(s|ed)? up|turn(s|ed)? up|run|runs|ran|rush|rushes|rushed|burst|bursts|step|steps|stepped|dive|dives|dived|dove|drop|drops|dropped|land|lands|landed|jump|jumps|jumped|leap|leaps|leapt|climb|climbs|stroll|strolls|wander|wanders|wandered|peek|peeks|poke|pokes|join|joins|joined|gather|gathers|crowd|crowds|hear|hears|heard|see|sees|saw|spot|spots|spotted|notice|notices|noticed|call|calls|called|shout|shouts|shouted|yell|yells|in the (hall|hallway|corridor|doorway|room)|at the (door|end|gate)|nearby|behind (her|him|them)|down the (hall|hallway|corridor))\b/i

/** The message with spoken words ("...", “...”, 「...」) taken out. */
export function withoutSpeech(message: string, gap = ' '): string {
  return message.replace(/"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』/g, gap)
}

/** Capitalised words after the first one ("Silverbrook", "Academy"), the names of places and groups. */
export function capitalised(line: string): string[] {
  const all = line.match(/\p{Lu}[\p{L}'-]+/gu) ?? []
  const first = line.trim().match(/^\S+/)?.[0] ?? ''
  return [...new Set(all.filter((w) => w !== first && w.length >= 3))]
}

/**
 * The note for the next reply, or null when your message mentions no unnamed people.
 * `player` is your own name and character text; `story` the messages so far, oldest
 * first (who appeared lately); `random` is Math.random unless a test passes its own.
 */
export function castHint(
  message: string,
  cast: CastMember[],
  player: { name: string; persona: string },
  story: string[],
  random: () => number = Math.random
): string | null {
  const group = mentionedGroup(message)
  if (group) {
    const picks = pickCast(group, message, cast, player, story, random)
    if (!picks.length) return null
    return (
      `${player.name}'s message brings in people without naming them. Make it a surprise and take them from this list ` +
      `(as many as the message suggests): ${picks.map(withBlurb).join('; ')}. Don't fall back on the most famous characters.`
    )
  }
  return arrivalNote(player, cast)
}

/**
 * On every other reply: small models also bring people in on their own, and it is always
 * the same famous few. This short note asks for no newcomers at all unless your message
 * brings someone. It never names anyone to leave out or send away (someone the player
 * becomes inseparable from must stay), and everyone already there stays.
 */
export function arrivalNote(player: { name: string }, cast: CastMember[]): string | null {
  // A world with nobody else in it has no one to keep out.
  const me = player.name.trim().toLowerCase()
  if (!cast.some((c) => c.name.trim().toLowerCase() !== me)) return null
  // It used to name two people "only if the scene truly calls for someone". Gemma read
  // any two names as an invitation: they walked in as soon as the quiet period ran out
  // (two classmates joining the player's first meeting with the headmaster). So it
  // names nobody now. Variety comes from the cast lists in the prompt instead, and new
  // people come in when your own message brings them.
  return (
    `Bring in nobody new this reply unless ${player.name}'s message brings someone in or the scene cannot go on without it. ` +
    `If someone must arrive, look past the usual famous faces to the cast lists above. Everyone already in the scene stays as the story has them.`
  )
}

function withBlurb(p: { name: string; blurb: string }): string {
  return p.blurb ? `${p.name} (${p.blurb.replace(/\.$/, '')})` : p.name
}

/**
 * The canon characters from your own place (the school, for a student), each with who they
 * are, so the narrator sees the whole class on equal footing with the OCs. Without it
 * the only canon students in the prompt were the ones the model already knows by heart.
 * Alphabetical, so the prompt stays the same from reply to reply. Null when your
 * character names no place, or nobody else is from there.
 */
export function localCast(
  cast: Array<CastMember & { isOriginal?: boolean }>,
  player: { name: string; persona: string }
): Array<{ name: string; blurb: string; pronouns: string }> {
  const me = player.name.trim().toLowerCase()
  const places = capitalised(originalBlurb(player.persona, player.name))
  if (!places.length) return []
  const people = new RegExp(`${GROUPS[0].fits.source}|${GROUPS[1].fits.source}`, 'i')
  return cast
    .filter((c) => !c.isOriginal && c.name.trim() && c.name.trim().toLowerCase() !== me)
    .map((c) => ({ name: c.name, blurb: originalBlurb(c.summary, c.name), pronouns: pronounsOf(c.summary) }))
    .filter(({ blurb }) => people.test(blurb) && places.every((p) => mentions(blurb, [p])))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_LOCAL_CANON)
}

function appears(text: string, c: CastMember): boolean {
  return mentions(text, [c.name, ...(c.aliases ?? [])]) || mentionsNamePart(text, c.name)
}

/** A random handful of characters who fit the group and the place. */
function pickCast(
  group: Group,
  message: string,
  cast: CastMember[],
  player: { name: string; persona: string },
  story: string[],
  random: () => number
): Array<{ name: string; blurb: string }> {
  const me = player.name.trim().toLowerCase()
  const recent = story.slice(-6).join('\n')
  // "Someone in the next room" in the dorms or a classroom is a student.
  const fits = group === GROUPS[2] && STUDENT_PLACES.test(`${recent}\n${message}`) ? GROUPS[0].fits : group.fits
  const fitting = cast
    .filter((c) => c.name.trim() && c.name.trim().toLowerCase() !== me)
    .map((c) => ({ c, blurb: originalBlurb(c.summary, c.name) }))
    // Your own companions (a familiar spirit: "bound to Mira Vale") come with you.
    .filter(({ blurb }) => !(me.length >= 2 && mentions(blurb, [player.name])))
    .filter(({ blurb }) => fits.test(blurb))
    // Someone named in the message is already there.
    .filter(({ c }) => !appears(message, c))
  // People from the same place as you come first: the capitalised words of your own
  // "who they are" line ("First-year student mage at Silverbrook Academy" → Silverbrook,
  // Academy). Only if too few share them all is everyone who fits used.
  const places = capitalised(originalBlurb(player.persona, player.name))
  const local = places.length ? fitting.filter(({ blurb }) => places.every((p) => mentions(blurb, [p]))) : []
  const from = local.length >= HINT_NAMES ? local : fitting
  return from
    .map(({ c, blurb }) => ({
      name: c.name,
      blurb,
      // Whoever was in the last few messages is less likely: the point is variety.
      score: random() - (appears(recent, c) ? 0.7 : 0)
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, HINT_NAMES)
    .map((p) => ({ name: p.name, blurb: p.blurb }))
}
