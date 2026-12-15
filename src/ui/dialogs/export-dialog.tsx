import { useEffect, useRef, useState } from "preact/hooks";
import { INLINE_LINKER_ACK_LABEL, inlineLinkerExportNotice } from "../../core/links/connection-type";
import { inlineLinkerWritten, type ExportPlan } from "../../formats/links-json/export";
import { sefariaCsvOmissions, type SefariaCsvFile } from "../../formats/sefaria-csv/write";
import type { Link } from "../../core/links/model";
import { problemText, type Problem } from "../../core/links/validate";
import { qaAction } from "../../linking/qa";
import type { ExportBundle } from "../../state/exchange";
import { heldLinksText } from "../../state/history";
import type { PersonalCsvBundle } from "../../state/personal-csv";
import type { AppStore } from "../../state/store";
import { useStore } from "../context";
import { Icon } from "../icons/icon";
import { activatable } from "../keyboard";
import { DbCopyFiles } from "./db-copy-files";
import { PersonalCsvNext, PersonalCsvSection } from "./personal-csv-section";
import { FileName, ltr } from "../shell/file-name";

/*
 * The confirmation before export (plan, "three extra decisions" §3): in plain words, what will be
 * written, what is held back and why, and which library files would be replaced. Nothing is written
 * until the user confirms. More than one file downloads as a ZIP laid out like the library (links/,
 * alt_toc/) with `_report.txt`; advanced mode can write the links as CSV in Sefaria's layout instead, or as the links.csv of a
 * personal library (links between a book of the user's own and a book of the official database).
 */
export function ExportDialog({ onClose }: { onClose: () => void }) {
  const store = useStore();
  const ref = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<ExportBundle | null>(null);
  const [failed, setFailed] = useState(false);
  const [format, setFormat] = useState<"json" | "sefaria-csv" | "personal-csv">("json");
  const [csv, setCsv] = useState<SefariaCsvFile[] | null>(null);
  const [personal, setPersonal] = useState<PersonalCsvBundle | null>(null);
  /** what was downloaded: the dialog stays open on "what now?" (audit F13) */
  const [saved, setSaved] = useState<string | null>(null);
  const advanced = store.prefs.advanced.value;
  // after the download the buttons give way to "what now?": focus goes to what happened, which is read aloud
  const savedNote = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (saved) savedNote.current?.focus();
  }, [saved]);

  const replan = () => void store.exchange.prepareExport().then((p) => (p ? (setPlan(p), setCsv(null), setPersonal(null)) : setFailed(true)));
  useEffect(() => {
    ref.current?.showModal();
    replan();
  }, []);

  useEffect(() => {
    if (format !== "sefaria-csv" || !plan || csv) return;
    void store.exchange.prepareSefariaCsv(plan).then((f) => (f ? setCsv(f) : setFormat("json")));
  }, [format, plan]);

  useEffect(() => {
    if (format !== "personal-csv" || !plan || personal) return;
    void store.personalCsv.prepare().then((b) => (b ? setPersonal(b) : setFormat("json")));
  }, [format, plan]);

  const c = plan?.counts;
  const asCsv = format === "sefaria-csv";
  const asPersonal = format === "personal-csv";
  const alt = plan?.altToc;
  const outputs = plan ? (asPersonal ? (personal?.files.length ?? 0) : (asCsv ? (csv?.length ?? 0) : plan.files.length) + (alt?.files.length ?? 0)) : 0;
  /** a file holding only other books' links moved into it (private use): it adds to the base, it replaces nothing of the library */
  // a plan that writes "ציטוט בטקסט" is downloaded only after the user confirms it (issue #23): a stable Otzaria rejects such a file
  const needsInlineAck = !!plan && !store.exchange.inlineLinkerAck.value && inlineLinkerWritten(plan).length > 0;
  const onlyMoved = (f: { records: number; movedIn?: { records: number }[] }) => !!f.movedIn && f.movedIn.reduce((n, m) => n + m.records, 0) === f.records;
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="export-title">
      <div class="dlg">
        <header>
          <Icon name="oz_link_download" size={24} />
          <h2 id="export-title">ייצוא קובצי קישורים</h2>
        </header>
        {saved && plan ? (
          <>
            <div class="body">
              <p class="saved-note focus-target" ref={savedNote} tabIndex={-1}>
                <Icon name="fl_checkmark_circle" size={18} />
                <span>{saved}</span>
              </p>
              <h3 style="margin:0">מה עכשיו?</h3>
              {asPersonal ? <PersonalCsvNext /> : <NextSteps routes={store.exchange.nextSteps(plan, asCsv ? csv ?? undefined : undefined)} open />}
            </div>
            <footer>
              {!asPersonal && (
                <button class="btn text" style="margin-inline-end:auto" onClick={() => store.exchange.saveReport(plan, asCsv ? csv ?? undefined : undefined)}>
                  <span>הורדת הדוח (<bdi dir="ltr">_report.txt</bdi>)</span>
                </button>
              )}
              <button class="btn filled" onClick={() => ref.current?.close()}>סגירה</button>
            </footer>
          </>
        ) : (
        <>
        <div class="body">
          {!plan && !failed && <p>בודק את כל הקישורים מול הספרים…</p>}
          {failed && <p>הבדיקה לא הושלמה, ולכן לא ייצאתי כלום.</p>}
          {plan && c && (
            <>
              {!asPersonal && (
              <>
              <div class="stats">
                {/* only the numbers that say something (UX review suggestion 4) */}
                {c.new > 0 && <Stat n={c.new} label="קישורים חדשים" />}
                {c.edited > 0 && <Stat n={c.edited} label="קישורים ערוכים" />}
                {c.kept > 0 && <Stat n={c.kept} label="נשמרים כמו שהם" />}
                {c.deleted > 0 && <Stat n={c.deleted} label="יימחקו מהקובץ" />}
                {c.heldBack > 0 && <Stat n={c.heldBack} label="לא ייוצאו (שגיאה)" bad />}
                {c.deletionsHeld > 0 && <Stat n={c.deletionsHeld} label="מחיקות שלא יגיעו לספרייה" bad />}
                <Stat n={c.files} label="קבצים" />
                {alt && alt.files.length > 0 && <Stat n={alt.files.reduce((n, f) => n + f.structures, 0)} label="מבני כותרות" />}
                {alt && alt.heldBack.length > 0 && <Stat n={alt.heldBack.length} label="ספרים שמבני הכותרות שלהם לא ייוצאו" bad />}
              </div>
              <label style="display:grid;gap:4px">
                {/* the guided flow's words for the same choice (state/guided-flow.ts, the plan step) */}
                <span class="muted">בשביל מה הקישורים?</span>
                <select
                  value={store.exportPurpose.value}
                  onChange={(e) => ((store.exportPurpose.value = e.currentTarget.value as "submission" | "private"), replan())}
                  aria-label="למה מיועד הייצוא"
                  title={`ספרי ספריא נקבעים לפי ${store.sefariaTitles.value.label}`}
                >
                  <option value="submission">לשלוח לספריית אוצריא (מומלץ) — הכלי בודק לפי הכללים של הספרייה</option>
                  <option value="private">{advanced ? "לשימוש שלי בלבד — חסר ref_1/ref_2 או טווח בספר ספריא: רק אזהרה" : "לשימוש שלי בלבד — כללי הספרייה לא עוצרים קישורים"}</option>
                </select>
              </label>
              </>
              )}
              {advanced && (
                <label style="display:grid;gap:4px">
                  <span class="muted">פורמט קובצי הקישורים</span>
                  <select value={format} onChange={(e) => setFormat(e.currentTarget.value as "json" | "sefaria-csv" | "personal-csv")} aria-label="פורמט קובצי הקישורים">
                    <option value="json">{ltr("_links.json")} לספריית אוצריא (מומלץ)</option>
                    <option value="sefaria-csv">CSV בפורמט ספריא (בלי טווחים ועוגנים)</option>
                    <option value="personal-csv">links.csv לבניית ספרייה אישית (ספר שלכם מול ספר של המאגר הרשמי)</option>
                  </select>
                </label>
              )}
              {asPersonal && <PersonalCsvSection bundle={personal} />}
              {!asPersonal && (
              <>
              {asCsv && !csv && <p class="muted">קורא את כותרות הספרים כדי לבנות מראי מקום…</p>}
              {asCsv && csv && (
                <>
                  <h3 style="margin:4px 0 0">קובצי CSV בפורמט ספריא</h3>
                  <ul class="files">
                    {csv.map((f) => (
                      <li key={f.name}>
                        <Icon name="oz_document_links" size={18} />
                        <span class="grow"><FileName name={f.name} /></span>
                        <span class="muted">{f.rows.toLocaleString("he")} שורות</span>
                      </li>
                    ))}
                  </ul>
                  <p class="muted" style="margin:0">הקבצים האלה מיועדים לספריא, לא לספריית אוצריא: אין בהם טווחים ועוגני מילה.</p>
                  <Blocked list={sefariaCsvOmissions(plan)} summary={(n) => `${n.toLocaleString("he")} קישורים לא נכללים בקובצי ה־CSV, ולמה`} advanced={advanced} onPick={(l) => (store.revealLink(l), ref.current?.close())} />
                </>
              )}
              {!asCsv && plan.files.length > 0 && (
                <>
                  <h3 style="margin:4px 0 0">הקבצים שייווצרו</h3>
                  <ul class="files">
                    {plan.files.map((f) => (
                      <li key={f.name}>
                        <Icon name="oz_document_links" size={18} />
                        <span class="grow"><FileName name={f.name} /></span>
                        <span class="muted">
                          {f.records === 1 ? "רשומה אחת" : `${f.records.toLocaleString("he")} רשומות`}
                          {/* before → after: the file this one replaces, as it was loaded (V7 §1.9) */}
                          {f.before !== undefined && ` (בקובץ שנטען: ${f.before.toLocaleString("he")})`}
                          {f.movedIn && (f.records === 1 ? `, של "${f.movedIn[0]!.from}" כפירוש` : `, מהן ${f.movedIn.map((m) => `${m.records.toLocaleString("he")} של "${m.from}"`).join(", ")} כפירוש`)}
                        </span>
                        {f.isNewFile && !onlyMoved(f) && <span class="status edited">קובץ חדש</span>}
                        {/* the file bears the base's name, not the commentary's the user exported (V5 UX audit U24) */}
                        {f.movedIn && <span class="status">קישורי הפירוש נכתבים כאן</span>}
                      </li>
                    ))}
                  </ul>
                  {c.movedToBase > 0 && (
                    <p class="muted" style="margin:0">
                      {c.movedToBase === 1 ? "קישור אחד" : `${c.movedToBase.toLocaleString("he")} קישורים`} מפירוש אל הספר שעליו נכתב (סוג "מקור") {c.movedToBase === 1 ? "ייכתב" : "ייכתבו"} בקובץ הקישורים של ספר הבסיס, כפירוש: כך באוצריא שלכם הפירוש יופיע בפאנל המפרשים של הבסיס. קובץ כזה מוסיף את הקישורים לספר הבסיס ואינו מחליף את הקישורים שיש לו בספרייה, ולכן אין צורך לטעון בשבילו את קובץ הקישורים של הבסיס.
                      {advanced && <> (<bdi dir="ltr">"Conection Type": "commentary"</bdi>, ולא <bdi dir="ltr">"source"</bdi> בקובץ של הפירוש)</>}
                    </p>
                  )}
                  {plan.files.some((f) => f.isNewFile && !onlyMoved(f)) && (
                    <p class="muted" style="margin:0">
                      לספרים שמסומנים "קובץ חדש" לא יובא קובץ קישורים קיים. אם בספרייה כבר יש להם קובץ, ייבאו אותו קודם — אחרת הקובץ החדש יחליף אותו והקישורים הישנים יאבדו.
                    </p>
                  )}
                </>
              )}
              <DbCopyFiles plan={plan} onChange={replan} />
              {alt && alt.files.length > 0 && (
                <>
                  <h3 style="margin:4px 0 0">מבני כותרות (alt_toc)</h3>
                  <ul class="files">
                    {alt.files.map((f) => (
                      <li key={f.name}>
                        <Icon name="oz_text_bullet_list_tree" size={18} />
                        <span class="grow"><FileName name={`alt_toc/${f.name}`} /></span>
                        <span class="muted">{f.clears ? "ריק: מוחק את המבנים מהספרייה" : `${f.structures} מבנים, ${f.nodes.toLocaleString("he")} צמתים`}</span>
                        {f.problems.some((p) => p.severity === "warning") && (
                          <span class="status edited" title={f.problems.filter((p) => p.severity === "warning").map((p) => problemText(p, advanced)).join("\n")}>
                            אזהרה
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {alt && alt.heldBack.length > 0 && (
                <details class="held" open>
                  <summary>מבני הכותרות של {alt.heldBack.length} ספרים לא ייוצאו, ולמה</summary>
                  <ul class="problems" style="margin-top:8px">
                    {alt.heldBack.map((b) => (
                      <li key={b.title} class="error" style="cursor:pointer" {...activatable(() => ((store.dialog.value = "alt-toc"), ref.current?.close()))}>
                        <span>
                          <b>{b.title}</b>: {b.problems.filter((p) => p.severity === "error").slice(0, 5).map((p) => problemText(p, advanced)).join(" ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {!asCsv && <InlineLinkerConfirm plan={plan} />}
              <Blocked list={plan.heldBack} summary={(n) => `${heldLinksText(n)}, ולמה`} advanced={advanced} onPick={(l) => (store.revealLink(l), ref.current?.close())} />
              <Blocked list={plan.heldDeletions} summary={(n) => `${n.toLocaleString("he")} רשומות שמחקתם יישארו בספרייה, ולמה`} advanced={advanced} onPick={(l) => (store.revealLink(l), ref.current?.close())} />
              {plan.warned.length > 0 && (
                <details class="held">
                  <summary>{plan.warned.length} קישורים ייוצאו עם אזהרה</summary>
                  <ul class="problems" style="margin-top:8px">
                    {plan.warned.slice(0, 200).map(({ link, problems }) => (
                      <li key={link.id} class="warning">
                        <span>
                          <b>{link.source.book.title} {link.source.line + 1} → {link.heRef2}</b>: {problems.filter((p) => p.severity !== "info").map((p) => problemText(p, advanced)).join(" ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {outputs === 0 && !(asCsv && !csv) && <NothingWritten plan={plan} onPrivate={() => ((store.exportPurpose.value = "private"), replan())} />}
              {!(asCsv && !csv) && (
                <details class="next-steps-box">
                  <summary>מה עושים עם הקבצים? (לספרייה, לאוצריא שלכם, למסד אישי)</summary>
                  <NextSteps routes={store.exchange.nextSteps(plan, asCsv ? csv ?? undefined : undefined)} />
                </details>
              )}
              </>
              )}
            </>
          )}
        </div>
        <footer>
          {!asPersonal && (
          <>
          <button class="btn text" style="margin-inline-end:auto" disabled={!plan || (asCsv && !csv)} onClick={() => plan && store.exchange.saveReport(plan, asCsv ? csv ?? undefined : undefined)} title="סיכום בטקסט: כמה נכתב, לאן כל קובץ הולך, מה לא ייוצא ולמה. הוא נכלל גם בכל ZIP">
            {/* one span: a .btn is a flex row, and loose text and <bdi> would become items with gaps between them */}
            <span>הורדת הדוח (<bdi dir="ltr">_report.txt</bdi>)</span>
          </button>
          <button class="btn text" onClick={() => (store.dialog.value = "compare")} title="מה ישתנה בקובץ של כל ספר מול קובץ שבידיכם (למשל הקובץ שבספרייה)">השוואה לפני ייצוא</button>
          </>
          )}
          <button class="btn text" onClick={() => ref.current?.close()}>סגירה</button>
          <button
            class="btn filled"
            disabled={!plan || outputs === 0 || (asCsv && !csv) || (asPersonal && !personal) || (!asCsv && !asPersonal && needsInlineAck)}
            onClick={() => {
              if (!plan) return;
              if (asPersonal) {
                if (!personal) return;
                store.personalCsv.save(personal);
                setSaved(`ירד קובץ ZIP עם ${personal.files.length === 1 ? "קובץ links.csv אחד" : `${personal.files.length.toLocaleString("he")} קובצי links.csv`}.`);
                return;
              }
              if (!store.exchange.saveExport(plan, asCsv ? csv ?? undefined : undefined)) return;
              setSaved(outputs > 1 ? `ירד קובץ ZIP עם ${outputs.toLocaleString("he")} קבצים ודוח הייצוא.` : "הקובץ ירד.");
            }}
          >
            <Icon name="fl_arrow_download" size={18} />
            {outputs > 1 || asPersonal ? "הורדת ZIP" : "הורדת הקובץ"}
          </button>
        </footer>
        </>
        )}
      </div>
    </dialog>
  );
}

/**
 * The confirmation a plan that WRITES "ציטוט בטקסט" (INLINE_LINKER) needs before it is downloaded (issue #23): always visible,
 * never inside a collapsed list, and the download stays disabled until it is checked. Shared by the export dialog and the
 * guided flow; ExchangeState.saveExport refuses without it too.
 */
export function InlineLinkerConfirm({ plan }: { plan: ExportPlan }) {
  const store = useStore();
  const n = inlineLinkerWritten(plan).length;
  if (!n) return null;
  return (
    <div class="guided-card warn" role="alert" data-testid="inline-linker-confirm">
      <b>ציטוט בטקסט: דורש גרסת פיתוח של אוצריא</b>
      <span>{inlineLinkerExportNotice(n)}</span>
      <label class="check">
        <input type="checkbox" checked={store.exchange.inlineLinkerAck.value} onChange={(e) => (store.exchange.inlineLinkerAck.value = e.currentTarget.checked)} />
        <span>{INLINE_LINKER_ACK_LABEL}</span>
      </label>
    </div>
  );
}

/** Folder and file names in a Hebrew step ("links/", "_links.json") as LTR units: "links/" never reads "/links". */
function withPaths(text: string) {
  return text.split(/([A-Za-z_][\w.-]*\/|‎?_links\.json)/).map((part, i) => (i % 2 ? <bdi key={i} dir="ltr">{part}</bdi> : part));
}

/** The ways back to Otzaria (formats/report/next-steps.ts): one expander per route, the first open when asked. */
export function NextSteps({ routes, open }: { routes: ReturnType<AppStore["exchange"]["nextSteps"]>; open?: boolean }) {
  return (
    <div class="next-steps">
      {routes.map((r, i) => (
        <details key={r.id} open={open && i === 0} data-route={r.id}>
          <summary>{r.title}</summary>
          <ol>
            {r.steps.map((s, n) => (
              <li key={n}>{withPaths(s)}</li>
            ))}
          </ol>
          {r.note && <p class="muted">{r.note}</p>}
        </details>
      ))}
    </div>
  );
}

/**
 * Why nothing will be written. "Nothing to export: no links were made" next to "11 held back" read as
 * a contradiction (product audit F9): when links were held back, say that all of them were, point at
 * the reasons, and offer the switch that releases them when it would.
 */
function NothingWritten({ plan, onPrivate }: { plan: ExportBundle; onPrivate: () => void }) {
  const store = useStore();
  // held deletions count too: "nothing to export" over a deletion that waits would hide it
  const held = plan.heldBack.length + plan.heldDeletions.length + plan.altToc.heldBack.length;
  if (!held) return <p>אין מה לייצא: אין קישורים או מבני כותרות שנוצרו או יובאו (קישורים מתוך מסד אינם נכתבים לקובץ).</p>;
  const purpose = store.exportPurpose.value;
  const privateHelps = plan.heldBack.some((h) => h.problems.some((p) => qaAction(p, purpose) === "private"));
  return (
    <p role="status">
      {held === 1 ? "הקישור היחיד נעצר" : `כל ${held.toLocaleString("he")} הקישורים נעצרו`}, ולכן אין קובץ לייצא. הסיבה כתובה ליד כל אחד ברשימה שלמעלה.
      {privateHelps && (
        <>
          {" "}
          אם הקישורים לשימוש שלכם ולא לשליחה לספרייה:{" "}
          <button class="btn text small" onClick={onPrivate}>
            ייצוא לשימוש פרטי
          </button>
        </>
      )}
    </p>
  );
}

/**
 * Links that will not be written, each with its reason (V5 P0-5). The list shows the first 200; the rest
 * are named, not hidden — every one of them, with its reason, is in the report.
 */
function Blocked({ list, summary, advanced, onPick }: { list: readonly { link: Link; problems: readonly Problem[] }[]; summary: (n: number) => string; advanced: boolean; onPick: (link: Link) => void }) {
  if (!list.length) return null;
  return (
    <details class="held" open={list.length <= 5}>
      <summary>{summary(list.length)}</summary>
      <ul class="problems" style="margin-top:8px">
        {list.slice(0, SHOWN).map(({ link, problems }) => (
          <li key={link.id} class="error" style="cursor:pointer" {...activatable(() => onPick(link))} title="הצגת שני צדי הקישור">
            <span>
              <b>{link.source.book.title} {link.source.line + 1} → {link.heRef2}</b>: {problems.filter((p) => p.severity === "error").map((p) => problemText(p, advanced)).join(" ")}
            </span>
          </li>
        ))}
        {list.length > SHOWN && (
          <li class="error">
            <span>ועוד {(list.length - SHOWN).toLocaleString("he")} — כולם, כל אחד עם הסיבה, בדוח הייצוא (<bdi dir="ltr">_report.txt</bdi>).</span>
          </li>
        )}
      </ul>
    </details>
  );
}
const SHOWN = 200;

function Stat({ n, label, bad }: { n: number; label: string; bad?: boolean }) {
  return (
    <div class={`stat${bad ? " bad" : ""}`}>
      <b>{n.toLocaleString("he")}</b>
      <span class="muted">{label}</span>
    </div>
  );
}
