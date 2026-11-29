/**
 * Voice commands: turn one spoken sentence into a structured intent.
 *
 * Pure and deterministic (no AI, no I/O) so it works with no keys and is easy to test.
 * Names are matched only against what really exists in the workspace (projects, people,
 * statuses, task keys), which keeps a word like "for" or "in" in a task title from being
 * mistaken for a person or project. The server turns the intent into concrete actions.
 */

export type Priority = "low" | "medium" | "high" | "urgent";
export type ItemType = "task" | "bug" | "story" | "epic";
export type InviteRole = "admin" | "member" | "viewer" | "guest";
export type PageId =
  | "home" | "inbox" | "docs" | "goals" | "portfolio" | "groups" | "activity" | "members" | "billing" | "sharing"
  | "integrations" | "security" | "account" | "notifications" | "calendar-feed" | "workspaces" | "how-it-works" | "project" | "task";
export type ViewId = "board" | "list" | "table" | "sprints" | "calendar" | "timeline" | "workload" | "dashboard" | "whiteboards";

export type VoiceIntent =
  | { kind: "create_task"; title: string; projectKey: string | null; assignee: string | null; priority: Priority | null; type: ItemType; due: string | null; status: string | null }
  | { kind: "update_task"; ref: string; status?: string; assignee?: string | null; priority?: Priority; due?: string | null; title?: string; points?: number | null; estimate?: number | null; sprint?: "current" | "next" | "backlog" }
  | { kind: "question"; topic: QuestionTopic; range?: "today" | "tomorrow" | "week" | "next_week"; status?: string; ref?: string; projectKey?: string | null; mine?: boolean }
  | { kind: "tag"; ref: string; tag: string; on: boolean }
  | { kind: "checklist"; ref: string; text: string }
  | { kind: "subtask"; ref: string; title: string }
  | { kind: "watch"; ref: string; on: boolean }
  | { kind: "log_time"; ref: string; minutes: number; date: string }
  | { kind: "read_all" }
  | { kind: "sprint_action"; action: "start" | "complete"; projectKey: string | null }
  | { kind: "time_off"; start: string; end: string }
  | { kind: "comment"; ref: string; text: string }
  | { kind: "start_timer"; ref: string }
  | { kind: "stop_timer" }
  | { kind: "create_project"; name: string; template: string | null }
  | { kind: "create_workspace"; name: string }
  | { kind: "create_doc"; title: string }
  | { kind: "create_goal"; title: string; due: string | null }
  | { kind: "create_sprint"; projectKey: string | null; name: string | null }
  | { kind: "invite"; email: string; role: InviteRole }
  | { kind: "navigate"; page: PageId; projectKey?: string | null; view?: ViewId | null; ref?: string | null }
  | { kind: "search"; query: string }
  | { kind: "help" }
  | { kind: "unknown" };

export type QuestionTopic = "mine" | "due" | "overdue" | "in_status" | "task" | "workload" | "sprint" | "inbox" | "timer" | "summary";

export type ParseContext = {
  /** Today as YYYY-MM-DD (the user's local date). */
  today: string;
  projects: { key: string; name: string }[];
  members: { name: string }[];
  /** Status (column) names of the project in view, e.g. ["To do", "In progress", "Review", "Done"]. */
  statuses: string[];
  currentProjectKey?: string | null;
  /** The task open in the drawer, e.g. "ENG-12", for "this task". */
  currentTaskRef?: string | null;
};

/* --------------------------------- helpers --------------------------------- */

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alt = (words: string[]) => [...new Set(words.filter(Boolean))].sort((a, b) => b.length - a.length).map(esc).join("|");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const sentence = (s: string) => {
  const t = squash(s).replace(/^["'“”‘’]+|["'“”‘’.]+$/g, "");
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
};

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, thirty: 30,
};
const toNumber = (w: string) => (/^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w.toLowerCase()] ?? NaN);

/** Strip polite filler and wake words: "hey SyncSprint, could you please …" → "…". */
export function cleanUtterance(raw: string): string {
  let t = squash(raw).replace(/[.!?]+$/, "");
  t = t.replace(/^(?:hey|hi|ok|okay)\s+(?:sync\s?sprint)\s*,?\s*/i, "");
  t = t.replace(/^(?:sync\s?sprint)\s*,?\s*/i, "");
  for (let i = 0; i < 2; i++) {
    t = t.replace(/^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?/i, "");
    t = t.replace(/^(?:please|i\s+want\s+to|i'?d\s+like\s+to|i\s+need\s+to|let'?s|lets|go\s+ahead\s+and)\s+/i, "");
  }
  return squash(t.replace(/\s*,?\s*(?:please|thanks|thank\s+you)$/i, ""));
}

/* ---------------------------------- dates ---------------------------------- */

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_ALT = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const atUTC = (s: string) => new Date(`${s}T00:00:00Z`);
const plusDays = (s: string, n: number) => iso(new Date(atUTC(s).getTime() + n * 86_400_000));
const mondayIndex = (s: string) => (atUTC(s).getUTCDay() + 6) % 7;
const monthIndex = (w: string) => MONTHS.findIndex((m) => m.startsWith(w.toLowerCase().slice(0, 3)));

/** The date words we understand after "due" / "by": today, tomorrow, Friday, next Monday, in 3 days, 5 December … */
export const DATE_PATTERN = [
  "today", "tonight", "tomorrow", "the\\s+day\\s+after\\s+tomorrow", "day\\s+after\\s+tomorrow",
  "(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+|next\\s+)?(?:week|month)", "next\\s+(?:week|month)",
  "in\\s+(?:\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|thirty)\\s+(?:days?|weeks?|months?)",
  `(?:this\\s+|next\\s+|on\\s+)?(?:${DAYS.join("|")})`,
  `(?:on\\s+)?(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH_ALT})`,
  `(?:on\\s+)?(?:${MONTH_ALT})\\s+(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?`,
  "\\d{4}-\\d{2}-\\d{2}",
].join("|");

export function parseSpokenDate(phrase: string, today: string): string | null {
  const p = squash(phrase.toLowerCase()).replace(/^(?:on|the)\s+/, "");
  if (/^(today|tonight)$/.test(p)) return today;
  if (p === "tomorrow") return plusDays(today, 1);
  if (/^(the\s+)?day\s+after\s+tomorrow$/.test(p)) return plusDays(today, 2);
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
  if (p === "next week") return plusDays(today, 7);
  if (/^end\s+of\s+(the\s+|this\s+)?week$/.test(p)) return plusDays(today, (4 - mondayIndex(today) + 7) % 7);
  if (/^end\s+of\s+next\s+week$/.test(p)) return plusDays(today, ((4 - mondayIndex(today) + 7) % 7) + 7);
  if (/^end\s+of\s+(the\s+|this\s+)?month$/.test(p) || p === "end of next month") {
    const d = atUTC(today);
    const extra = p.includes("next") ? 2 : 1;
    return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + extra, 0)));
  }
  if (p === "next month") {
    const d = atUTC(today);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).getUTCDate();
    return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, Math.min(d.getUTCDate(), last))));
  }
  let m = p.match(/^in\s+(\w+)\s+(day|week|month)s?$/);
  if (m) {
    const n = toNumber(m[1]!);
    if (!Number.isFinite(n)) return null;
    if (m[2] === "day") return plusDays(today, n);
    if (m[2] === "week") return plusDays(today, n * 7);
    const d = atUTC(today);
    return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate())));
  }
  m = p.match(new RegExp(`^(this\\s+|next\\s+)?(${DAYS.join("|")})$`));
  if (m) {
    const target = DAYS.indexOf(m[2]!);
    const now = mondayIndex(today);
    // "next Friday" = Friday of next week; "this Friday" / "Friday" = the coming one
    // ("Friday" said on a Friday means a week from today, "this Friday" means today).
    if (m[1]?.startsWith("next")) return plusDays(today, 7 - now + target);
    let diff = (target - now + 7) % 7;
    if (!m[1] && diff === 0) diff = 7;
    return plusDays(today, diff);
  }
  m = p.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})$`)) ?? null;
  let day: number | null = null;
  let mon = -1;
  if (m) {
    day = Number(m[1]);
    mon = monthIndex(m[2]!);
  } else {
    m = p.match(new RegExp(`^(${MONTH_ALT})\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?$`));
    if (m) {
      mon = monthIndex(m[1]!);
      day = Number(m[2]);
    }
  }
  if (day && mon >= 0) {
    const t = atUTC(today);
    let year = t.getUTCFullYear();
    const candidate = new Date(Date.UTC(year, mon, day));
    if (candidate.getUTCMonth() !== mon) return null; // 31 June
    if (iso(candidate) < today) year += 1; // "5 March" said in December means next year
    return iso(new Date(Date.UTC(year, mon, day)));
  }
  return null;
}

/* ------------------------------ entity finders ------------------------------ */

type Found<T> = { value: T; start: number; end: number } | null;

/** Find a task key: "ENG-12", "eng 12", "E N G 12", "task 12" (current project), "this task". */
export function findTaskRef(text: string, ctx: ParseContext): Found<string> {
  const keys = ctx.projects.map((p) => p.key.toUpperCase());
  const direct = new RegExp(`\\b(${keys.map(esc).join("|") || "(?!)"})\\s*-?\\s*(\\d{1,6})\\b`, "i");
  let m = text.match(direct);
  if (m && m.index !== undefined) return { value: `${m[1]!.toUpperCase()}-${Number(m[2])}`, start: m.index, end: m.index + m[0].length };
  const spelled = text.match(/\b((?:[a-z]\s){1,9}[a-z])\s*-?\s*(\d{1,6})\b/i);
  if (spelled && spelled.index !== undefined) {
    const key = spelled[1]!.replace(/\s/g, "").toUpperCase();
    if (keys.includes(key)) return { value: `${key}-${Number(spelled[2])}`, start: spelled.index, end: spelled.index + spelled[0].length };
  }
  m = text.match(/\b(?:task|ticket|issue|bug|story|card|item)\s+(?:number\s+)?(\d{1,6})\b/i);
  if (m && m.index !== undefined && ctx.currentProjectKey) {
    return { value: `${ctx.currentProjectKey.toUpperCase()}-${Number(m[1])}`, start: m.index, end: m.index + m[0].length };
  }
  m = text.match(/\b(?:this|that|the\s+current|the\s+open)\s+(?:task|ticket|issue|bug|story|card|item|one)\b/i);
  if (m && m.index !== undefined && ctx.currentTaskRef) return { value: ctx.currentTaskRef, start: m.index, end: m.index + m[0].length };
  return null;
}

/** Statuses are matched against the project's columns plus common synonyms. */
const STATUS_SYNONYMS: [RegExp, string][] = [
  [/^(?:done|complete|completed|finished|closed|resolved|shipped)$/, "done"],
  [/^(?:in\s+progress|doing|started|in\s+development|wip|working\s+on\s+it)$/, "in progress"],
  [/^(?:to\s*do|todo|backlog|not\s+started|open)$/, "to do"],
  [/^(?:review|in\s+review|code\s+review|qa|testing|in\s+testing)$/, "review"],
];
function statusAlternatives(ctx: ParseContext) {
  return alt([...ctx.statuses.map((s) => s.toLowerCase()), "done", "complete", "completed", "finished", "closed", "resolved", "in progress", "doing", "in development", "to do", "todo", "backlog", "not started", "review", "in review", "code review", "qa", "testing", "in testing"]);
}
/** Normalise a spoken status to a column name when one matches, else to a canonical synonym. */
export function canonicalStatus(spoken: string, ctx: ParseContext): string {
  const s = squash(spoken.toLowerCase());
  const exact = ctx.statuses.find((c) => c.toLowerCase() === s);
  if (exact) return exact;
  for (const [re, canon] of STATUS_SYNONYMS) if (re.test(s)) return canon;
  return spoken;
}

function memberAlternatives(ctx: ParseContext) {
  const names = ctx.members.flatMap((m) => {
    const full = m.name.trim().toLowerCase();
    return [full, full.split(/\s+/)[0]!];
  });
  return alt(names);
}

/* --------------------------------- clauses --------------------------------- */

type Clause = { start: number; end: number };
function cut(text: string, clauses: Clause[]) {
  const sorted = [...clauses].sort((a, b) => b.start - a.start);
  let out = text;
  for (const c of sorted) out = `${out.slice(0, c.start)} ${out.slice(c.end)}`;
  return squash(out.replace(/\s+,/g, ",").replace(/,\s*,/g, ","));
}

function matchClause(text: string, re: RegExp): { m: RegExpMatchArray; clause: Clause } | null {
  const m = text.match(re);
  if (!m || m.index === undefined) return null;
  return { m, clause: { start: m.index, end: m.index + m[0].length } };
}

function findPriority(text: string) {
  const r =
    matchClause(text, /\b(?:with\s+|at\s+|as\s+)?(?:an?\s+)?(urgent|critical|high|medium|normal|low)\s+priority\b/i) ??
    matchClause(text, /\b(?:with\s+|and\s+)?(?:the\s+)?priority\s+(?:of\s+(?:REF|it|this(?:\s+\w+)?)\s+)?(?:to\s+|is\s+|of\s+|as\s+)?(urgent|critical|high|medium|normal|low)\b/i) ??
    matchClause(text, /\b(?:mark(?:ed)?\s+(?:it\s+)?(?:as\s+)?|as\s+|make\s+it\s+)?(urgent|critical|asap)\b/i);
  if (!r) return null;
  const word = r.m[1]!.toLowerCase();
  const value: Priority = word === "critical" || word === "asap" ? "urgent" : word === "normal" ? "medium" : (word as Priority);
  return { value, clause: r.clause };
}

function findDue(text: string, today: string) {
  const r = matchClause(text, new RegExp(`\\b(?:and\\s+)?(?:it'?s\\s+|is\\s+)?(?:due(?:\\s+date)?(?:\\s+(?:is|to|on|by))?|by|before|deadline(?:\\s+is)?)\\s+(${DATE_PATTERN})\\b`, "i"));
  if (!r) return null;
  const value = parseSpokenDate(r.m[1]!, today);
  return value ? { value, clause: r.clause } : null;
}

function findAssignee(text: string, ctx: ParseContext, allowFor: boolean) {
  const names = memberAlternatives(ctx);
  const who = names ? `me|myself|${names}` : "me|myself";
  let r = matchClause(text, new RegExp(`\\b(?:and\\s+)?(?:re)?(?:assign(?:ed)?|give|hand)\\s+(?:it\\s+|this\\s+|REF\\s+)?(?:over\\s+)?to\\s+(${who})\\b`, "i"));
  if (!r && allowFor && names) r = matchClause(text, new RegExp(`\\bfor\\s+(${who})\\b`, "i"));
  if (!r) return null;
  const v = r.m[1]!.toLowerCase();
  return { value: v === "me" || v === "myself" ? "me" : r.m[1]!, clause: r.clause };
}

function findProject(text: string, ctx: ParseContext) {
  const names = alt(ctx.projects.flatMap((p) => [p.name.toLowerCase(), p.key.toLowerCase()]));
  if (!names) return null;
  const r = matchClause(text, new RegExp(`\\b(?:in|to|into|under|on|for|of|from|about|across)\\s+(?:the\\s+)?(?:project\\s+)?(${names})(?:\\s+(?:project|board|space))?\\b`, "i"));
  if (!r) return null;
  const said = r.m[1]!.toLowerCase();
  const project = ctx.projects.find((p) => p.key.toLowerCase() === said) ?? ctx.projects.find((p) => p.name.toLowerCase() === said)!;
  return { value: project.key, clause: r.clause };
}

/* ---------------------------------- parse ---------------------------------- */

const TEMPLATE_WORDS: [RegExp, string][] = [
  [/scrum|sprint/i, "builtin:scrum"],
  [/kanban|bug\s*tracking|bugs?/i, "builtin:kanban-bugs"],
  [/marketing|campaign/i, "builtin:marketing"],
  [/client\s*onboarding|onboarding/i, "builtin:client-onboarding"],
  [/roadmap|product/i, "builtin:roadmap"],
];
const TEMPLATE_ALT = "scrum|kanban|bug\\s+tracking|marketing(?:\\s+campaign)?|client\\s+onboarding|(?:product\\s+)?roadmap";
const templateId = (w: string | undefined) => (w ? (TEMPLATE_WORDS.find(([re]) => re.test(w))?.[1] ?? null) : null);

const PAGES: [RegExp, PageId][] = [
  [/^(?:home|workspace\s+home|start|main\s+page)$/, "home"],
  [/^(?:inbox|notifications|messages|alerts|my\s+inbox)$/, "inbox"],
  [/^(?:docs?|documents?|wiki|notes)$/, "docs"],
  [/^(?:goals?|okrs?|objectives)$/, "goals"],
  [/^(?:portfolio|all\s+projects|projects)$/, "portfolio"],
  [/^(?:groups?|teams?)$/, "groups"],
  [/^(?:activity|activity\s+log|history|audit\s+log)$/, "activity"],
  [/^(?:members|people|team\s+members|users|settings)$/, "members"],
  [/^(?:billing|plan|subscription|billing\s+and\s+plan|pricing)$/, "billing"],
  [/^(?:share\s+links?|sharing)$/, "sharing"],
  [/^(?:integrations?|slack|github|apps)$/, "integrations"],
  [/^(?:security|security\s+settings|sso)$/, "security"],
  [/^(?:my\s+)?(?:account|profile|sign[-\s]?in\s+(?:and|&)\s+security|password)$/, "account"],
  [/^(?:notification\s+settings|my\s+notifications)$/, "notifications"],
  [/^(?:calendar\s+feed|my\s+calendar\s+feed)$/, "calendar-feed"],
  [/^(?:workspaces|all\s+workspaces|my\s+workspaces)$/, "workspaces"],
  [/^(?:how\s+it\s+works|the\s+tour|tour|tutorial|guide)$/, "how-it-works"],
];
const VIEWS: [RegExp, ViewId][] = [
  [/board|kanban/, "board"],
  [/list/, "list"],
  [/table|spreadsheet/, "table"],
  [/sprints?|backlog/, "sprints"],
  [/calendar/, "calendar"],
  [/timeline|gantt|roadmap/, "timeline"],
  [/workload|capacity/, "workload"],
  [/dashboard|charts?|reports?|analytics|stats/, "dashboard"],
  [/whiteboards?|mind\s*maps?/, "whiteboards"],
];

const NAV_VERB = /^(?:open|go\s+to|goto|show(?:\s+me)?|take\s+me\s+to|switch\s+to|navigate\s+to|bring\s+up|view|jump\s+to|pull\s+up)\s+(?:the\s+|my\s+|our\s+)?/i;

function parseNavigation(rest: string, ctx: ParseContext): VoiceIntent | null {
  const phrase = squash(rest.toLowerCase().replace(/\b(?:page|tab|view|screen|section)$/, ""));
  for (const [re, page] of PAGES) if (re.test(phrase)) return { kind: "navigate", page };
  const proj = ctx.projects.find((p) => new RegExp(`\\b(?:${esc(p.name.toLowerCase())}|${esc(p.key.toLowerCase())})\\b`).test(phrase));
  const view = VIEWS.find(([re]) => re.test(phrase))?.[1] ?? null;
  if (proj || (view && ctx.currentProjectKey)) {
    // "open engineering", "show the timeline", "open the marketing launch calendar"
    const leftover = squash(
      phrase
        .replace(proj ? new RegExp(`\\b(?:${esc(proj.name.toLowerCase())}|${esc(proj.key.toLowerCase())})\\b`) : /$^/, "")
        .replace(/\b(?:board|kanban|list|table|spreadsheet|sprints?|backlog|calendar|timeline|gantt|roadmap|workload|capacity|dashboard|charts?|reports?|analytics|stats|whiteboards?|mind\s*maps?|project|view|for|of|in|the)\b/g, ""),
    );
    if (!leftover) return { kind: "navigate", page: "project", projectKey: proj?.key ?? ctx.currentProjectKey ?? null, view };
  }
  return null;
}

/** Durations: "2 hours", "90 minutes", "an hour and a half", "half an hour", "1.5h", "2 hours and 15 minutes". */
export function parseDuration(phrase: string): number | null {
  const p = squash(phrase.toLowerCase());
  if (/^half\s+an?\s+hour$/.test(p)) return 30;
  if (/^(?:an?|one)\s+hour\s+and\s+a\s+half$/.test(p)) return 90;
  const m = p.match(/^(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(hours?|hrs?|h|minutes?|mins?|m)(?:\s+and\s+(\d+)\s*(?:minutes?|mins?|m))?(?:\s+and\s+a\s+half)?$/);
  if (!m) return null;
  const n = /^\d/.test(m[1]!) ? Number(m[1]) : toNumber(m[1]!);
  if (!Number.isFinite(n) || n <= 0) return null;
  let minutes = /^h/.test(m[2]!) ? n * 60 : n;
  if (m[3]) minutes += Number(m[3]);
  if (/and\s+a\s+half$/.test(p)) minutes += /^h/.test(m[2]!) ? 30 : 0;
  return Math.round(minutes);
}
const DURATION_PATTERN = "half\\s+an?\\s+hour|(?:an?|one)\\s+hour\\s+and\\s+a\\s+half|(?:\\d+(?:\\.\\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\s*(?:hours?|hrs?|h|minutes?|mins?|m)(?:\\s+and\\s+\\d+\\s*(?:minutes?|mins?|m))?(?:\\s+and\\s+a\\s+half)?";

/** Questions about the workspace: answered from live data, nothing is changed. */
function parseQuestion(text: string, ctx: ParseContext): VoiceIntent | null {
  const l = text.toLowerCase();
  const mine = /\b(?:i|me|my|mine)\b/.test(l);
  const proj = findProject(text, ctx)?.value ?? null;
  const asks = /^(?:what|whats|what's|which|who|whos|who's|how|hows|how's|any|anything|is|are|do|does|did|show|list|tell|give|read|when|catch|summari[sz]e)\b/.test(l);
  if (!asks) return null;

  if (/\b(?:timer|tracking)\b/.test(l) && /\b(?:how\s+long|running|at|status)\b/.test(l)) return { kind: "question", topic: "timer" };
  if (/\b(?:notifications?|messages?|mentions?|inbox)\b|\bwhat\s+did\s+i\s+miss\b|\bunread\b/.test(l)) return { kind: "question", topic: "inbox" };
  if (/\b(?:summary|overview|status\s+update|update\s+me|catch\s+me\s+up|what(?:'s|s|\s+is)\s+(?:going\s+on|happening|new)|daily\s+(?:standup|summary)|summari[sz]e)\b/.test(l)) return { kind: "question", topic: "summary", projectKey: proj };
  if (/\bsprint\b/.test(l)) return { kind: "question", topic: "sprint", projectKey: proj };
  if (/\b(?:overloaded|over\s+capacity|workload|capacity|who(?:'s|s|\s+is)\s+(?:busy|free|available)|who\s+has\s+(?:too\s+much|room|time))\b/.test(l)) return { kind: "question", topic: "workload" };
  if (/\b(?:overdue|past\s+due|late|behind)\b/.test(l)) return { kind: "question", topic: "overdue", mine, projectKey: proj };
  const due = l.match(/\bdue\s+(today|tomorrow|this\s+week|next\s+week)\b/) ?? l.match(/\b(today|tomorrow|this\s+week|next\s+week)\b.*\bdue\b/);
  if (due) {
    const r = due[1]!.replace(/\s+/g, " ");
    return { kind: "question", topic: "due", range: r === "this week" ? "week" : r === "next week" ? "next_week" : (r as "today" | "tomorrow"), mine, projectKey: proj };
  }
  const ref = findTaskRef(text, ctx);
  if (ref) return { kind: "question", topic: "task", ref: ref.value };
  if (/\b(?:assigned\s+to\s+me|on\s+my\s+plate|my\s+(?:open\s+)?(?:tasks|tickets|work)|should\s+i\s+(?:work\s+on|do)|am\s+i\s+working\s+on|do\s+i\s+have)\b/.test(l)) return { kind: "question", topic: "mine", projectKey: proj };
  const st =
    text.match(new RegExp(`\\b(?:in|still\\s+in|under)\\s+(?:the\\s+)?(${statusAlternatives(ctx)})\\b`, "i")) ??
    text.match(/(?:\b(?:are|is|still|currently)|\bwhat'?s|\bwhats)\s+(?:still\s+)?(in\s+progress|in\s+review|in\s+testing|done|completed|finished|blocked)\b/i);
  if (st && /\b(?:what|which|how\s+many|show|list|any)\b/.test(l)) return { kind: "question", topic: "in_status", status: canonicalStatus(st[1]!, ctx), projectKey: proj };
  return null;
}

export function parseVoiceCommand(raw: string, ctx: ParseContext): VoiceIntent {
  const text = cleanUtterance(raw);
  if (!text) return { kind: "unknown" };
  const lower = text.toLowerCase();

  if (/^(?:help|what\s+can\s+(?:i|you)\s+(?:say|do|ask)|show\s+(?:me\s+)?(?:the\s+)?commands|commands|how\s+do\s+i\s+use\s+(?:this|voice))\b/.test(lower)) return { kind: "help" };

  if (/^(?:stop|end|pause|finish)\s+(?:the\s+|my\s+)?(?:timer|time\s+tracking|tracking|clock)\b/.test(lower)) return { kind: "stop_timer" };

  if (/^(?:mark|set)\s+(?:all\s+)?(?:of\s+)?(?:my\s+)?(?:notifications|inbox|messages)\s+(?:as\s+)?read\b|^(?:clear|empty)\s+(?:my\s+)?(?:inbox|notifications)\b|^mark\s+(?:everything|all)\s+(?:as\s+)?read\b/.test(lower)) return { kind: "read_all" };

  // Sprints: "start the next sprint", "complete the current sprint in Engineering".
  let sm = text.match(/^(start|begin|kick\s+off|complete|finish|end|close)\s+(?:the\s+)?(?:next|new|planned|current|active|this|running)?\s*sprint\b(.*)$/i);
  if (sm) {
    const proj = findProject(sm[2]!, ctx);
    return { kind: "sprint_action", action: /^(?:start|begin|kick)/i.test(sm[1]!) ? "start" : "complete", projectKey: proj?.value ?? null };
  }

  // Time off for yourself: "I'm off on Friday", "book time off from Monday to Wednesday".
  sm = text.match(new RegExp(`^(?:i(?:'m|\\s+am|\\s+will\\s+be|'ll\\s+be)\\s+(?:off|out|away|sick|on\\s+(?:leave|vacation|holiday))|(?:book|add|take|request|log)\\s+(?:a\\s+)?(?:day\\s+off|time\\s+off|leave|vacation|holiday|sick\\s+day))\\s+(?:on\\s+|for\\s+|from\\s+)?(${DATE_PATTERN})(?:\\s+(?:to|until|till|through)\\s+(${DATE_PATTERN}))?$`, "i"));
  if (sm) {
    const start = parseSpokenDate(sm[1]!, ctx.today);
    const end = sm[2] ? parseSpokenDate(sm[2], ctx.today) : start;
    if (start && end && end >= start) return { kind: "time_off", start, end };
  }

  const question = parseQuestion(text, ctx);
  if (question) return question;

  // Create a workspace / project / doc / goal / sprint (checked before tasks: "create a project called…").
  let m = text.match(/^(?:create|add|make|start|set\s+up|new|open)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:workspace|organi[sz]ation|company(?:\s+workspace)?)\s+(?:called|named|titled|for)?\s*(.+)$/i);
  if (m) return { kind: "create_workspace", name: sentence(m[1]!) };

  m = text.match(new RegExp(`^(?:create|add|make|start|set\\s+up|new)\\s+(?:a\\s+|an\\s+)?(?:new\\s+)?(?:(${TEMPLATE_ALT})\\s+)?project\\s+(?:called|named|titled|for)?\\s*(.+?)(?:\\s+(?:using|with|from|based\\s+on|on)\\s+(?:the\\s+|a\\s+)?(${TEMPLATE_ALT})(?:\\s+template)?)?$`, "i"));
  if (m) return { kind: "create_project", name: sentence(m[2]!), template: templateId(m[3] ?? m[1]) };

  m = text.match(/^(?:create|add|make|start|write|new|open)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:doc|document|page|note|wiki\s+page)\s+(?:called|named|titled|about|on|for)?\s*(.+)$/i);
  if (m) return { kind: "create_doc", title: sentence(m[1]!) };

  m = text.match(/^(?:create|add|make|set|new)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:goal|objective|okr)\s+(?:called|named|titled|to|for)?\s*(.+)$/i);
  if (m) {
    const due = findDue(m[1]!, ctx.today);
    const title = due ? cut(m[1]!, [due.clause]) : m[1]!;
    return { kind: "create_goal", title: sentence(title), due: due?.value ?? null };
  }

  m = text.match(/^(?:create|add|plan|make|new|set\s+up)\s+(?:a\s+|the\s+)?(?:new\s+|next\s+)?sprint\b(.*)$/i);
  if (m) {
    const proj = findProject(m[1]!, ctx);
    const rest = proj ? cut(m[1]!, [proj.clause]) : m[1]!;
    const name = rest.match(/(?:called|named|titled)\s+(.+)$/i)?.[1];
    return { kind: "create_sprint", projectKey: proj?.value ?? null, name: name ? sentence(name) : null };
  }

  // Invite someone: "invite sam at acme dot com as an admin".
  m = text.match(/^(?:invite|add)\s+(.+?)(?:\s+(?:as|to\s+be)\s+(?:an?\s+)?(admin|administrator|member|viewer|guest|client))?(?:\s+(?:to|into)\s+(?:the\s+|this\s+)?(?:workspace|team|company))?$/i);
  if (m) {
    const email = m[1]!.toLowerCase().replace(/\s+at\s+/g, "@").replace(/\s+dot\s+/g, ".").replace(/\s+/g, "");
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) {
      const r = m[2]?.toLowerCase();
      const role: InviteRole = r === "admin" || r === "administrator" ? "admin" : r === "viewer" ? "viewer" : r === "guest" || r === "client" ? "guest" : "member";
      return { kind: "invite", email, role };
    }
  }

  // Create a task: "create a bug called login fails on Safari, assign it to Sam, high priority, due Friday".
  m = text.match(/^(?:create|add|make|new|log|file|raise|open|start|put\s+in|write\s+up)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:(urgent|critical|high[\s-]priority|low[\s-]priority|quick)\s+)?(?:new\s+)?(task|ticket|bug|issue|story|user\s+story|epic|to-?do|card|item)\b\s*(.*)$/i);
  if (m && !findTaskRef(m[3]!, ctx)) {
    // "an urgent task …", "a high-priority bug …"
    const adjective = m[1]?.toLowerCase().replace(/[\s-]priority$/, "") ?? null;
    const adjectivePriority: Priority | null = adjective === "urgent" || adjective === "critical" ? "urgent" : adjective === "high" ? "high" : adjective === "low" ? "low" : null;
    const noun = m[2]!.toLowerCase();
    const type: ItemType = noun === "bug" ? "bug" : noun.includes("story") ? "story" : noun === "epic" ? "epic" : "task";
    let rest = m[3]!;
    const clauses: Clause[] = [];
    const due = findDue(rest, ctx.today);
    if (due) clauses.push(due.clause);
    const pri = findPriority(rest);
    if (pri) clauses.push(pri.clause);
    const who = findAssignee(rest, ctx, true);
    if (who) clauses.push(who.clause);
    const proj = findProject(rest, ctx);
    if (proj) clauses.push(proj.clause);
    const statusAlt = statusAlternatives(ctx);
    const st = matchClause(rest, new RegExp(`\\b(?:in|into|under|as)\\s+(?:the\\s+)?(${statusAlt})(?:\\s+(?:column|status|list))?\\b`, "i"));
    if (st) clauses.push(st.clause);
    rest = cut(rest, clauses);
    const title = sentence(
      rest
        .replace(/^(?:called|named|titled|title|that\s+says|saying|to|for|about|:|-|that)\s*/i, "")
        .replace(/\s*(?:,|\band\b|\bwith\b|\bthat\s+is\b|\bit'?s\b)\s*$/i, "")
        .replace(/\s*,\s*/g, ", ")
        .replace(/,\s*$/, ""),
    );
    if (!title) return { kind: "unknown" };
    return {
      kind: "create_task",
      title,
      projectKey: proj?.value ?? null,
      assignee: who?.value ?? null,
      priority: pri?.value ?? adjectivePriority,
      type,
      due: due?.value ?? null,
      status: st ? canonicalStatus(st.m[1]!, ctx) : null,
    };
  }

  // Search: "search for checkout", "find tasks about invoices".
  m = text.match(/^(?:search|find|look\s+up|look\s+for)\s+(?:for\s+)?(?:tasks?\s+|tickets?\s+)?(?:about\s+|called\s+|named\s+|with\s+)?(.+)$/i);
  if (m && !findTaskRef(m[1]!, ctx)) return { kind: "search", query: squash(m[1]!) };

  // Commands about one task.
  const ref = findTaskRef(text, ctx);
  if (ref) {
    const around = text.slice(0, ref.start) + " REF " + text.slice(ref.end);
    const aLower = around.toLowerCase();

    m = around.match(/\b(?:add\s+(?:a\s+)?)?(?:comment|note|reply)\s+(?:on|to)?\s*REF\s*[:,]?\s*(?:saying|that\s+says|with)?\s*(.+)$/i) ?? around.match(/\b(?:add\s+(?:a\s+)?)?(?:comment|note)\s+(?:saying|that\s+says)?\s*(.+?)\s+(?:on|to)\s+REF\s*$/i);
    if (m && squash(m[1]!) && !/^REF$/.test(squash(m[1]!))) return { kind: "comment", ref: ref.value, text: sentence(m[1]!.replace(/\bREF\b/, ref.value)) };

    if (/\b(?:start|begin)\s+(?:a\s+|the\s+|my\s+)?(?:timer|tracking|time\s+tracking|clock)\b|\btrack\s+(?:my\s+)?time\b|\bstart\s+tracking\b/.test(aLower) && !new RegExp(DURATION_PATTERN, "i").test(aLower)) return { kind: "start_timer", ref: ref.value };

    // Log time: "log 2 hours on ENG-12", "I spent an hour and a half on ENG-12 yesterday".
    m = around.match(new RegExp(`\\b(?:log|add|record|track|spent|put\\s+in|worked)\\s+(${DURATION_PATTERN})\\s+(?:on|to|for|working\\s+on|of\\s+work\\s+on)\\s+REF(?:\\s+(${DATE_PATTERN}|yesterday))?`, "i"));
    if (m) {
      const minutes = parseDuration(m[1]!);
      const day = m[2] ? (m[2].toLowerCase() === "yesterday" ? plusDays(ctx.today, -1) : parseSpokenDate(m[2], ctx.today)) : ctx.today;
      if (minutes && day) return { kind: "log_time", ref: ref.value, minutes, date: day };
    }

    // Watching.
    if (/^(?:watch|follow|subscribe\s+to|keep\s+me\s+(?:posted|updated)\s+on)\s+REF\b/i.test(around.trim())) return { kind: "watch", ref: ref.value, on: true };
    if (/^(?:unwatch|unfollow|stop\s+(?:watching|following)|unsubscribe\s+from)\s+REF\b/i.test(around.trim())) return { kind: "watch", ref: ref.value, on: false };

    // Tags: "tag ENG-12 as backend", "add the security tag to ENG-12", "remove the urgent tag from ENG-12".
    m = around.match(/\b(?:tag|label)\s+REF\s+(?:as|with)\s+(?:the\s+|a\s+)?(.+?)(?:\s+(?:tag|label))?$/i) ?? around.match(/\badd\s+(?:the\s+|a\s+)?(.+?)\s+(?:tag|label)\s+(?:to|on)\s+REF\b/i);
    if (m) return { kind: "tag", ref: ref.value, tag: squash(m[1]!), on: true };
    m = around.match(/\bremove\s+(?:the\s+)?(.+?)\s+(?:tag|label)\s+from\s+REF\b/i);
    if (m) return { kind: "tag", ref: ref.value, tag: squash(m[1]!), on: false };

    // Checklist items and subtasks.
    m = around.match(/\badd\s+(?:a\s+)?(?:checklist\s+item|to-?do\s+item|check\s*item)\s+(?:to|on|for)\s+REF\s*[:,]?\s*(?:called|saying|to)?\s*(.+)$/i) ?? around.match(/\badd\s+(.+?)\s+to\s+(?:the\s+)?checklist\s+(?:of|on|for)\s+REF\s*$/i);
    if (m) return { kind: "checklist", ref: ref.value, text: sentence(m[1]!) };
    m = around.match(/\b(?:add|create|make)\s+(?:a\s+)?(?:new\s+)?sub-?task\s+(?:to|on|under|for)\s+REF\s*[:,]?\s*(?:called|named|titled|to)?\s*(.+)$/i) ?? around.match(/\b(?:add|create)\s+(?:a\s+)?sub-?task\s+(?:called|named|to)\s+(.+?)\s+(?:to|on|under|for)\s+REF\s*$/i);
    if (m) return { kind: "subtask", ref: ref.value, title: sentence(m[1]!) };

    m = around.match(/\brename\s+REF\s+(?:to|as)\s+(.+)$/i) ?? around.match(/\b(?:change|set)\s+(?:the\s+)?title\s+(?:of\s+)?REF\s+to\s+(.+)$/i);
    if (m) return { kind: "update_task", ref: ref.value, title: sentence(m[1]!) };

    const upd: Extract<VoiceIntent, { kind: "update_task" }> = { kind: "update_task", ref: ref.value };
    const statusAlt = statusAlternatives(ctx);
    const st =
      around.match(new RegExp(`\\b(?:move|put|drag|send|change|set|switch|bump)\\b.*?\\b(?:to|into|in)\\s+(?:the\\s+)?(${statusAlt})(?:\\s+(?:column|status))?\\b`, "i")) ??
      around.match(new RegExp(`\\b(?:mark|set|flag)\\b.*?\\b(?:as\\s+)?(${statusAlt})\\b`, "i")) ??
      around.match(new RegExp(`\\bREF\\s+(?:is\\s+)?(?:to\\s+)?(${statusAlt})$`, "i"));
    if (st) upd.status = canonicalStatus(st[1]!, ctx);
    else if (/^(?:close|finish|complete|resolve|ship)\s+REF\b/i.test(around.trim())) upd.status = "done";
    else if (/^(?:reopen|re-open)\s+REF\b/i.test(around.trim())) upd.status = "to do";
    else if (/^start\s+(?:working\s+on\s+)?REF\b/i.test(around.trim())) upd.status = "in progress";
    if (/\bunassign\b|\bremove\s+(?:the\s+)?assignee\b|\bassign\s+(?:it\s+)?to\s+no\s*one\b/.test(aLower)) upd.assignee = null;
    else {
      const who = findAssignee(around, ctx, false);
      if (who) upd.assignee = who.value;
    }
    const pri = findPriority(around);
    if (pri) upd.priority = pri.value;
    const due =
      findDue(around, ctx.today) ??
      (() => {
        const r = matchClause(around, new RegExp(`\\b(?:move|push|change|set|reschedule|postpone)\\b.*?(?:due\\s+date\\s+)?(?:to|until|for)\\s+(${DATE_PATTERN})\\b`, "i"));
        const v = r ? parseSpokenDate(r.m[1]!, ctx.today) : null;
        return v ? { value: v } : null;
      })();
    if (due) upd.due = due.value;
    if (/\b(?:remove|clear|no)\s+(?:the\s+)?due\s+date\b/.test(aLower)) upd.due = null;
    // Story points: "ENG-12 is 5 points", "give ENG-12 3 story points", "set the points of ENG-12 to 8".
    const pts = around.match(/\bREF\s+(?:to|is|at|as|=)\s+(\d{1,3})\s+(?:story\s+)?points?\b/i) ?? around.match(/\b(?:give|set)\s+REF\s+(?:to\s+)?(\d{1,3})\s+(?:story\s+)?points?\b/i) ?? around.match(/\b(?:story\s+)?points?\s+(?:of|for|on)\s+REF\s+(?:to|is|at)\s+(\d{1,3})\b/i);
    if (pts) upd.points = Number(pts[1]);
    // Estimates: "estimate ENG-12 at 4 hours", "ENG-12 will take 2 days".
    const est = around.match(/\bestimate\s+REF\s+(?:at|to|as)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|days?)\b/i) ?? around.match(/\bREF\s+(?:will\s+take|takes|should\s+take)\s+(?:about\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|days?)\b/i);
    if (est) upd.estimate = Number(est[1]) * (/^d/i.test(est[2]!) ? 8 : 1);
    // Sprint planning: "add ENG-12 to the current sprint", "take ENG-12 out of the sprint".
    const sp = around.match(/\b(?:add|move|put|pull|bring)\s+REF\s+(?:to|into|in)\s+(?:the\s+)?(current|this|active|next|upcoming)\s+sprint\b/i);
    if (sp) upd.sprint = /^(?:next|upcoming)$/i.test(sp[1]!) ? "next" : "current";
    if (/\b(?:remove|take|pull|drop)\s+REF\s+(?:from|out\s+of)\s+(?:the\s+)?(?:current\s+|this\s+)?sprint\b/i.test(around)) upd.sprint = "backlog";
    if (Object.keys(upd).length > 2) return upd;

    if (NAV_VERB.test(text) || /^REF$/.test(around.trim())) return { kind: "navigate", page: "task", ref: ref.value };
    return { kind: "unknown" };
  }

  // Navigation: "open inbox", "go to the engineering timeline", "show the calendar", or just "inbox".
  const nav = text.match(NAV_VERB);
  const navIntent = parseNavigation(nav ? text.slice(nav[0].length) : text, ctx);
  if (navIntent) return navIntent;

  return { kind: "unknown" };
}

/** Example sentences for the help card and the empty state. */
export const VOICE_EXAMPLES = [
  "Create a bug called login fails on Safari, assign it to Sam, high priority, due Friday",
  "Add a task to update the pricing page in Marketing, due next week",
  "Move ENG-12 to done",
  "Assign ENG-19 to me and make it urgent",
  "Comment on ENG-12: the fix is ready for review",
  "Start the timer on ENG-12",
  "Create a project called Mobile app using the scrum template",
  "Create a workspace called Acme Studio",
  "Write a doc called Q1 launch plan",
  "Open the engineering timeline",
  "Go to inbox",
  "Search for invoices",
  "What's assigned to me?",
  "What's overdue?",
  "What's due this week?",
  "What's in review?",
  "What's the status of ENG-12?",
  "Who's overloaded this week?",
  "How's the sprint going?",
  "Give me a summary",
  "Log 2 hours on ENG-12",
  "Tag ENG-12 as backend",
  "Add a subtask to ENG-12 called write tests",
  "Add a checklist item to ENG-12: update the docs",
  "Set ENG-12 to 5 points",
  "Add ENG-12 to the current sprint",
  "Watch ENG-12",
  "Mark all notifications as read",
  "Start the next sprint",
  "I'm off next Friday",
];
