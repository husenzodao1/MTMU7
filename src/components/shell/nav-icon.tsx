import {
  Search,
  Archive,
  Bell, BookOpen, BookOpenCheck, CalendarClock, CalendarDays, CalendarRange, ClipboardCheck, ClipboardList, Contact,
  FileBarChart, FileText, FolderOpen, GraduationCap, Image, Landmark, LayoutDashboard, LineChart, Megaphone, MessageSquare,
  MessageSquareWarning, Newspaper, NotebookPen, Presentation, Radio, ScrollText, Settings, ShieldCheck, SquareStack,
  Ticket, UserCheck, UserCog, UserRound, Users, UsersRound, Globe, Activity, School, Building2, BookMarked, Headset, Sparkles,
  type LucideIcon,
} from "lucide-react";
import { SevenAiMark } from "@/components/brand/seven-ai-mark";
import type { IconName } from "@/components/shell/navigation";

const ICONS: Record<IconName, LucideIcon> = {
  dashboard: LayoutDashboard,
  archive: Archive,
  search: Search,
  teach: Presentation,
  schedule: CalendarDays,
  grades: GraduationCap,
  attendance: ClipboardCheck,
  homework: NotebookPen,
  children: UsersRound,
  library: BookOpen,
  news: Newspaper,
  announcements: Megaphone,
  events: CalendarRange,
  documents: FolderOpen,
  messages: MessageSquare,
  notifications: Bell,
  admin: ShieldCheck,
  contacts: Contact,
  students: GraduationCap,
  staff: UserCog,
  guardians: UsersRound,
  users: Users,
  approvals: UserCheck,
  invitations: Ticket,
  years: CalendarClock,
  classes: School,
  subjects: BookMarked,
  gradebook: BookOpenCheck,
  timetable: ClipboardList,
  media: Image,
  website: Globe,
  broadcasts: Radio,
  moderation: MessageSquareWarning,
  support: Headset,
  ai: Sparkles,
  school: Landmark,
  roles: ShieldCheck,
  modules: SquareStack,
  platform: Building2,
  reports: FileBarChart,
  analytics: LineChart,
  audit: ScrollText,
  settings: Settings,
  profile: UserRound,
  status: Activity,
};

export function NavIcon({ name, className }: { name: IconName; className?: string }) {
  // 7AI has a mark of its own, as wide as a word; it takes the icon's height.
  if (name === "ai") return <SevenAiMark className={(className ?? "size-[18px] shrink-0").replace(/\bsize-/g, "h-")} strokeWidth={1.9} />;
  const Icon = ICONS[name] ?? FileText;
  return <Icon className={className ?? "size-[18px] shrink-0"} strokeWidth={1.75} aria-hidden />;
}
