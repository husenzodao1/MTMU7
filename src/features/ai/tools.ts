import "server-only";
import { searchEverythingAction, type EverythingSection } from "@/features/search/actions";
import type { GeminiTool } from "@/lib/ai/gemini";
import type { GeminiCall } from "@/lib/ai/stream";

/**
 * What 7AI may look up for the person: the same search as the portal's own
 * search box (features/search/actions.ts), asked as the signed-in person, so
 * row level security and their permissions decide every row. Read only:
 * there is no tool that changes anything. Contacts are what the site itself
 * would show them, a WhatsApp link only where the site would offer one.
 */

export const AI_TOOLS: GeminiTool[] = [
  {
    name: "search_school",
    description:
      "Searches the school portal as the signed-in person sees it: the library (books, textbooks), people and their contact links, " +
      "teachers and staff, classes, news, announcements, events, homework and documents, and the portal's own sections. " +
      "Use it when the person asks to find a book, a person, a contact, a page or something published at school. " +
      "Search with a short name or title (2 to 60 characters), not a whole sentence. Returns only what this person may already see on the site.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "A name, title or a few key words, e.g. \"Алгебра 8\" or \"Каримов\"." },
      },
      required: ["query"],
    },
  },
];

const KIND_LABEL: Record<string, string> = {
  pages: "portal section",
  people: "person",
  students: "student",
  staff: "staff member",
  users: "account",
  classes: "class",
  announcements: "announcement",
  news: "news",
  events: "event",
  homework: "homework",
  library: "library book",
  documents: "document",
};

function compact(sections: EverythingSection[]) {
  return sections.map((section) => ({
    kind: KIND_LABEL[section.kind] ?? section.kind,
    results: section.hits.map((hit) => ({
      title: hit.title,
      ...(hit.detail ? { detail: hit.detail } : {}),
      // A path on the portal; the answer links to it as [title](/path).
      link: hit.href,
      // Only where the site itself offers the chat; where the school decides first, it says so.
      ...(hit.whatsapp && !hit.askFirst ? { whatsapp: hit.whatsapp } : {}),
      ...(hit.askFirst ? { contact: "only through the school: the person can ask on their profile page" } : {}),
    })),
  }));
}

export async function runAiTool(call: GeminiCall): Promise<Record<string, unknown>> {
  if (call.name !== "search_school") return { error: `There is no tool called ${call.name}.` };
  const raw = typeof call.args.query === "string" ? call.args.query : "";
  const query = raw.replace(/\s+/g, " ").trim().slice(0, 60);
  if (query.length < 2) return { error: "Search with at least two letters." };
  const result = await searchEverythingAction(query);
  if (!result.ok) return { error: "The search is not available to this person." };
  const sections = compact(result.data ?? []);
  if (sections.length === 0) return { query, found: 0, note: "Nothing on the portal matches. Suggest other words, or the portal's search box." };
  return { query, found: sections.reduce((n, s) => n + s.results.length, 0), sections };
}
