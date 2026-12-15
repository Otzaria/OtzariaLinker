import type { EngineId } from "../linking/automatic";

/*
 * What the two sides of a link are CALLED, by job (issues 19 and 54). One pair of words per kind of job, everywhere the user
 * reads it: for a commentary the source is the commentary and the target is the book it is written on ("פירוש" / "בסיס");
 * for a general link, and wherever no job is chosen (manual linking, imports, QA, exports, tables), it is "מקור" / "יעד" —
 * the file format's own words (issue 54: the neutral "מקשר" / "מקושר" of V7 was not understood, so it is retired). The data
 * file or database is never "מקור" ("קובץ" / "מסד": source-term.test.ts). The hints name the other pair, so a user who sees
 * "פירוש / בסיס" on one screen and "מקור / יעד" on the next is told why (the guide has the same table). Presentation only:
 * the side ids `source` / `target`, the stored form (storedForm), the hashes and the project file are untouched — only the
 * words the user reads change, and the screens carry `data-side="source|target"` so tests do not depend on them.
 *
 *   name  — the full name: panel names, accessible names, messages
 *   short — the badge on a button or a pane
 *   hint  — one line of what the side is, for tooltips
 *   from  — "from the …", for a sentence ("גררו אליה מספר שורה מהמקור")
 */
export type RoleKind = "commentary" | "notes" | "citations" | "generic";

export interface RoleName {
  readonly name: string;
  readonly short: string;
  readonly hint: string;
  readonly from: string;
}
export interface RoleLabels {
  readonly source: RoleName;
  readonly target: RoleName;
}

export const ROLE_LABELS: Readonly<Record<RoleKind, RoleLabels>> = {
  commentary: {
    source: { name: "ספר הפירוש", short: "פירוש", hint: "הפירוש: הקישור יוצא ממנו אל ספר הבסיס (בקישור כללי קוראים לו ״מקור״)", from: "מהפירוש" },
    target: { name: "ספר הבסיס", short: "בסיס", hint: "הספר שהפירוש נכתב עליו (בקישור כללי קוראים לו ״יעד״)", from: "מספר הבסיס" },
  },
  notes: {
    source: { name: "גוף הספר", short: "גוף הספר", hint: "הספר עם סימני ההערות", from: "מגוף הספר" },
    target: { name: "ספר ההערות", short: "הערות", hint: "הספר שבו ההערות עצמן", from: "מספר ההערות" },
  },
  citations: {
    source: { name: "הספר המפנה", short: "מפנה", hint: "הספר שבו כתובים מראי המקום", from: "מהספר המפנה" },
    target: { name: "הספר המצוטט", short: "מצוטט", hint: "הספר שאליו מפנים", from: "מהספר המצוטט" },
  },
  generic: {
    source: { name: "ספר המקור", short: "מקור", hint: "הספר שממנו יוצא הקישור (בקישור פירושים קוראים לו ״פירוש״)", from: "מספר המקור" },
    target: { name: "ספר היעד", short: "יעד", hint: "הספר שאליו הקישור מפנה (בקישור פירושים קוראים לו ״בסיס״)", from: "מספר היעד" },
  },
};

/**
 * One line for the screen where the user picks the method: what the two sides of THIS job are called, and that the other
 * jobs say it differently (issue 54: "why did פירוש/בסיס become מקור/יעד?"). Built from the table above, so it cannot drift.
 */
export function roleNote(kind: RoleKind): string {
  const pair = (k: RoleKind) => `"${ROLE_LABELS[k].source.short}" ו"${ROLE_LABELS[k].target.short}"`;
  if (kind === "commentary") return `בקישור פירושים שני הספרים נקראים ${pair(kind)}. בשאר השיטות: ${pair("generic")}.`;
  if (kind === "generic") return `בשיטה הזו שני הספרים נקראים ${pair(kind)}. בקישור פירושים: ${pair("commentary")}.`;
  return `בשיטה הזו שני הספרים נקראים ${pair(kind)}. בקישור פירושים: ${pair("commentary")}; בשאר השיטות: ${pair("generic")}.`;
}

const KIND_OF: Partial<Record<EngineId, RoleKind>> = {
  headings: "commentary",
  "dibur-hamatchil": "commentary",
  footnotes: "notes",
  citations: "citations",
};

/** The kind of job an engine is; no engine (manual linking), or one without roles of its own (pattern), is generic. */
export const roleKindOf = (engine: EngineId | null | undefined): RoleKind => (engine && KIND_OF[engine]) || "generic";

export const roleLabels = (engine: EngineId | null | undefined): RoleLabels => ROLE_LABELS[roleKindOf(engine)];

/** "in the …" for a role name: "ספר המקור" → "בספר המקור", "הספר המפנה" → "בספר המפנה", "גוף הספר" → "בגוף הספר". */
export const inRole = (name: string): string => `ב${name.startsWith("ה") ? name.slice(1) : name}`;
