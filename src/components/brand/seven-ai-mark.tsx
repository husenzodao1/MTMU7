import { cn } from "@/lib/utils/cn";

/**
 * 7AI's mark: "7" and "A" share one curved stroke (the seven's stroke is the
 * A's left leg), and the I carries the AI spark, a four-pointed star with
 * curved sides. No box behind it: the strokes take the colour of the text
 * around them and the spark the interface's gold, so it sits in a header, a
 * tab bar or a page heading alike, in light and dark.
 */
export function SevenAiMark({ className, strokeWidth = 2.1, title }: { className?: string; strokeWidth?: number; title?: string }) {
  return (
    <svg
      viewBox="0 0 30 24"
      className={cn("ai-mark h-5 w-auto shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {/* 7, running on into the A's left leg */}
      <path d="M3 5H12.5Q10.6 12 6.8 20" />
      {/* the A's right leg and its bar */}
      <path d="M12.5 5Q14.4 12 18.2 20" />
      <path d="M9.7 14.4H15.3" />
      {/* the I */}
      <path d="M24 11.2V20" />
      {/* the spark over the I */}
      <path
        className="ai-mark-spark"
        d="M24 1.6C24.4 4.1 24.9 4.7 27.5 5.1C24.9 5.5 24.4 6.1 24 8.6C23.6 6.1 23.1 5.5 20.5 5.1C23.1 4.7 23.6 4.1 24 1.6Z"
        stroke="none"
      />
    </svg>
  );
}
