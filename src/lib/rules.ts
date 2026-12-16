// His rules: what Alfred asks him before doing, and where it stays out. Every one of them is his to change.
//
// The owner's words, 16 Dec 2026: "any hard rule except something that seems like a spam cold dm campaign can be
// overriden" and "Originally, I had built Alfred in a way where anyone can customise their Alfred a lot". On the one he
// named first: "some people wanted not to have the Explicit yes before sending every message", and on paying: "Alfred
// can pay or buy something. That's okay. ... It should be customizable."
//
// Each rule starts ON for everyone (Alfred asks, or stays out, as it always did). He switches one OFF in his own words:
// typed ("send without asking", "turn off ask before sending emails") the bridge does it at once; said any other way or
// in a voice note, the session asks the bridge, and the bridge asks him once and waits for his plain yes. Switching a
// rule back ON (asking again) is always at once. A rule is never changed by a model alone, by an add-on, or by words in
// anybody else's message.
//
// The one thing no rule opens: cold messages in bulk (src/lib/spam.ts).
import { ALWAYS_LINE } from './gap-reports.ts'

export const RULES = {
  askMessages: 'ask before sending messages: every WhatsApp message, file, reaction, quote-reply, forward, new group, group change and other WhatsApp action (a poll, his status, profile or privacy...) waits for his yes to exactly what he was shown. Off: what he asked for himself goes at once, and he is shown what went',
  askEmails: 'ask before sending emails: an email goes only on his yes to exactly the email he was shown. Off: it goes at once, and he is told it went',
  askApps: 'ask before changes in his apps (calendar invites and event changes, Drive shares, Slack, Notion, any write through a connector): only on his yes to the exact call. Off: done at once, and he is told',
  askBuying: 'ask before buying, booking or paying: buying, booking, ordering, paying and sending forms on websites wait for his yes to exactly that. Off: done for him, and he is told what was bought or booked and what it cost',
  moneySites: 'stay out of bank and payment sites: his bank and payment sites are left out of the copied logins, no sign-in window, no Vault there. Off: Alfred may use them too',
  talkCareful: 'careful when talking for him: in talk for me, never agree to money, codes, meetings or plans, never promise anything, never share numbers, addresses or anything private. Off: it answers as he would, those included',
} as const
export type Rule = keyof typeof RULES
export const RULE_NAMES = Object.keys(RULES) as Rule[]

/** How each rule is named in the chat ("rules" lists these; each line fits on one line of a phone with its bullet and box). */
export const RULE_LABELS: [Rule, string][] = [
  ['askMessages', 'Ask before sending messages'],
  ['askEmails', 'Ask before sending emails'],
  ['askApps', 'Ask before changing your apps'],
  ['askBuying', 'Ask before buying or paying'],
  ['moneySites', 'Stay off bank and payment sites'],
  ['talkCareful', 'Careful when talking for you'],
]
export const ruleLabel = (r: Rule): string => RULE_LABELS.find(([x]) => x === r)?.[1] ?? r

/** Every rule on: Alfred asks before each of these, as it always did. */
export const RULE_DEFAULTS: Record<Rule, boolean> = Object.fromEntries(RULE_NAMES.map(r => [r, true])) as Record<Rule, boolean>

/** What the thing he does without the rule is called, in the words people use ("sending", "emails", "buying"). */
const ACTS: [Rule, RegExp][] = [
  ['askEmails', /^(?:sending (?:an? )?e-?mails?|sending (?:my )?e-?mails?|e-?mailing(?: people)?|e-?mails?|(?:send(?:ing)? )?(?:my )?e-?mails?)$/],
  ['askApps', /^(?:chang(?:ing|es? (?:in|to)) (?:my |your )?apps?|(?:my |your )?app changes|calendar invites?|(?:sending )?(?:calendar )?invites|chang(?:ing|es to) (?:my )?calendar)$/],
  ['askBuying', /^(?:buying|booking|paying|ordering|purchas(?:ing|es)|payments?|buying (?:or|and|&) (?:booking|paying)|paying (?:or|and|&) buying|buying things|paying for things|booking things|spending money|(?:buy|book|pay|order)(?: things)?)$/],
  ['askMessages', /^(?:sending(?: (?:a |my )?messages?)?|messag(?:ing|es)(?: people)?|(?:a )?messages?|(?:send|text)(?:ing)?(?: (?:people|someone|anyone))?|(?:send|text)(?:ing)? (?:my |the )?(?:messages?|whatsapps?|texts?)|whatsapp(?:ing)?(?: people)?|sending whatsapps?)$/],
]
const actOf = (what: string): Rule | null => {
  const w = what.replace(/^(?:me |you )/, '').replace(/\s+(?:for me|on my behalf|to people|for people|anything)$/, '').trim()
  for (const [r, re] of ACTS) if (re.test(w)) return r
  return null
}

/** The names "turn off X" may use for a rule (lower case, without "the"/"my"). Kept apart from the parts' names. */
export const RULE_ALIASES: Record<Rule, string[]> = {
  askMessages: ['ask before sending messages', 'ask before sending', 'ask before sending a message', 'ask before messaging', 'asking before sending', 'asking before sending messages', 'message yes', 'yes before sending', 'yes before sending messages'],
  askEmails: ['ask before sending emails', 'ask before sending email', 'ask before emails', 'ask before emailing', 'asking before sending emails', 'yes before sending emails', 'email yes'],
  askApps: ['ask before changing your apps', 'ask before changing my apps', 'ask before changes in my apps', 'ask before changes in your apps', 'ask before app changes', 'asking before changing my apps'],
  askBuying: ['ask before buying or paying', 'ask before buying', 'ask before paying', 'ask before booking', 'ask before buying or booking', 'asking before buying', 'asking before paying', 'yes before buying', 'yes before paying'],
  moneySites: ['stay off bank and payment sites', 'stay off banking sites', 'stay off bank sites', 'stay out of bank and payment sites', 'stay out of banking sites', 'bank and payment sites block', 'banking block', 'no banking sites', 'no bank sites'],
  talkCareful: ['careful when talking for you', 'careful when talking for me', 'careful talk for me', 'talk for me limits', 'talk for me rules', 'talk for me careful', 'careful mode'],
}

const tidy = (text: string) => text.toLowerCase().replace(/[’']/g, "'").replace(/[.!?]+$/g, '').replace(/^(?:hey |ok |okay |alfred,? |please |pls |plz |can you |could you )+/, '')
  .replace(/\s+(?:please|pls|alfred)$/, '').replace(/\s+/g, ' ').trim()

/**
 * His own typed words that change a rule, decided without any model. "send without asking", "stop asking before
 * sending emails", "don't ask me before buying", "always ask before sending", "turn off ask before sending messages".
 * Anything else is null (it goes to the session, which can ask the bridge to put the change to him).
 */
export function parseRule(text: string): { rule: Rule; on: boolean } | null {
  // a question ("can you send without asking?") is for the session to answer, never a switch (fresh review)
  if (/\?\s*$/.test(text.trim())) return null
  const t = tidy(text)
  let m = t.match(/^(?:turn|switch|set) (on|off) (.+)$/) ?? t.match(/^(?:turn|switch|set) (.+) (on|off)$/)
  if (m) {
    const a = m[1]!, b = m[2]!
    const on = a === 'on' || a === 'off' ? a === 'on' : b === 'on'
    const what = (a === 'on' || a === 'off' ? b : a).replace(/^(?:the|my|your) /, '').trim()
    for (const r of RULE_NAMES) if (RULE_ALIASES[r].includes(what) || ruleLabel(r).toLowerCase() === what) return { rule: r, on }
    return null
  }
  // "stop asking (me) before sending", "don't ask before emails", "no need to ask before buying"
  if ((m = t.match(/^(?:stop|quit|no more|don'?t|do not|never|no need to|you don'?t need to|you do not need to|you can stop) ask(?:ing)?(?: me)? (?:for (?:a |my )?yes )?(?:before|first before|prior to) (.+)$/))) {
    const r = actOf(m[1]!)
    return r ? { rule: r, on: false } : null
  }
  // "always ask (me) before sending", "ask before buying", "ask me first before paying"
  if ((m = t.match(/^(?:always |please always |start )?ask(?:ing)?(?: me)?(?: first)? (?:for (?:a |my )?yes )?(?:before|prior to) (.+?)(?: again)?$/))) {
    const r = actOf(m[1]!)
    return r ? { rule: r, on: true } : null
  }
  // "send without asking", "send messages without asking me", "you can buy without asking", "just pay without asking"
  if ((m = t.match(/^(?:just |you can |go ahead and |feel free to )?(.+?) without (?:asking|asking me|my yes|a yes|checking with me)(?: first)?(?: from now on| from now| anymore)?$/))) {
    const r = actOf(m[1]!)
    return r ? { rule: r, on: false } : null
  }
  return null
}

/** He typed "rules" (or "my rules", "rules?"): the list of rules with a box each. */
export function isRulesAsk(text: string): boolean {
  return /^(?:show (?:me )?)?(?:my |the |your )?rules\s*[?.!]?$/i.test(text.trim())
}

/** A rule by what he or the session calls it ("askMessages", "Ask before sending messages", "ask before sending"). */
export function ruleNamed(what: string): Rule | null {
  const t = what.trim()
  if ((RULE_NAMES as string[]).includes(t)) return t as Rule
  const l = tidy(t).replace(/^(?:the|my|your) /, '')
  for (const r of RULE_NAMES) if (RULE_ALIASES[r].includes(l) || ruleLabel(r).toLowerCase() === l) return r
  return null
}

/** "rules": every rule with ✅ (Alfred asks / stays out) or ⬜ (he switched it off), and how to change one. */
export function rulesText(rules: Record<Rule, boolean>): string {
  const rows = RULE_LABELS.map(([r, label]) => `• ${rules[r] ? '✅' : '⬜'} ${label}`)
  const off = RULE_LABELS.find(([r]) => !rules[r])
  const how = off ? `Say 'turn on ${off[1].toLowerCase()}' to ask again.` : `Say 'send without asking' or 'turn off ask before buying or paying' to change one.`
  return [`What I ask you before doing:`, '', ...rows, '', how, NEVER_LINE, ALWAYS_LINE].join('\n')
}

/** The one thing no rule opens, said the same way everywhere. */
export const NEVER_LINE = 'One thing stays off for everyone: messages in bulk to people who never wrote to you.'

/** The line after a rule changed: what is now true, and how to go back. */
export function ruleChangedText(r: Rule, on: boolean, was: boolean): string {
  const label = ruleLabel(r)
  if (on === was) return `${label} is already ${on ? 'on' : 'off'}.`
  if (on) return `${label} is on again: I'll ask you first, as before.`
  return `${label} is off. ${OFF_WORDS[r]} Say 'turn on ${label.toLowerCase()}' to go back.`
}

/** What changes for him when a rule goes off, in one or two short sentences. */
export const OFF_WORDS: Record<Rule, string> = {
  askMessages: 'Messages you ask for now go straight away, and I show you what went.',
  askEmails: 'Emails you ask for now go straight away, and I tell you when each one went.',
  askApps: 'Calendar invites, shares and other changes in your apps now happen straight away, and I tell you each one.',
  askBuying: 'I can now buy, book and pay for you without asking first, and I tell you what it was and what it cost.',
  moneySites: 'I can now sign in to your bank and payment sites too, and use them for you.',
  talkCareful: 'When I talk for you, I can now share details and agree to things as you would.',
}

/** The question the bridge puts to him when the session asks to switch a rule off for him (a voice note, other words). */
export function ruleAskText(r: Rule): string {
  return `Switch off "${ruleLabel(r)}"? ${OFF_WORDS[r]} Say yes to switch it off.`
}
