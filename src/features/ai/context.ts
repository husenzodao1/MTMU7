import "server-only";
import { hasRole, type Access } from "@/lib/auth/access";
import { getCurrentAcademicYear, getMyChildren, getMyStaffId } from "@/features/academic/queries";
import { resolveStudentContext } from "@/features/academic/student-context";
import { shortName, studentBlock, summarizeMarks, teacherBlock, type ClassMarkRow, type MarkRow } from "@/lib/ai/grade-summary";
import type { AiViewer } from "@/lib/ai/prompt";
import { pickName, type Locale } from "@/lib/i18n/text";
import { createClient } from "@/lib/supabase/server";

/**
 * The marks 7AI may talk about, for whoever is asking — and only theirs.
 *
 * Every query names its rows explicitly: the student's own id, the
 * guardian's own linked children (my_children), the class-subjects this
 * teacher teaches. Row level security would allow more to someone who may
 * view the whole school's grades, and the chat must not become a way to read
 * another pupil's marks by asking for them. Nothing here writes.
 */

const MAX_CHILDREN = 4;
const MAX_CLASS_SUBJECTS = 24;
const MAX_ROWS = 4000;

export interface AiContext {
  viewer: AiViewer;
  data: string;
}

export async function loadAiContext(access: Access, locale: Locale): Promise<AiContext> {
  try {
    if (hasRole(access, "student")) {
      const block = await studentMarks(access, locale, null);
      if (block) return { viewer: "student", data: block };
    }
    if (hasRole(access, "parent")) {
      const children = (await getMyChildren()).slice(0, MAX_CHILDREN);
      if (children.length > 0) {
        const blocks = await Promise.all(children.map((child) => studentMarks(access, locale, child.id)));
        return { viewer: "parent", data: blocks.filter(Boolean).join("\n\n") };
      }
    }
    const teaching = await teacherMarks(access, locale);
    if (teaching !== null) return { viewer: "teacher", data: teaching };
  } catch (error) {
    console.error("[7ai] marks unavailable", { message: error instanceof Error ? error.message : String(error) });
  }
  return { viewer: hasRole(access, "student") ? "student" : hasRole(access, "parent") ? "parent" : "staff", data: "" };
}

async function studentMarks(access: Access, locale: Locale, childId: string | null): Promise<string | null> {
  const context = await resolveStudentContext(access, childId ? { child: childId } : {});
  if (!context) return null;
  // A guardian's child must be one of their own; resolveStudentContext checks
  // that against my_children, and this makes sure it answered for that child.
  if (childId && context.studentId !== childId) return null;

  const supabase = await createClient();
  const label = [`${context.firstName} ${context.lastName}`, context.className ? `class ${context.className}` : null]
    .filter(Boolean)
    .join(", ");
  if (!context.academicYearId) return studentBlock(label, summarizeMarks([]));

  const { data: terms } = await supabase
    .from("academic_terms")
    .select("id, name, start_date, end_date")
    .eq("academic_year_id", context.academicYearId)
    .order("start_date");
  const termIds = (terms ?? []).map((term) => term.id);

  let query = supabase
    .from("grades")
    .select("score, max_score, grade_date, academic_term_id, class_subjects!inner(class_id, subjects!inner(name_tg, name_ru, name_en)), assessment_types!inner(name_tg, name_ru, name_en, is_final, weight)")
    .eq("student_id", context.studentId)
    .order("grade_date", { ascending: true })
    .limit(MAX_ROWS);
  if (termIds.length > 0) query = query.in("academic_term_id", termIds);
  else if (context.classId) query = query.eq("class_subjects.class_id", context.classId);
  else return studentBlock(label, summarizeMarks([]));
  const { data: grades, error } = await query;
  if (error) throw new Error(`grades: ${error.message}`);

  const rows: MarkRow[] = (grades ?? []).map((g) => ({
    subject: pickName(g.class_subjects.subjects, locale),
    score: Number(g.score),
    maxScore: Number(g.max_score),
    weight: Number(g.assessment_types.weight),
    isFinal: g.assessment_types.is_final,
    kind: pickName(g.assessment_types, locale),
    date: g.grade_date,
  }));
  const today = new Date().toISOString().slice(0, 10);
  const current = (terms ?? []).find((term) => term.start_date <= today && term.end_date >= today);
  const termLine = current ? `\nCurrent term: ${current.name} (${current.start_date} – ${current.end_date}). Marks cover the whole school year so far.` : "";
  return studentBlock(label, summarizeMarks(rows)) + termLine;
}

/** A teacher's own class-subjects this year, or null for someone who teaches none. */
async function teacherMarks(access: Access, locale: Locale): Promise<string | null> {
  if (!access.school) return null;
  const staffId = await getMyStaffId(access.userId);
  if (!staffId) return null;
  const year = await getCurrentAcademicYear(access.school.id);
  if (!year) return null;

  const supabase = await createClient();
  const { data: taught, error } = await supabase
    .from("class_subjects")
    .select("id, classes!inner(name, academic_year_id), subjects!inner(name_tg, name_ru, name_en)")
    .eq("teacher_id", staffId)
    .eq("is_active", true)
    .eq("classes.academic_year_id", year.id)
    .limit(MAX_CLASS_SUBJECTS);
  if (error) throw new Error(`class_subjects: ${error.message}`);
  if (!taught || taught.length === 0) return null;

  const labels = new Map(taught.map((cs) => [cs.id, `${cs.classes.name} — ${pickName(cs.subjects, locale)}`]));
  const { data: grades, error: gradesError } = await supabase
    .from("grades")
    .select("class_subject_id, score, max_score, students!inner(first_name, last_name), assessment_types!inner(is_final, weight)")
    .in("class_subject_id", [...labels.keys()])
    .limit(MAX_ROWS);
  if (gradesError) throw new Error(`grades: ${gradesError.message}`);

  const rows: ClassMarkRow[] = (grades ?? []).map((g) => ({
    group: labels.get(g.class_subject_id) ?? "",
    student: shortName(g.students.first_name, g.students.last_name),
    score: Number(g.score),
    maxScore: Number(g.max_score),
    weight: Number(g.assessment_types.weight),
    isFinal: g.assessment_types.is_final,
  }));
  return teacherBlock(rows);
}
