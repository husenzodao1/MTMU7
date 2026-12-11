/**
 * Marks turned into what 7AI needs to talk about them: an average on the
 * school's scale per subject, the latest marks, which way they are heading,
 * and the strongest and weakest subjects. The averaging is the grades page's
 * own (non-final marks, weighted by assessment type), so 7AI never quotes a
 * number the student cannot find on that page.
 */
import { MARK_SCALE, onScale } from "../marks.ts";

export interface MarkRow {
  subject: string;
  score: number;
  maxScore: number;
  weight: number;
  isFinal: boolean;
  /** The assessment's name, e.g. "Quarter 1", for final marks. */
  kind: string;
  /** YYYY-MM-DD */
  date: string;
}

export interface SubjectSummary {
  subject: string;
  /** Weighted average out of ten, one decimal; null with no ordinary marks. */
  average: number | null;
  count: number;
  /** The last five ordinary marks, oldest first, out of ten. */
  recent: number[];
  trend: "up" | "down" | "steady" | null;
  finals: { kind: string; mark: number }[];
}

export interface StudentSummary {
  subjects: SubjectSummary[];
  overall: number | null;
  strongest: string[];
  weakest: string[];
  totalMarks: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function summarizeMarks(rows: MarkRow[]): StudentSummary {
  const bySubject = new Map<string, MarkRow[]>();
  for (const row of rows) {
    if (!(row.maxScore > 0) || !Number.isFinite(row.score)) continue;
    const list = bySubject.get(row.subject) ?? [];
    list.push(row);
    bySubject.set(row.subject, list);
  }

  const subjects: SubjectSummary[] = [];
  for (const [subject, list] of bySubject) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const regular = list.filter((r) => !r.isFinal);
    const finals = list.filter((r) => r.isFinal).map((r) => ({ kind: r.kind, mark: round1(onScale(r.score, r.maxScore)) }));
    const weightSum = regular.reduce((sum, r) => sum + r.weight, 0);
    const average =
      weightSum > 0 ? round1((regular.reduce((sum, r) => sum + (r.score / r.maxScore) * r.weight, 0) / weightSum) * MARK_SCALE) : null;
    const marks = regular.map((r) => onScale(r.score, r.maxScore));
    subjects.push({
      subject,
      average,
      count: regular.length,
      recent: marks.slice(-5).map(round1),
      trend: trendOf(marks),
      finals,
    });
  }
  subjects.sort((a, b) => a.subject.localeCompare(b.subject));

  const ranked = subjects.filter((s) => s.average !== null).sort((a, b) => b.average! - a.average!);
  const overall = ranked.length > 0 ? round1(ranked.reduce((sum, s) => sum + s.average!, 0) / ranked.length) : null;
  const take = Math.min(3, Math.floor(ranked.length / 2));
  return {
    subjects,
    overall,
    strongest: ranked.slice(0, take).map((s) => s.subject),
    weakest: ranked.slice(ranked.length - take).reverse().map((s) => s.subject),
    totalMarks: rows.length,
  };
}

/** Up or down when the later half of the marks averages half a mark apart from the earlier. */
export function trendOf(marks: number[]): SubjectSummary["trend"] {
  if (marks.length < 4) return null;
  const half = Math.floor(marks.length / 2);
  const mean = (list: number[]) => list.reduce((s, n) => s + n, 0) / list.length;
  const diff = mean(marks.slice(-half)) - mean(marks.slice(0, half));
  return diff >= 0.5 ? "up" : diff <= -0.5 ? "down" : "steady";
}

/** One student's marks as the data block the model reads. */
export function studentBlock(label: string, summary: StudentSummary): string {
  const lines = [`## ${label}`];
  if (summary.subjects.length === 0) {
    lines.push("No marks recorded yet this school year.");
    return lines.join("\n");
  }
  lines.push(`Overall average (mean of subject averages, out of ${MARK_SCALE}): ${summary.overall ?? "n/a"}`);
  if (summary.strongest.length) lines.push(`Strongest: ${summary.strongest.join(", ")}`);
  if (summary.weakest.length) lines.push(`Weakest: ${summary.weakest.join(", ")}`);
  lines.push("", "| Subject | Average /10 | Marks | Latest marks (oldest→newest) | Trend | Term/final marks |", "|---|---|---|---|---|---|");
  for (const s of summary.subjects) {
    const finals = s.finals.map((f) => `${f.kind}: ${f.mark}`).join("; ") || "—";
    lines.push(
      `| ${cell(s.subject)} | ${s.average ?? "—"} | ${s.count} | ${s.recent.join(", ") || "—"} | ${s.trend ?? "—"} | ${cell(finals)} |`,
    );
  }
  return lines.join("\n");
}

export interface ClassMarkRow {
  group: string;
  student: string;
  score: number;
  maxScore: number;
  weight: number;
  isFinal: boolean;
}

/** A teacher's own classes: each class-subject's average and who is furthest behind or ahead. */
export function teacherBlock(rows: ClassMarkRow[]): string {
  const groups = new Map<string, Map<string, { sum: number; weight: number; count: number }>>();
  for (const r of rows) {
    if (r.isFinal || !(r.maxScore > 0) || !(r.weight > 0)) continue;
    const students = groups.get(r.group) ?? new Map();
    const s = students.get(r.student) ?? { sum: 0, weight: 0, count: 0 };
    s.sum += (r.score / r.maxScore) * r.weight;
    s.weight += r.weight;
    s.count += 1;
    students.set(r.student, s);
    groups.set(r.group, students);
  }
  if (groups.size === 0) return "## Your classes\nNo marks recorded yet this school year in the classes you teach.";
  const lines = ["## Your classes", "| Class — subject | Class average /10 | Students with marks | Marks | Lowest averages | Highest averages |", "|---|---|---|---|---|---|"];
  for (const [group, students] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const averages = [...students].map(([name, s]) => ({ name, avg: round1((s.sum / s.weight) * MARK_SCALE), count: s.count }));
    averages.sort((a, b) => a.avg - b.avg);
    const classAvg = round1(averages.reduce((sum, a) => sum + a.avg, 0) / averages.length);
    const marks = averages.reduce((sum, a) => sum + a.count, 0);
    const n = Math.min(3, Math.floor(averages.length / 2));
    const low = averages.slice(0, n).map((a) => `${a.name} ${a.avg}`).join(", ") || "—";
    const high = averages.slice(averages.length - n).reverse().map((a) => `${a.name} ${a.avg}`).join(", ") || "—";
    lines.push(`| ${cell(group)} | ${classAvg} | ${averages.length} | ${marks} | ${cell(low)} | ${cell(high)} |`);
  }
  return lines.join("\n");
}

/** "Mehrovar Nosirzoda" → "Mehrovar N.": enough for a teacher, no more. */
export function shortName(first: string, last: string): string {
  const initial = last.trim().charAt(0);
  return initial ? `${first.trim()} ${initial}.` : first.trim();
}

function cell(text: string): string {
  return text.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
}
