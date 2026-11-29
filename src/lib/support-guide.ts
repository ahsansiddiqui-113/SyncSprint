import { SLIDES } from "@/components/tour/tour-slides";

/**
 * Matches a support question to parts of the How-it-works guide.
 * Pure and dependency-free, so the chat (suggestions while typing) and the server (automatic first reply) share it.
 */

type GuideSlide = (typeof SLIDES)[number];

const STOP = new Set([
  "the", "a", "an", "to", "of", "in", "on", "for", "and", "or", "is", "it", "my", "i", "how", "do", "does", "can", "what", "where", "with",
  "this", "that", "me", "we", "be", "are", "you", "your", "our", "there", "any", "way", "want", "need", "please", "help", "hi", "hello",
  "bug", "idea", "question", "thanks", "get", "use", "make", "add", "set", "see", "find", "why", "when", "not", "dont", "cant", "will",
]);

/** Customer words → words the guide actually uses. */
const SYNONYMS: Record<string, string[]> = {
  teammate: ["invite", "members", "team"], teammates: ["invite", "members", "team"], tematte: ["invite", "members"], temmate: ["invite", "members"],
  colleague: ["invite", "members"], colleagues: ["invite", "members"], coworker: ["invite", "members"], people: ["invite", "members"],
  user: ["members", "invite"], users: ["members", "invite"], person: ["members", "invite"], employee: ["invite", "members"], staff: ["members", "invite"],
  client: ["guest", "guests"], clients: ["guest", "guests"], customer: ["guest"], external: ["guest"],
  pay: ["billing", "plan"], payment: ["billing", "plan"], invoice: ["billing"], invoices: ["billing"], price: ["billing", "plan"], pricing: ["billing", "plan"],
  upgrade: ["billing", "plan"], downgrade: ["billing", "plan"], credit: ["billing"], subscription: ["billing", "plan"], cancel: ["billing", "plan"], seats: ["billing", "members"],
  password: ["account", "security"], login: ["sign", "account"], signin: ["sign"], authenticator: ["two-step", "twofa"], "2fa": ["two-step"], otp: ["two-step"],
  sso: ["sso", "sign"], microsoft: ["sign"], google: ["sign"],
  ticket: ["task"], tickets: ["tasks"], issue: ["task"], issues: ["tasks"], card: ["task", "board"], cards: ["task", "board"],
  kanban: ["board"], column: ["board", "column"], columns: ["board", "column"], status: ["board", "column"],
  deadline: ["due", "calendar"], deadlines: ["due", "calendar"], schedule: ["calendar", "timeline"], gantt: ["timeline"], roadmap: ["timeline"],
  report: ["dashboard"], reports: ["dashboard"], chart: ["dashboard"], velocity: ["sprints", "dashboard"], burndown: ["sprints", "dashboard"],
  capacity: ["workload", "sprints"], overloaded: ["workload"], hours: ["time", "workload"], timer: ["time"], timesheet: ["time"],
  notify: ["notifications"], alerts: ["notifications"], emails: ["notifications", "email"], whatsapp: ["notifications"],
  slack: ["integrations"], github: ["development", "integrations"], gitlab: ["development"], teams: ["integrations"], webhook: ["integrations"],
  template: ["template"], templates: ["template"], rule: ["automations"], rules: ["automations"], automate: ["automations"], automatic: ["automations"],
  wiki: ["docs"], document: ["docs"], documents: ["docs"], notes: ["docs"], okr: ["goals"], okrs: ["goals"], objective: ["goals"],
  link: ["share"], public: ["share"], export: ["share"], form: ["forms"], intake: ["forms"],
  project: ["project", "spaces"], projects: ["project", "spaces"], workspace: ["workspace"], company: ["workspace"],
  search: ["search"], shortcut: ["search", "ctrl"], filter: ["filters"], swimlane: ["swimlanes"], wip: ["wip"],
  subtask: ["subtasks"], checklist: ["subtasks"], mention: ["mentions", "comments"], comment: ["comments"], reminder: ["remind"], remind: ["remind"],
  role: ["members", "security"], roles: ["members", "security"], permission: ["members", "security"], permissions: ["members", "security"], admin: ["members"],
};

export const guideWords = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/).filter((w) => w.length > 1 && !STOP.has(w));

const INDEX = SLIDES.map((s) => ({
  s,
  title: new Set(guideWords(`${s.title} ${s.id}`)),
  bag: new Set(guideWords(`${s.title} ${s.id} ${s.body} ${s.where.join(" ")} ${s.chapter.title}`)),
}));

/** Best guide sections for a question, strongest first (empty when nothing fits well). */
export function matchGuide(text: string, limit = 3): GuideSlide[] {
  if (text.trim().length < 6) return [];
  const raw = guideWords(text).filter((w) => w.length > 2 || w === "2fa");
  const q = [...new Set(raw.flatMap((w) => [w, ...(SYNONYMS[w] ?? [])]))];
  if (q.length === 0) return [];
  return INDEX.map(({ s, title, bag }) => {
    let score = 0;
    for (const w of q) {
      if (title.has(w)) score += 3;
      else if (bag.has(w)) score += 2;
      else if (w.length >= 5 && [...bag].some((b) => b.length >= 5 && b.startsWith(w.slice(0, 5)))) score += 1;
    }
    return { s, score };
  })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score)
    // Only sections nearly as relevant as the best one; weak extras just add noise.
    .filter((x, _, all) => x.score >= all[0]!.score * 0.6)
    .slice(0, limit)
    .map((x) => x.s);
}

/** "Sidebar → Workspace → Members" */
export const wherePath = (s: GuideSlide) => s.where.join(" → ");

/** First sentence of a slide, for short answers. */
export const firstSentence = (text: string) => {
  const m = text.match(/^.+?[.!?](\s|$)/);
  return (m ? m[0] : text).trim();
};
