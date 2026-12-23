<div dir="rtl">

# תהליך השחרור

## 1. מה המשתמש מוריד

כל שחרור ב־GitHub נושא ארבעה קבצים:

| קובץ | למה |
|---|---|
| `OtzariaLinker.html` | **שם קבוע.** הקישור `https://github.com/Otzaria/OtzariaLinker/releases/latest/download/OtzariaLinker.html` מוביל תמיד לגרסה האחרונה. אסור לשנות את השם |
| `OtzariaLinker-<version>.html` | אותם בתים, עם מספר הגרסה בשם, לשמירה לצד גרסאות קודמות |
| `Otzaria-Link-Manager-<tag>.html` | אותם בתים, בשם שבו נקראו הקבצים ב־V2 וב־V3 (`Otzaria-Link-Manager-v2.html`, `...-v3.html`); **זה הקישור שמפרסמים בפורום**, למשל `releases/download/v4/Otzaria-Link-Manager-v4.html`. `<tag>` הוא `v4` ל־`4.0.0`, ו־`v<version>` לכל גרסה אחרת (אותו כלל שה־workflow אוכף על ה־tag) |
| `SHA256SUMS` | ה־SHA-256 של שלושת הקבצים (שורה לכל קובץ), לאימות |

ארבעתם נוצרים ב־`scripts/package-release.mjs`, שרץ בסוף `npm run build`.

## 2. הבנייה (`npm run build`)

1. `vite build` → `dist/index.html`, קובץ אחד שכולל הכול ([`DEVELOPER_GUIDE.md`](DEVELOPER_GUIDE.md) §1).
2. `scripts/package-release.mjs`:
   - **שומר אופליין** (סריקת התוצר בביטויים רגולריים): נכשל אם יש בו `<script src>` שאינו `data:`/`blob:`,
     `<link href>` ל־`http(s)`, `@import` או `url()` ל־`http(s)`, או `importScripts`. הוא נכשל גם על
     **ממשקי רשת בקוד עצמו**: קריאה חשופה ל־`fetch(` (שיטות שלנו בשם `fetch`, כמו `this.fetch`, מותרות),
     `XMLHttpRequest`, `WebSocket`, `EventSource` ו־`sendBeacon`. הוא מדפיס את כל הממצאים ויוצא בשגיאה;
   - מעתיק ל־`OtzariaLinker.html`, ל־`OtzariaLinker-<version>.html` (הגרסה מ־`package.json`) ול־`Otzaria-Link-Manager-<tag>.html`
     (`v<major>` כשהגרסה היא `<major>.0.0`, אחרת `v<version>`; הכלל נבדק ב־`tests/unit/package-release.test.ts`);
   - כותב `SHA256SUMS` (שלוש שורות, אותו hash);
   - **תקציב גודל:** נכשל אם `OtzariaLinker.html` גדול מ־2MiB (הקבוע `BUDGET` ב־`scripts/package-release.mjs`). הקובץ
     נפתח בלחיצה כפולה במחשבים רגילים, ולכן גדילה צריכה להיות החלטה: מעלים את `BUDGET` רק בכוונה. אחרי
     שהוסר sql.js מהתוצר הקובץ היה כ־1MB (לפני ההסרה כ־1.8MB); התקציב הועלה ל־1.9MiB ב־2026-11-22 (מ־1.75MiB; התוצר היה 1,862,158 בתים) בגלל קורא `external_link` של מסדים אישיים, רשימת קובצי הספרייה, שליטה לכל זוג, כיסוי, ייצוא `links.csv`, והמסכים החדשים; קודם הועלה מ־1.5MiB ב־2026-11-16, כשנתוני מראי המקומות (שמות פרקים, הלכות הרמב"ם) וניהול הקישורים הקיימים הביאו אותו לכ־1.6MB;
     ב־2026-11-22 התקציב הועלה ל־2MiB (2,097,152 בתים) בהחלטת הבעלים, כי ענף PR 2 ומסכי PR 3 הגיעו לתקרה הקודמת.
   - מדפיס את הגודל ואת ה־hash.

## 3. בנייה שחוזרת על עצמה

אותו commit חייב לתת אותם בתים:
- התאריך שמוטמע הוא תאריך ה־commit (`git log -1 --format=%cI`), לא "עכשיו" (`build/plugins/build-info.ts`).
- ב־CI ה־commit נלקח מ־`GITHUB_SHA`. בבנייה מקומית מעץ עבודה עם שינויים נוסף `-dirty`, ולכן בנייה כזו
  אינה זהה לבנייה של ה־commit.
- ה־ZIP שהכלי מייצא נכתב עם תאריך שינוי קבוע, מאותה סיבה.
- הגרסאות של כל החבילות נעולות (`.npmrc` עם `save-exact`, `package-lock.json`, `npm ci`).

`ci.yml` בודק את זה בכל push ו־PR (ה־job `reproducible`): בונה פעמיים באותו עותק (מוחק את `dist` בין השתיים) ופעם
שלישית בעותק שני בנתיב אחר, ומשווה את שלושת ה־SHA-256 ואת `SHA256SUMS`. `release.yml` בודק את זה מה־tag לפני שהקבצים
מועלים: בונה, שומר את ה־SHA-256, מוחק את `dist`, בונה שוב ומשווה (`test "$sha1" = "$sha2"`).

## 4. CI (`.github/workflows/ci.yml`)

רץ על push ל־`main` ול־`rewrite/**`, ועל כל pull request, ב־`ubuntu-latest` עם Node 24 (כמו בפיתוח; בדיקות zstd צריכות את `zstdCompressSync` עם מילון).
job לכל סוג בדיקה (V7 §4.19), כדי שריצה אדומה תגיד מה נכשל:

| job | מה | מכשיל? |
|---|---|---|
| `typecheck` | `npm run typecheck` | כן |
| `security` | `npm audit --omit=dev --audit-level=high`: פגיעות ידועה בתלות של זמן ריצה (ארבע חבילות, מוצמדות). מדווח, ומישהו מחליט (`continue-on-error`) | לא |
| `tests` | unit, integration ו־contracts, כל אחד צעד משלו (`npx vitest run tests/<סוג>`, עם `FC_SEED` שנגזר מה־commit, [`TESTING.md`](TESTING.md) §3; כל צעד רץ גם אם הקודם נכשל), ואחריהם `scripts/ci/skipped-tests.mjs`: כל קובץ שדולג, ולמה ([`TESTING.md`](TESTING.md) §4) | כן; גם דילוג שאין לו הסבר |
| `build` | `npm run build` (כולל סריקת הרשת ותקציב הגודל, §2); מעלה את `OtzariaLinker.html` וה־`SHA256SUMS` כ־artifact (`OtzariaLinker-html`: מי שמוריד משווה את ה־hash), ואת `dist/` ל־E2E (`e2e-dist`) | כן |
| `reproducible` | אותו commit נבנה פעמיים בעותק אחד ופעם בעותק שני (נתיב אחר), וה־SHA-256 של שלושתם זהה. ה־build מטמיע את מזהה ה־commit (`GITHUB_SHA`) ואת תאריך ה־commit, לא "עכשיו", ולכן משווים רק בניות של אותו commit | כן |
| `e2e` | Chrome, Edge ו־Firefox, job לכל דפדפן (`fail-fast: false`), על הקובץ ש־`build` בנה, אופליין מ־`file://`. בתוכם הנגישות (`accessibility.spec.ts`), האופליין (`offline-single-file.spec.ts`) ובסיס הרגרסיה של v3 (`legacy-baseline.spec.ts`, ב־Chrome וב־Edge) | כן |
| `e2e-webkit` | רק כשמשתנה המאגר `E2E_WEBKIT` הוא `true`; `PW_WEBKIT=1` ([`TESTING.md`](TESTING.md) §2) | לא |
| `visual` | ההשוואה החזותית על `windows-latest` (§2א ב־[`TESTING.md`](TESTING.md)) | כן |

הבדיקות שצריכות מסד מקומי גדול **אינן** ב־CI הרגיל: הן מדולגות (ומופיעות בדוח עם המשתנה שחסר), ורצות ב־
`.github/workflows/heavy.yml`, **ידני בלבד**, על runner שיש בו הנתונים ([`TESTING.md`](TESTING.md) §4).
`tests/unit/ci-workflows.test.ts` קורא את הקבצים ומוודא שכל סוג בדיקה במקומו, ש־`heavy.yml` ידני בלבד, ושדוח הדילוגים
מכשיל דילוג בלי הסבר. ה־YAML נבדק גם ב־PyYAML; אי אפשר להוכיח workflow בלי להריץ אותו ב־GitHub.

**`.github/dependabot.yml`**: פעם בשבוע PR להעלאת גרסאות של חבילות npm ושל ה־actions שבשימוש. זו הצעה בלבד: ה־CI רץ עליה ואדם ממזג.

**פרסום האתר (`.github/workflows/pages.yml`)**: האתר לא מתפרסם בעצם ה־push. `pages.yml` נדלק כש־run של CI על `main` **הסתיים בהצלחה**
(`workflow_run`, `conclusion == 'success'`), בונה מחדש את אותו commit (`head_sha` של ה־run, לא ראש `main` בזמן הפרסום) ומפרסם את
`OtzariaLinker.html` ואת `SHA256SUMS`. commit שנכשל בבדיקות לא מגיע לאתר.
**הגנה מפני fork:** המסנן `branches: [main]` של `workflow_run` בודק את **שם** ענף ה־head, ו־PR מ־fork יכול לקרוא לענף שלו `main`;
בלי בדיקה נוספת, CI ירוק של ה־PR היה גורם ל־`pages.yml` למשוך את `head_sha` של ה־fork, להריץ עליו `npm ci` ו־`npm run build` ולפרסם.
לכן ה־`if` של `build` דורש גם `workflow_run.event == 'push'` וגם `workflow_run.head_repository.full_name == github.repository`,
והרשאות הכתיבה (`pages: write`, `id-token: write`) נמצאות רק ב־job של `deploy`; ל־job שמריץ npm יש `contents: read` בלבד. `workflow_dispatch` נשאר לפרסום ידני של ראש הענף, בלי בדיקה.
**אי אפשר להוכיח את ה־workflows בלי להריץ אותם ב־GitHub:** בדקתי שהקבצים הם YAML תקין (`js-yaml`) ושהשדות והביטויים נכונים לפי התיעוד,
`actionlint` לא היה זמין, ולכן ריצה ראשונה אחרי המיזוג היא הבדיקה: ב־Actions רואים ש־Pages נדלק אחרי CI ירוק, ולא נדלק אחרי CI אדום.

## 5. שחרור (`.github/workflows/release.yml`)

השחרור מופעל **כשמפרסמים GitHub Release**. אין צורך להעלות קבצים ידנית.

**שיטת המספור:** הגרסה הפנימית (`package.json`) היא `4.0.0`, וה־tag בגיטהאב הוא `v4` ושם ה־Release `V4`, כמו `v1`, `v2` ו־`v3`. גרסה ראשית `<major>.0.0` מקבלת tag `v<major>`; כל גרסה אחרת (למשל `4.1.0` או `4.0.0-beta.1`) מקבלת `v<version>`. ה־tag נגזר תמיד מ־`package.json`, ולא להפך. אין ליצור tag בטא לגרסה 4.

1. מעדכנים את `version` ב־`package.json` (וב־`package-lock.json`, למשל `npm version 4.0.0 --no-git-tag-version`),
   ומתעדים את השינויים.
2. commit, ומיזוג ל־`main`.
3. יוצרים tag לפי שיטת המספור למעלה (ל־`4.0.0`: `v4`), ומפרסמים Release ממנו. גרסה עם מקף (אלפא, בטא): מסמנים "pre-release".
   גרסה ראשית רגילה אפשר לפרסם בתחילה כ־pre-release לתקופת הרצה ראשונית (V4 כך), ובסופה להסיר את הסימון על אותו tag.
4. ה־workflow:
   - עושה checkout ל־tag;
   - **נכשל אם ה־tag אינו `v<version>`, או `v<major>` כשהגרסה היא `<major>.0.0`** (שתי הצורות נגזרות מ־`package.json`; כל tag אחר נכשל);
   - **נכשל אם גרסה עם מקף (`4.0.0-beta.1`) מתפרסמת בלי סימון pre-release.** כך `releases/latest` לא מצביע בטעות על בטא. גרסה בלי מקף מותר לפרסם גם כ־pre-release (תקופת הרצה ראשונית). אחרי תיקון הסימון, מחזירים את ה־Release לטיוטה ומפרסמים שוב (עריכה של Release שכבר פורסם לא מפעילה את ה־workflow);
   - מריץ typecheck, `npm test` (עם אותו `FC_SEED` מה־commit), build (עם הסריקה ותקציב הגודל) ו־E2E אופליין
     בתוצר ב־Chrome, ב־Edge וב־Firefox;
   - **בודק שהבנייה חוזרת על עצמה מה־tag:** בונה שוב ממחיקת `dist` ומשווה את ה־SHA-256 (§3). אי־התאמה
     מכשילה את ה־workflow לפני ההעלאה;
   - מעלה את `OtzariaLinker.html`, `OtzariaLinker-<version>.html` (השם נגזר מ־`package.json`, למשל `OtzariaLinker-4.0.0.html`, גם כשה־tag הוא `v4`),
     `Otzaria-Link-Manager-<tag>.html` (השם נגזר מה־tag, שנבדק קודם מול `package.json`; עם התווית `מנהל הקישורים של אוצריא גרסא <מספר>.html`, כמו ב־V2 וב־V3) ו־`SHA256SUMS` ל־Release (`--clobber`).
   - **שם ה־Release** (הכותרת, לא ה־tag) נקבע ידנית בעברית, כמו בגרסאות הקודמות: `גרסה 4` (ב־v2: `גרסה 2`, ב־v3: `גרסה 3`).
5. בודקים שהקישור הקבוע מוריד את הגרסה החדשה, ושה־hash תואם ל־`SHA256SUMS`.

אם ה־workflow נכשל, ל־Release לא יהיו קבצים. מתקנים, ומריצים שוב את ה־job (או מוחקים את ה־Release
וה־tag ויוצרים מחדש).

**שימו לב:** הקישור `releases/latest/download/OtzariaLinker.html` של GitHub מצביע על ה־Release האחרון שאינו pre-release.
כל עוד יש רק גרסאות pre-release, ייתכן שהקישור לא יעבוד. בדקו את זה לפני שמפרסמים את הקישור.

## 5א. הקישור הקבוע והכפתור "הורדת הכלי" (נבדק 2026-11-22)

מצב הקישור `releases/latest/download/OtzariaLinker.html` לפני השחרור היציב הראשון של 4.x: **404**. סיבה:
`gh release list` מראה רק v1, v2 ו־v3 (v3 הוא "Latest"), והנכס היחיד של v3 הוא `Otzaria-Link-Manager-v3.html`.
גרסאות pre-release (כמו `4.0.0-alpha.*`) אינן "latest". **אין לצרף עותק בשם `OtzariaLinker.html` ל־v3** (זה כלי אחר).

מה צריך לעשות (פעולת בעלים, לא קוד):

1. מוודאים ש־`version` ב־`package.json` הוא `4.0.0` (או 4.x יציבה אחרת), ועוברים את §3–§4 כרגיל.
2. מפרסמים את ה־Release (V4 התחילה כ־pre-release לתקופת הרצה ראשונית: לכן הקישור הקבוע עדיין לא עובד). כשמחליטים לסיים את התקופה:
   עורכים את ה־Release בדף שלו, מסירים "Set as a pre-release" ומסמנים "Set as the latest release", על אותו tag. הנכסים נשארים.
3. בודקים: `curl -sIL https://github.com/Otzaria/OtzariaLinker/releases/latest/download/OtzariaLinker.html` מחזיר 200
   (ו־`gh release list` מסמן את 4.x כ־Latest). רק אז מעדכנים את ה־README: הקישור הקבוע כבר מוצג שם, עם הסבר שעדיין
   לא עובד, ומוחקים את ההסבר.
4. הכפתור "הורדת הכלי לעבודה בלי אינטרנט" (`src/ui/shell/offline-download.tsx`) לא תלוי ב־Release: זה קישור יחסי
   באותו מקור (`OtzariaLinker.html`) שמופיע רק כשהכלי נפתח מ־http(s). הוא עובד כל עוד `pages.yml` מעתיק את הקובץ
   ל־`_site/OtzariaLinker.html` (בדיקה: `tests/unit/release-asset-name.test.ts`). **לא אומת** מול האתר החי.

## 6. אימות למשתמש

```powershell
Get-FileHash .\OtzariaLinker.html -Algorithm SHA256
```

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

הערך צריך להתאים לשורה של הקובץ ב־`SHA256SUMS` (שלושת הקבצים זהים, ולכן יש להם אותו hash). מי שרוצה לוודא שהקובץ נבנה מהקוד:
checkout ל־tag, `npm ci`, `npm run build`, והשוואת ה־hash.

## 7. רישיון בתוצר

`build/plugins/license-notice.ts` כותב בראש הקובץ הבנוי את הודעת ה־GPL-3.0-or-later, קישור לקוד המקור
ב־tag של הגרסה, ואת הרישיון המלא של כל חבילה מוטמעת (`preact`, `@preact/signals`, `@preact/signals-core`, `fflate`,
`zstd-wasm-decoder`). חבילה חדשה בתוצר, גם כזו שמגיעה כתלות של חבילה אחרת, מוסיפים לרשימה ב־`vite.config.ts`.
`tests/unit/license-notice.test.ts` משווה את הרשימה לחבילות שאינן dev ב־`package-lock.json`, ונכשלת כשחסרה אחת.

</div>
