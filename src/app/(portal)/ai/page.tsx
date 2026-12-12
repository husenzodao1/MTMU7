import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AiChat } from "@/features/ai/chat";
import { displayName, hasRole } from "@/lib/auth/access";
import { requireAccess } from "@/lib/auth/guards";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("ai") };
}

/** 7AI, the school's study assistant: the chat itself is drawn on the device (features/ai/chat.tsx). */
export default async function AiPage() {
  const access = await requireAccess();
  const t = await getTranslations("portal.ai");
  const kind = hasRole(access, "student")
    ? "student"
    : hasRole(access, "parent")
      ? "parent"
      : access.permissions.has("grades.enter")
        ? "teacher"
        : "staff";
  const suggestions = t.raw(`suggestions.${kind}`) as string[];

  return (
    <AiChat
      userId={access.userId}
      firstName={access.firstName}
      fullName={displayName(access)}
      suggestions={Array.isArray(suggestions) ? suggestions : []}
    />
  );
}
