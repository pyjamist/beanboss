import type { ReactNode } from "react";

export interface IconProps {
  className?: string;
}

function createIcon(children: ReactNode) {
  return function Icon({ className = "h-4 w-4" }: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={className}
      >
        {children}
      </svg>
    );
  };
}

export const PlusIcon = createIcon(
  <>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </>,
);

export const XIcon = createIcon(
  <>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </>,
);

export const AlertIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v4" />
    <path d="M12 16h.01" />
  </>,
);

export const PencilIcon = createIcon(
  <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />,
);

export const TrashIcon = createIcon(
  <>
    <path d="M3 6h18" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <path d="M10 11v6" />
    <path d="M14 11v6" />
  </>,
);

export const CheckIcon = createIcon(<path d="M20 6 9 17l-5-5" />);

export const TagIcon = createIcon(
  <>
    <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
  </>,
);

export const PlayIcon = createIcon(<path d="m7 4 13 8-13 8Z" />);

export const RotateCcwIcon = createIcon(
  <>
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </>,
);

export const CalendarIcon = createIcon(
  <>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4" />
    <path d="M8 2v4" />
    <path d="M3 10h18" />
  </>,
);

export const ClockIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </>,
);

export const FolderIcon = createIcon(
  <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />,
);

export const ActivityIcon = createIcon(<path d="M22 12h-4l-3 9L9 3l-3 9H2" />);

export const LayoutDashboardIcon = createIcon(
  <>
    <rect width="7" height="9" x="3" y="3" rx="1" />
    <rect width="7" height="5" x="14" y="3" rx="1" />
    <rect width="7" height="9" x="14" y="12" rx="1" />
    <rect width="7" height="5" x="3" y="16" rx="1" />
  </>,
);

export const ListTodoIcon = createIcon(
  <>
    <rect x="3" y="5" width="6" height="6" rx="1" />
    <path d="m3 17 2 2 4-4" />
    <path d="M13 6h8" />
    <path d="M13 12h8" />
    <path d="M13 18h8" />
  </>,
);

export const AlertTriangleIcon = createIcon(
  <>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </>,
);

export const ZapIcon = createIcon(
  <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />,
);

export const CircleCheckIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </>,
);

export const InboxIcon = createIcon(
  <>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11" />
  </>,
);

export const ChevronRightIcon = createIcon(<path d="m9 18 6-6-6-6" />);
export const ChevronLeftIcon = createIcon(<path d="m15 18-6-6 6-6" />);
export const ChevronDownIcon = createIcon(<path d="m6 9 6 6 6-6" />);

export const UploadIcon = createIcon(
  <>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="m17 8-5-5-5 5" />
    <path d="M12 3v12" />
  </>
);
export const SunIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </>
);
export const MoonIcon = createIcon(<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />);
export const MonitorIcon = createIcon(
  <>
    <rect width="20" height="14" x="2" y="3" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </>
);
export const DownloadIcon = createIcon(
  <>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="m7 10 5 5 5-5" />
    <path d="M12 15V3" />
  </>
);
export const KanbanIcon = createIcon(
  <>
    <path d="M5 5v14" />
    <path d="M12 5v9" />
    <path d="M19 5v5" />
  </>,
);

export const LinkIcon = createIcon(
  <>
    <path d="M9 17H7A5 5 0 0 1 7 7h2" />
    <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
    <line x1="8" x2="16" y1="12" y2="12" />
  </>,
);

export const TargetIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="10" />
    <circle cx="12" cy="12" r="6" />
    <circle cx="12" cy="12" r="2" />
  </>,
);

export const TeamIcon = createIcon(
  <>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </>,
);

/**
 * The per-workspace role (E39.7 §7): the People row's role-menu trigger.
 * A shield reads as "privilege" next to the Manager/Developer badge it opens,
 * and keeps the icon family's 1.5px stroke language.
 */
export const ShieldIcon = createIcon(
  <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />,
);

/* --- UI Redesign program: command interface + status set (PV 5.4) --- */

export const SearchIcon = createIcon(
  <>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </>
);

export const FilterIcon = createIcon(
  <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3Z" />
);

export const SortIcon = createIcon(
  <>
    <path d="m21 16-4 4-4-4" />
    <path d="M17 20V4" />
    <path d="m3 8 4-4 4 4" />
    <path d="M7 4v16" />
  </>
);

export const MoreHorizontalIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </>
);

export const CommandIcon = createIcon(
  <path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3" />
);

/** Description presence / inline expand toggle. */
export const TextIcon = createIcon(
  <>
    <path d="M4 7h16" />
    <path d="M4 12h10" />
    <path d="M4 17h7" />
  </>
);

/**
 * Status glyphs (PV 5.4): a circle in `currentColor` with a small state
 * mark. Color comes from the consumer (StatusIcon meta), so status hue
 * never leaks into text.
 */
export const StatusTodoIcon = createIcon(<circle cx="12" cy="12" r="9" />);

export const StatusInProgressIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7a5 5 0 1 1-5 5" />
  </>
);

export const StatusPausedIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M10 9.5v5" />
    <path d="M14 9.5v5" />
  </>
);

export const StatusDoneIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="m9 12 2 2 4-4" />
  </>
);

/** Planning group mark: three offset bars (gantt rows). */
export const GanttIcon = createIcon(
  <>
    <path d="M3 5h8" />
    <path d="M7 12h10" />
    <path d="M5 19h12" />
  </>
);

/** Timeline view: gantt bars on a baseline. */
export const TimelineIcon = createIcon(
  <>
    <path d="M3 4v16" />
    <path d="M7 6h10" />
    <path d="M7 12h14" />
    <path d="M7 18h7" />
  </>
);

/** Graph view: ascending line chart with axes. */
export const GraphIcon = createIcon(
  <>
    <path d="M3 3v18h18" />
    <path d="m7 15 4-5 3 3 5-7" />
  </>
);

/** Dependencies view (E22.1): two prerequisite nodes feeding one dependent. */
export const DependenciesIcon = createIcon(
  <>
    <rect x="3" y="4" width="7" height="5" rx="1" />
    <rect x="3" y="15" width="7" height="5" rx="1" />
    <rect x="14" y="9.5" width="7" height="5" rx="1" />
    <path d="M10 6.5h2v5.5h2" />
    <path d="M10 17.5h2V12" />
  </>
);

/**
 * Sub-tasks (E13.2): a parent row with two indented child rows - the
 * Modern "sub-tasks" mark. Used as a count chip on rows/board cards.
 */
export const SubTasksIcon = createIcon(
  <>
    <path d="M4 6h4" />
    <path d="M4 12h2" />
    <path d="M10 12h10" />
    <path d="M4 18h2" />
    <path d="M10 18h10" />
  </>
);

/**
 * Discussion (E15.2): the activity-feed marker for task_commented events
 * and the Discussion section head.
 */
export const CommentIcon = createIcon(
  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
);

/**
 * Display (E16.1): the toolbar "Display" menu trigger - horizontal sliders,
 * matching the 1.5px stroke set.
 */
export const SlidersIcon = createIcon(
  <>
    <path d="M21 4h-7" />
    <path d="M10 4H3" />
    <path d="M21 12h-9" />
    <path d="M8 12H3" />
    <path d="M21 20h-5" />
    <path d="M12 20H3" />
    <path d="M14 2v4" />
    <path d="M8 10v4" />
    <path d="M16 18v4" />
  </>
);

/**
 * Pane toggle (E25): the toolbar show/hide control for the right context
 * panel - a rounded rect with the right column set apart.
 */
export const PanelRightIcon = createIcon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16" />
  </>
);
