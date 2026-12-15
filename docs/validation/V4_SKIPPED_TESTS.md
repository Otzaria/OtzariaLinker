<div dir="rtl">

# V4: ניתוח הבדיקות שדולגו

תאריך: 15.12.2026, ענף `worktree-agent-a986ec2bbd71cbbc2`. מקור: `npx vitest run` מקומי (בלי משתני סביבה) ואז `node scripts/ci/skipped-tests.mjs reports/unit.json reports/integration.json`, ובנוסף הרצה ידנית של כל קובץ עם הנתונים שלו (מסד רשמי `seforim.db` של 14.12.2026, v52, הספרייה; הכול לקריאה בלבד, פלט ב־Temp).

## 1. הספירה

- בלי משתני סביבה: `Test files: 340. Tests run: 3149. Tests skipped: 96 in 34 file(s).` (השורה כוללת את שני הקבצים עם 0 בדיקות, ראו להלן).
- ה־CI האחרון (run 49566369678) דיווח **97** דילוגים ב־33 קבצים. ההפרש: `tests/integration/cli/repo-runner.test.ts` מדלג על בדיקה אחת ב־Linux (`it.runIf(caseInsensitive)`, שורה 402: בדיקת `--out` בווריאנט אותיות של נתיב המאגר, שאפשרית רק במערכת קבצים שאינה רגישה לאותיות). ב־Windows הבדיקה רצה, לכן היא אינה בספירה המקומית (21 בדיקות בקובץ). זה דילוג **סביבתי ולגיטימי**, אינו נתונים מקומיים.
- **ליקוי שנמצא ותוקן:** `v7-load-staged.local.test.ts` ו־`v7-robustness.local.test.ts` רושמים בדיקה אחת לכל שלב (`for (const n of STAGES)`), ולכן בלי `OTZARIA_LOAD_STAGES` / `OTZARIA_ROBUST_STAGES` אין בהם אף בדיקה; הם הופיעו כ"עברו" ולא בדוח הדילוגים. `scripts/ci/skipped-tests.mjs` מדווח עכשיו עליהם כשורות `SKIPPED 0/0` (בדיקה ב־`tests/unit/ci-workflows.test.ts`; `V4_BETA1_QA.md` §8).

## 2. הטבלה

הסיבה היא כפי שהדוח מדפיס. "הורץ ידנית" אומר שהקובץ הורץ עם הנתונים (מסד רשמי: `C:\ProgramData\otzaria\books\seforim.db`; v52: `otzarya-unofficial-books-52.db`; ספרייה: `Z:\DEV\otzaria-library`; `OTZARIA_SRC=Z:\DEV\otzaria`).

| קובץ | דולגו | סיבה | הורץ ידנית | תוצאה |
|---|---|---|---|---|
| `tests/unit/headless/sdk-catalog.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_SRC לא הוגדרו | כן | Tests  2 passed (2) |
| `tests/integration/cli/node-files.test.ts` | 1 | נדלג על ידי הבדיקה עצמה (`describe.runIf(OTZARIA_DB)`) | כן | Tests  2 passed (2) |
| `tests/integration/database/alt-toc-real-db.local.test.ts` | 3 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | לפני התיקון: `Tests  1 failed / 2 passed (3)` (כותרת הספר `רס״ג` עם גרשיים במסד של 14.12); אחרי: `Tests  3 passed (3)` |
| `tests/integration/database/db-links-real-db.local.test.ts` | 4 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_LIBRARY לא הוגדרו | כן | הבלוק של ספרית הקישורים (`-t a sample of library links files`, 1,675 שניות): `Tests  1 passed / 3 skipped (4)`; שלושת הבלוקים של ספרי הדוגמה (בראשית 239,182, ברכות 111,394, משנה ברורה 46,901 קישורים) הורצו בריצה הקודמת ועברו |
| `tests/integration/database/dictionary-collision-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/database/dictionary-identity-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/database/edition-fingerprint-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/database/external-links-real-db.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  2 passed (2) |
| `tests/integration/database/fix-round-measure.local.test.ts` | 5 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  5 passed (5) |
| `tests/integration/database/real-db.local.test.ts` | 5 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  5 passed (5) |
| `tests/integration/database/repository-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/database/v7-perf-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB, V7_PERF לא הוגדרו | כן, לבד | `V7_PERF=1`, בלי עומס אחר: `Tests  1 passed (1)` |
| `tests/integration/linking/b1-containment.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  2 passed (2) |
| `tests/integration/linking/maxlink-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/linking/target-hierarchy-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: B13_OUT, OTZARIA_DB לא הוגדרו | כן | Tests  1 passed (1) (B13_OUT בתיקיית Temp) |
| `tests/integration/linking/title-fit.local.test.ts` | 19 | דורש נתונים מקומיים: OTZARIA_DB, TITLE_FIT_SAMPLE לא הוגדרו | כן | Tests  19 passed (19) (TITLE_FIT_SAMPLE=40) |
| `tests/integration/linking/v52-editions.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/linking/v52-slice.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_PERSONAL_DB לא הוגדרו | כן | לפני התיקון, גם במחשב פנוי: `Tests  1 failed / 1 passed (2)` (חריגת 5 שניות; הבדיקות לוקחות 10.3 ו־8.7 שניות); אחרי הוספת timeout מפורש: `Tests  2 passed (2)` |
| `tests/integration/linking/v52-v7-validation.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB, OTZARIA_V52_V7 לא הוגדרו | חלקית | מצב `analysis`: `Tests  1 passed / 1 skipped (2)`. מצב `batch` (ריצה של עד 12 שעות) לא הורץ; במקומו הורץ ה־CLI על 60 ספרים של מאגר v52 (סעיף 6 בדוח ה־QA) |
| `tests/integration/linking/v7-matching-benchmark.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB, V7_BENCH_OUT, V7_BENCH_PERSONAL לא הוגדרו | כן | Tests  1 passed (1) (V7_BENCH_PERSONAL=1) |
| `tests/integration/live-test/bundle-real-db.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/state/v7-interruptions.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_INTERRUPT לא הוגדרו | כן | Tests  1 passed (1) (OTZARIA_INTERRUPT=1) |
| `tests/integration/state/v7-perf-measure.local.test.ts` | 2 | דורש נתונים מקומיים: V7_PERF לא הוגדרו | כן, לבד | `V7_PERF=1`, בלי עומס אחר: `Tests  2 passed (2)` |
| `tests/integration/linking/citations/real-db.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  2 passed (2) |
| `tests/integration/linking/citations/v52-v7.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_DB, OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/linking/headings/real-db.local.test.ts` | 13 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  13 passed (13) |
| `tests/integration/linking/dibur-hamatchil/real-db.local.test.ts` | 3 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  3 passed (3) |
| `tests/integration/linking/dibur-hamatchil/short-local.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  2 passed (2) |
| `tests/integration/linking/pattern/real-db.local.test.ts` | 11 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  11 passed (11) |
| `tests/integration/linking/footnotes/real-db.local.test.ts` | 2 | דורש נתונים מקומיים: OTZARIA_DB לא הוגדרו | כן | Tests  2 passed (2) |
| `tests/integration/linking/footnotes/v52-encyclopedia-sample.local.test.ts` | 1 | דורש נתונים מקומיים: B12_SAMPLE_OUT, OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  1 passed (1) (B12_SAMPLE_OUT בתיקיית Temp) |
| `tests/integration/linking/footnotes/v52-encyclopedia.local.test.ts` | 1 | דורש נתונים מקומיים: OTZARIA_PERSONAL_DB לא הוגדרו | כן | Tests  1 passed (1) |
| `tests/integration/state/v7-load-staged.local.test.ts` | 0 (אין בדיקה) | אין בדיקה רשומה (אחת לכל שלב): דורש `OTZARIA_LOAD_STAGES` | כן | `OTZARIA_LOAD_STAGES=10,50`: `Tests  2 passed (2)` |
| `tests/integration/state/v7-robustness.local.test.ts` | 0 (אין בדיקה) | אין בדיקה רשומה (אחת לכל שלב): דורש `OTZARIA_ROBUST_STAGES` | כן | `OTZARIA_ROBUST_STAGES=10`: `Tests  1 passed (1)` |

סך הכול 96 בדיקות ב־32 קבצים עם דילוג מפורש, ועוד שני קבצים עם 0 בדיקות (34 שורות בדוח).

הערות על הטבלה:

- **אף דילוג אינו שבור:** בכל הקבצים המשתנים שהדוח מנה הם מה שהקובץ באמת קורא, וכשהם מוגדרים הבדיקות נרשמות ורצות.
- **שני קבצים נכשלו בריצה הידנית** ותוקנו (בדיקות שלא שונו, אלא כותרת הספר ו־timeout): `alt-toc-real-db` ו־`v52-slice`. פרטים ותוצאות לפני ואחרי: `V4_BETA1_QA.md` §8.
- `v52-v7-validation`: הבדיקה השנייה (`batch`) רצה עד 12 שעות ולא הורצה. במקומה הורץ ה־CLI על 60 ספרים של מאגר v52 (דוח QA §4).
- בדיקות הביצועים (`v7-perf-*`) הורצו לבד, כשאין עומס אחר על המחשב, כי הן רגישות לזמן.
- בדיקות זמן אחרות (`architecture`, `title-fit placed()`, `pattern large notes`, `personal-csv` scale) נכשלו בריצה מקבילה לחמישה סוכנים והן עוברות לבד: ראו `V4_BETA1_QA.md` §7.

## 3. שמות הבדיקות שדולגו

**`unit/headless/sdk-catalog.local.test.ts`**
- the core against Otzaria's plugin SDK catalog every method the core calls exists, with the permission the manifest asks for; the example's minAppVersion covers them
- the core against Otzaria's plugin SDK catalog the limits the adapter keeps are the documented ones

**`integration/cli/node-files.test.ts`**
- the runner opens the real seforim.db (local: OTZARIA_DB) over 4 GiB: opened, not reported damaged, and the database is the same afterwards

**`integration/database/alt-toc-real-db.local.test.ts`**
- alt_toc in the real seforim.db (read-only) תרגום ותפסיר רסג: Parasha, flat, in Torah order
- alt_toc in the real seforim.db (read-only) ספר העיטור: Dapim, every entry with a line
- alt_toc in the real seforim.db (read-only) ערוך השולחן: the largest structure (Seifim, 26,609 entries) is read in linear time (review C17)

**`integration/database/db-links-real-db.local.test.ts`**
- database links of a book, on the real seforim.db (read-only) בראשית: summary from the book indexes, a filtered page, counts that add up
- database links of a book, on the real seforim.db (read-only) ברכות: summary from the book indexes, a filtered page, counts that add up
- database links of a book, on the real seforim.db (read-only) משנה ברורה: summary from the book indexes, a filtered page, counts that add up
- database links back to library records (read-only) a sample of library links files: found in the database, and reproduced

**`integration/database/dictionary-collision-real-db.local.test.ts`**
- dictID 32768 in two open databases reads lines of several books from each, in either order of opening

**`integration/database/dictionary-identity-real-db.local.test.ts`**
- dictionary identity on the real seforim.db (read-only) the official dictionary is pinned, lent only while open, and decodes like libzstd

**`integration/database/edition-fingerprint-real-db.local.test.ts`**
- edition fingerprint on the real seforim.db (read-only) costs a few lines per book, is stable, and tells books apart

**`integration/database/external-links-real-db.local.test.ts`**
- external_link in a real personal database (read-only) the outgoing rows of the biggest books match SQLite; the internal scan matches too
- flags of the links of a real personal book 'ברכות': 162 past the end of the personal book, and every link to that title is ambiguous

**`integration/database/fix-round-measure.local.test.ts`**
- v52 (external_link): ranges, memory, cancel (b) atLines: a 200-line range seeks; a 400-line range reads the whole book and filters
- v52 (external_link): ranges, memory, cancel (c, e) memory: open, list the biggest book, the internal scan
- v52 (external_link): ranges, memory, cancel (c) a large database through a mapping: the index strategy, and the scan strategy (one pass over 6.6M lines)
- v52 (external_link): ranges, memory, cancel (d) cancelling a shared scan: one caller leaves, the other still gets it; all leave, it stops within a moment
- the library (link table): existingLinks walks a big book in chunks of 200 lines (a) the cost of one chunk and of a whole walk

**`integration/database/real-db.local.test.ts`**
- real seforim.db (read-only) reads the header and schema_meta
- real seforim.db (read-only) column names match PRAGMA-level truth despite comments in the DDL (TD-H5)
- real seforim.db (read-only) automatic indexes get the key columns PRAGMA index_info reports (review C12)
- real seforim.db (read-only) a book's line ids and indexes via idx_line_book_index — few pages, fast (TD-H6)
- real seforim.db through OtzariaDbReader (read-only) opens, lists every book and reads whole books quickly

**`integration/database/repository-real-db.local.test.ts`**
- repository analysis on a real personal database (read-only) opens, counts the books one at a time, stops when asked, and never holds more than small rows

**`integration/database/v7-perf-db.local.test.ts`**
- V7 perf on the real library database (C7, C8) open, first screen of בראשית, all its links, coverage of 200 books

**`integration/linking/b1-containment.local.test.ts`**
- #41 B1: no raise by containment on משנה ברורה, with or without the base's note markers (read-only) the base as it is
- #41 B1: no raise by containment on משנה ברורה, with or without the base's note markers (read-only) the base without its commentators' note markers

**`integration/linking/maxlink-real-db.local.test.ts`**
- max-link on the real seforim.db (read-only) all open commentaries on "ברכות"

**`integration/linking/target-hierarchy-real-db.local.test.ts`**
- #41 B13: routing to a named commentator by seif katan, on the real seforim.db (read-only) measures every commentary on the Shulchan Aruch that names its commentators by ס"ק

**`integration/linking/title-fit.local.test.ts`**
- title fit on the real library (read-only, calibration) תרגום אונקלוס על בראשית → בראשית
- title fit on the real library (read-only, calibration) רש"י על בראשית → בראשית
- title fit on the real library (read-only, calibration) רש"י על ברכות → ברכות
- title fit on the real library (read-only, calibration) תוספות על ברכות → ברכות
- title fit on the real library (read-only, calibration) ברטנורא על משנה ברכות → משנה ברכות
- title fit on the real library (read-only, calibration) שער הציון → משנה ברורה
- title fit on the real library (read-only, calibration) ביאור הלכה → שולחן ערוך, אורח חיים
- title fit on the real library (read-only, calibration) כסף משנה על משנה תורה, הלכות שבת → משנה תורה, הלכות שבת
- title fit on the real library (read-only, calibration) מלבי"ם על ישעיהו → ישעיהו
- title fit on the real library (read-only, calibration) רמב"ן על בראשית → בראשית
- title fit on the real library (read-only, calibration) ריטב"א על ראש השנה → ראש השנה
- title fit on the real library (read-only, calibration) רבינו יונה על משלי → משלי
- title fit on the real library (read-only, calibration) אברבנאל על מורה נבוכים → מורה נבוכים
- title fit on the real library (read-only, calibration) קובץ שיטות קמאי על מגילה → מגילה
- title fit on the real library (read-only, calibration) ראב"ד על ספרא → ספרא
- title fit on the real library (read-only, calibration) הערות שוליים על מכילתא דרבי שמעון בן יוחאי → מכילתא דרבי שמעון בן יוחאי
- title fit on the real library (read-only, calibration) פסקי תוספות על נדה → נדה
- title fit on the real library (read-only, calibration) הגהות מנחם ציון → שם הגדולים, מערכת ספרים
- title fit on the real library (read-only, calibration) sample of pairs by title

**`integration/linking/v52-editions.local.test.ts`**
- editions of one base across v52 and seforim.db (read-only) every pairing with another edition of its base is undecided on every path

**`integration/linking/v52-slice.local.test.ts`**
- v52 slice (read-only) the engines run on a v52 pair: deterministic ids, no suggestion on a heading line, every confidence on the ladder, no failed step
- v52 slice (read-only) the book list is a corpus: titles name bases, and discovery proposes without linking anything

**`integration/linking/v52-v7-validation.local.test.ts`**
- V7 §4.10: v52 through the tool (read-only) analysis
- V7 §4.10: v52 through the tool (read-only) batch runs: v52 commentaries on the official library, and on v52 itself

**`integration/linking/v7-matching-benchmark.local.test.ts`**
- V7 matching benchmark on the real seforim.db (read-only) set "tune"

**`integration/live-test/bundle-real-db.local.test.ts`**
- the live-test bundle against the real seforim.db (read-only) no bundle title is an official book, and בראשית matches

**`integration/state/v7-interruptions.local.test.ts`**
- V7 §4.11: interruptions of a large max-link job on the real library (read-only) 30 books, interrupted every way, against the same job run straight

**`integration/state/v7-perf-measure.local.test.ts`**
- V7 perf (Node): import and autosave import of 235,000 records
- V7 perf (Node): import and autosave autosave of a 100,000-link project after one edit

**`integration/linking/citations/real-db.local.test.ts`**
- citations engine vs the citation links of the real seforim.db (read-only) precision and recall per confidence level and category
- citations engine: performance on a large book (read-only) משנה ברורה end to end through the worker job (18K lines)

**`integration/linking/citations/v52-v7.local.test.ts`**
- citations on v52 books (read-only) anchors and quantities per run

**`integration/linking/headings/real-db.local.test.ts`**
- headings engine vs the links of the real seforim.db (read-only) תרגום אונקלוס על בראשית → בראשית
- headings engine vs the links of the real seforim.db (read-only) רש"י על בראשית → בראשית
- headings engine vs the links of the real seforim.db (read-only) רש"י על ברכות → ברכות
- headings engine vs the links of the real seforim.db (read-only) ברטנורא על משנה ברכות → משנה ברכות
- headings engine vs the links of the real seforim.db (read-only) משנה ברורה → שולחן ערוך, אורח חיים
- headings engine vs the links of the real seforim.db (read-only) תוספות על ברכות → ברכות
- headings engine vs the links of the real seforim.db (read-only) רמב"ן על בראשית → בראשית
- headings engine vs the links of the real seforim.db (read-only) כסף משנה על משנה תורה, הלכות שבת → משנה תורה, הלכות שבת
- headings engine vs the links of the real seforim.db (read-only) שער הציון → משנה ברורה
- headings engine vs the links of the real seforim.db (read-only) ביאור הלכה → שולחן ערוך, אורח חיים
- headings engine vs the links of the real seforim.db (read-only) ארץ יהודה על ארצות החיים → ארצות החיים
- headings engine vs the links of the real seforim.db (read-only) המאיר לארץ על ארצות החיים → ארצות החיים
- headings engine vs the links of the real seforim.db (read-only) מלבי"ם על ישעיהו → ישעיהו

**`integration/linking/dibur-hamatchil/real-db.local.test.ts`**
- ד"ה engine on whole books of the real seforim.db (read-only) רש"י על בראשית → בראשית
- ד"ה engine on whole books of the real seforim.db (read-only) רש"י על ברכות → ברכות
- ד"ה engine on whole books of the real seforim.db (read-only) תוספות על ברכות → ברכות

**`integration/linking/dibur-hamatchil/short-local.local.test.ts`**
- a short ד"ה in a local window: the verified errors of כף החיים (V7 benchmark §7.1, read-only) none of the fifteen is "certain" or "high" at the wrong line; each says why
- a short ד"ה in a local window: the verified errors of כף החיים (V7 benchmark §7.1, read-only) books that follow the base keep their short ד"ה

**`integration/linking/pattern/real-db.local.test.ts`**
- pattern presets vs the links of the real seforim.db (read-only) מחצית השקל על אורח חיים → מגן אברהם ({"preset":"siman-seif-sk"})
- pattern presets vs the links of the real seforim.db (read-only) מחצית השקל על אורח חיים → מגן אברהם ({"preset":"siman-seif-sk","position":"start"})
- pattern presets vs the links of the real seforim.db (read-only) מחצית השקל על אורח חיים → מגן אברהם ({"preset":"siman-seif-sk","position":"start","carry":true})
- pattern presets vs the links of the real seforim.db (read-only) מחצית השקל על אורח חיים → מגן אברהם ({"preset":"general"})
- pattern presets vs the links of the real seforim.db (read-only) תוספות יום טוב על משנה ברכות → משנה ברכות ({"preset":"perek-mishna"})
- pattern presets vs the links of the real seforim.db (read-only) לחם משנה על משנה תורה, הלכות שבת → משנה תורה, הלכות שבת ({"preset":"perek-halacha"})
- pattern presets vs the links of the real seforim.db (read-only) גליון הש"ס על ברכות → ברכות ({"preset":"daf"})
- pattern presets vs the links of the real seforim.db (read-only) ביאור הלכה → שולחן ערוך, אורח חיים ({"preset":"siman-seif"})
- pattern presets vs the links of the real seforim.db (read-only) untagged headings: ברטנורא על משנה ברכות → משנה ברכות
- pattern presets vs the links of the real seforim.db (read-only) untagged headings: לחם משנה על משנה תורה, הלכות שבת → משנה תורה, הלכות שבת
- pattern presets vs the links of the real seforim.db (read-only) untagged headings: ביאור הלכה → שולחן ערוך, אורח חיים

**`integration/linking/footnotes/real-db.local.test.ts`**
- footnotes engine on the real seforim.db (read-only) מדרש ויסעו: the same 16 links the library has
- footnotes engine on the real seforim.db (read-only) rebuilt companions of 25 books: precision, recall and exact anchors

**`integration/linking/footnotes/v52-encyclopedia-sample.local.test.ts`**
- אנציקלופדיה תלמודית in v52: a fixed sample of the automatic footnote links (read-only) draws the sample

**`integration/linking/footnotes/v52-encyclopedia.local.test.ts`**
- אנציקלופדיה תלמודית in v52: notes that open with '12 ' (read-only) the automatic setting finds the notes the manual regex finds

</div>
