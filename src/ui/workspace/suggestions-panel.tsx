import { useEffect, useMemo, useState } from "preact/hooks";
import { parseConnectionType, typeShown } from "../../core/links/connection-type";
import { CONFIDENCE_LABELS, ENGINES, SUGGESTION_SORTS, type Confidence, type EngineId, type MatchedSpan, type Suggestion, type SuggestionSort } from "../../linking/automatic";
import { pairByTitle } from "../../linking/batch";
import { plainText } from "./plain-text";
import { splitMatched } from "./matched-words";
import type { SuggestionsView } from "../../state/preferences";
import { placeText, suggestionFacets, suggestionMatches, type SuggestionFilter, type SuggestionState } from "../../state/suggestions";
import { useStore } from "../context";
import { Icon } from "../icons/icon";
import { activatable, rovingKeys, rovingTabIndex } from "../keyboard";
import { sourceNameText } from "../shell/file-name";
import { roleKindOf, roleNote } from "../../state/roles";
import { defaultFormValues, toEngineOptions, type FormValues } from "../../linking/automatic/option-specs";
import { EngineOptions, EssentialOptions } from "./engine-options";
import { BookChecklist } from "./book-checklist";
import { SourceFilterPreviewBox } from "./source-filter-preview";
import { BulkApprove } from "./bulk-approve";
import type { PairEngineId } from "../../linking/plan";
import { jobStateText, jobWantsAttention, MaxLinkJobView } from "./maxlink-job";
import { MaxLinkForm, MaxLinkReportView } from "./maxlink-panel";

/*
 * Review of automatic suggestions (ADR 0005 §4): one list, three views —
 *   table (default): filter by confidence, select, approve in bulk ("approve all certain");
 *   inline: step through suggestions on the two readers, keyboard A / R / arrows;
 *   card: one suggestion at a time with both texts, reasons and alternatives.
 * Nothing is linked without approval; approval is one undoable action.
 */
const STATE_LABEL: Record<SuggestionState, string> = { pending: "ממתינה", approved: "אושרה", rejected: "נדחתה", exists: "כבר קיים" };
const METHOD_MODE = { one: "השיטה שבחרתם", several: "כמה שיטות שאבחר", auto: "כל השיטות שמתאימות, מאוחדות" } as const;
/** the pair methods that run without settings of the user's own (a pattern needs one) */
const PICKABLE: readonly PairEngineId[] = ["headings", "dibur-hamatchil", "footnotes"];
/** the decision keys, Latin and the Hebrew layout's same key (help §13) */
const DECIDE_KEYS: Record<string, "approve" | "reject" | "reset"> = { a: "approve", ש: "approve", r: "reject", ר: "reject", delete: "reject", u: "reset", ו: "reset" };
/** what each level means for the reviewer (V7 §3.11): on the level's chip and badge */
const CONFIDENCE_HINT: Record<Exclude<Confidence, "none">, string> = {
  certain: 'הכלי בטוח לגמרי: "אישור כל הוודאיות" מאשר רק אותן',
  high: "סביר מאוד, אבל כדאי מבט לפני אישור",
  possible: "ייתכן: בדקו את שני הצדדים לפני אישור",
  ambiguous: "כמה מקומות מתאימים, או ששיטות חלוקות: בדקו גם את החלופות בכרטיס",
};
const VIEW_LABEL: Record<SuggestionsView, string> = { table: "טבלה", inline: "בתוך הטקסט", card: "כרטיס" };

export function SuggestionsPanel() {
  const store = useStore();
  const run = store.suggestions.run.value;
  const [setup, setSetup] = useState(false);
  /** max-link's job card, merge notes and report, opened from the summary line ("דוח העבודה") */
  const [report, setReport] = useState(false);
  // the address "#/maxlink" asks for the max-link form even when the last run was of another kind
  const wantsMaxLink = store.suggestMode.value === "maxlink" && !run?.maxlink;
  if (!run || setup || wantsMaxLink)
    return (
      <>
        <MaxLinkJobView />
        <RunForm onDone={() => setSetup(false)} onCancel={run ? () => setSetup(false) : undefined} />
      </>
    );
  const c = store.suggestions.counts.value;
  const view = store.prefs.suggestionsView.value;
  const engine = ENGINES.find((e) => e.id === run.engine);
  return (
    <div class="sug-results" style="display:flex;flex-direction:column;min-height:100%">
      <div class="sug-head">
        <div class="grow">
          <b>{run.maxlink ? "קישור מרבי" : engine?.title}</b>: {run.label}
          <div class="muted" style="font-size:var(--fs-sm)">
            {run.result.suggestions.length.toLocaleString("he")} הצעות · {c.pending.toLocaleString("he")} ממתינות · {c.approved.toLocaleString("he")} אושרו
            {run.result.unmatched.length > 0 && ` · ${run.result.unmatched.length.toLocaleString("he")} שורות בלי התאמה`}
            {run.maxlink && <MaxLinkSummary open={report} onToggle={() => setReport(!report)} />}
          </div>
        </div>
        <button class="btn text" onClick={() => ((store.sideTab.value = "qa"), store.coverageFocus.value++)} title="בלשונית הבדיקה: אילו שורות בספר עדיין בלי קישור, וקפיצה אליהן">
          <Icon name="oz_link_check" size={16} />
          כיסוי הספר
        </button>
        <button class="btn text" onClick={() => setSetup(true)}>
          <Icon name="fl_arrow_sort" size={16} />
          הרצה חדשה
        </button>
      </div>
      <div class="filters" role="radiogroup" aria-label="תצוגת ההצעות" onKeyDown={rovingKeys}>
        {(["table", "inline", "card"] as const).map((v) => (
          <button key={v} class="chip" role="radio" aria-checked={view === v} tabIndex={rovingTabIndex(view === v)} onClick={() => (store.prefs.suggestionsView.value = v)}>
            {VIEW_LABEL[v]}
          </button>
        ))}
      </div>
      {/* after max-link the suggestions come first (V5 UX audit U15): its notes, job and report are in "דוח העבודה" */}
      {run.result.notes.length > 0 && (!run.maxlink || report) && (
        <ul class="problems" style="padding:0 6px 6px">
          {run.result.notes.map((n, i) => (
            <li key={i} class="info">
              <Icon name="fl_info" size={16} />
              <span>{n.text}</span>
            </li>
          ))}
        </ul>
      )}
      {!run.batch && !run.maxlink && (run.engine === "dibur-hamatchil" || run.engine === "headings") && run.result.suggestions.length > 0 && <UnreferencedTargetsView key={run.at} title={run.result.suggestions[0]!.target.book.title} />}
      {/* a stopped run keeps what it found, says so, and runs again whole on request (#41 B11, V7 §3.16) */}
      {run.partial && (
        <ul class="problems" style="padding:0 6px 6px">
          <li class="warning" role="status">
            <Icon name="fl_warning" size={16} />
            <span class="grow">
              {run.result.suggestions.length
                ? `הריצה נעצרה לפני הסוף: ${run.result.suggestions.length.toLocaleString("he")} ההצעות שכאן נמצאו עד העצירה, ולא כל הספר נבדק.`
                : "הריצה נעצרה לפני שנמצאו הצעות. מה שנבדק עד העצירה מסוכם כאן."}
            </span>
            {run.again && <button class="btn text" disabled={!!store.task.value} onClick={() => void run.again!()}>הרצה חוזרת</button>}
          </li>
        </ul>
      )}
      {run.dbLinksUnread?.length ? (
        <ul class="problems" style="padding:0 6px 6px">
          <li class="warning" role="alert">
            <Icon name="fl_warning" size={16} />
            <span class="grow">
              הקישורים שכבר יש במסד ל־{run.dbLinksUnread.map((u) => `"${u.title}"`).join(", ")} לא נקראו: הצעות שכבר קיימות בספרייה עלולות להופיע כממתינות, ולכן אישור של כמה הצעות יחד מושבת.
            </span>
            <button class="btn text" onClick={() => void store.suggestions.retryDbLinks()}>קריאה חוזרת</button>
          </li>
        </ul>
      ) : null}
      {run.maxlink ? (
        <div id="ml-work-report" hidden={!report && !jobWantsAttention(store.maxLink)}>
          {(report || jobWantsAttention(store.maxLink)) && <MaxLinkJobView />}
          {report && <MaxLinkReportView />}
        </div>
      ) : (
        <BatchSummary />
      )}
      {view === "table" ? <TableView /> : <StepView card={view === "card"} />}
    </div>
  );
}

/** After max-link, one line instead of four summaries: how many books, the job's state, and the report on request. */
const UNREF_SHOWN = 200;

/**
 * Version 3's "יעדים בלי הפניה" (F-102): the target's lines, between the first and the last a suggestion points at,
 * that none points at — a commentary's match may be missing there. Read when opened; each line opens in its reader.
 */
function UnreferencedTargetsView({ title }: { title: string }) {
  const store = useStore();
  const [data, setData] = useState<Awaited<ReturnType<typeof store.suggestions.unreferencedTargets>> | undefined>(undefined);
  const side = (key: string) => (store.view.source.value === key ? "source" : "target");
  return (
    <details
      class="unref"
      onToggle={(e) => {
        // no answer yet, or none (a cancelled read is not kept by the store, finding 9): opening again asks again
        if ((e.currentTarget as HTMLDetailsElement).open && !data) (setData(undefined), void store.suggestions.unreferencedTargets().then(setData));
      }}
    >
      <summary>שורות ב"{title}" שאף הצעה לא מפנה אליהן</summary>
      <div class="unref-body">
        {data === undefined ? (
          <p class="muted">קורא את הכותרות של "{title}"…</p>
        ) : !data ? (
          <p class="muted">אין רשימה להרצה הזו. אם הקריאה בוטלה, סגרו את החלק הזה ופתחו אותו שוב.</p>
        ) : !data.lines.length ? (
          <p class="muted">כל שורות התוכן של "{data.title}" בין שורה {(data.from + 1).toLocaleString("he")} לשורה {(data.through + 1).toLocaleString("he")} מקבלות הפניה.</p>
        ) : (
          <>
            <p class="muted">
              ב"{data.title}", בין שורה {(data.from + 1).toLocaleString("he")} לשורה {(data.through + 1).toLocaleString("he")}: {data.lines.length.toLocaleString("he")} שורות תוכן בלי הפניה (כותרות לא נספרות). אולי חסרה שם התאמה. לחצו על שורה כדי לראות אותה.
            </p>
            <ul class="unref-list" aria-label="שורות בלי הפניה">
              {data.lines.slice(0, UNREF_SHOWN).map((l) => (
                <li key={l}>
                  <button class="chip" onClick={() => store.reveal(side(data.bookKey), data.bookKey, l)} aria-label={`שורה ${l + 1} ב${data.title}`}>
                    {(l + 1).toLocaleString("he")}
                  </button>
                </li>
              ))}
            </ul>
            {data.lines.length > UNREF_SHOWN && <p class="muted">מוצגות {UNREF_SHOWN} הראשונות מתוך {data.lines.length.toLocaleString("he")}.</p>}
          </>
        )}
      </div>
    </details>
  );
}

function MaxLinkSummary({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const store = useStore();
  const job = store.maxLink.job.value;
  const state = jobStateText(store.maxLink);
  return (
    <>
      {job && ` · ${job.books.length.toLocaleString("he")} ספרים · ${state}`}
      {" · "}
      <button class="link-btn" aria-expanded={open} aria-controls="ml-work-report" onClick={onToggle}>
        דוח העבודה {open ? "▾" : "◂"}
      </button>
    </>
  );
}

function RunForm({ onDone, onCancel }: { onDone: () => void; onCancel: (() => void) | undefined }) {
  const store = useStore();
  const intent = store.intent.value;
  const [engine, setEngine] = useState<EngineId>(intent?.engine ?? "headings");
  // the sides are named by the job (state/roles.ts): the form says which job this is
  // (not in max-link, whose job mixes engines, and not after the form is gone)
  useEffect(() => {
    store.suggestions.formEngine.value = store.suggestMode.value === "maxlink" ? null : engine;
    return () => void (store.suggestions.formEngine.value = null);
  }, [engine, store.suggestMode.value]);
  // in the store, not here: the route names it (#/maxlink), and a guided task starts in it
  const mode = store.suggestMode.value;
  const setMode = (m: typeof mode) => (store.suggestMode.value = m);
  const sources = store.sources.value;
  const [batchSource, setBatchSource] = useState<string>(() => (intent?.sourceId && sources.some((x) => x.info.id === intent.sourceId) ? intent.sourceId : (sources.find((x) => x.info.kind === "text-files")?.info.id ?? sources[0]?.info.id ?? "")));
  const info = ENGINES.find((e) => e.id === engine)!;
  const s = store.view.source.value;
  const t = store.view.target.value;
  // a single-book engine (citations) needs only the source; its targets are all the open books
  const single = info.singleBook === true;
  /** more targets for the same book, and "every method that fits, merged" (issue 26): the run is then a pair plan (state/maxlink.ts pairPlan) */
  const [extra, setExtra] = useState<readonly string[]>([]);
  /** how many methods run on the pair (V7 §3.8): the one chosen, several ticked, or every one that fits (the planner's choice) */
  const [methodMode, setMethodMode] = useState<"one" | "several" | "auto">("one");
  const [ticked, setTicked] = useState<readonly PairEngineId[]>(["headings", "dibur-hamatchil"]);
  const multiEligible = mode === "pair" && !single && engine !== "pattern";
  const methods = multiEligible && methodMode !== "one" ? methodMode : "one";
  // ticked books that were closed, or became the book in a reader, no longer count
  const live = extra.filter((k) => store.books.value.has(k) && k !== s && k !== t);
  const targets = [...new Set([t, ...live].filter((k): k is string => !!k && k !== s))];
  const multi = multiEligible && (live.length > 0 || methods !== "one");
  /** the methods of a pair plan, and why each runs: what the form shows before the run */
  const pairPlan = useMemo(() => (multi && s && targets.length ? store.maxLink.pairPlan(s, targets, methods === "auto" ? undefined : methods === "several" ? ticked : [engine as PairEngineId], engine === "footnotes" ? "notes" : undefined) : null), [multi, s, targets.join(), methods, ticked, engine]);
  const ready = single ? !!s : mode === "pair" ? (multi ? !!pairPlan?.steps.length : !!s && !!t && s !== t) : !!batchSource;
  const preview = useMemo(() => {
    const src = sources.find((x) => x.info.id === batchSource);
    if (mode !== "batch" || !src) return [];
    return pairByTitle(src.books.map((b) => store.refOf(b.key)), [...store.books.value.values()].map((b) => store.refOf(b.key)));
  }, [mode, batchSource, sources]);
  const paired = preview.filter((p) => p.target).length;
  const advanced = store.prefs.advanced.value;
  /** settings per engine, kept while the form is open so switching engines does not lose them */
  const [formValues, setFormValues] = useState<Partial<Record<EngineId, FormValues>>>({});
  const values = formValues[engine] ?? defaultFormValues(engine);
  // outside advanced mode only the essential options (a pattern) count; the rest run at their defaults
  const check = useMemo(() => toEngineOptions(engine, values, advanced ? "all" : "essential"), [engine, values, advanced]);
  const invalid = Object.keys(check.errors).length > 0;
  const onOption = (key: string, v: string | number | boolean) => setFormValues((all) => ({ ...all, [engine]: { ...(all[engine] ?? values), [key]: v } }));

  const start = async () => {
    const options = check.options;
    if (multi) {
      if (!pairPlan) return;
      const label = `${store.refOf(s!).title} מול ${targets.map((k) => store.refOf(k).title).join(", ")}`;
      if (await store.maxLink.run(pairPlan, label, Object.keys(options).length ? { engineOptions: { [engine]: options } } : {})) onDone();
      return;
    }
    const ok = single ? await store.suggestions.runCitations(s!, options) : mode === "pair" ? await store.suggestions.runEngine(engine, s!, t!, options) : await store.suggestions.runBatch(engine, batchSource, options);
    if (ok) onDone();
  };
  return (
    <div class="builder">
      <h3 style="margin:0">קישור אוטומטי</h3>
      <div class="filters" style="padding:0" role="radiogroup" aria-label="מה לקשר" onKeyDown={rovingKeys}>
        <button class="chip" role="radio" aria-checked={mode === "pair"} tabIndex={rovingTabIndex(mode === "pair")} onClick={() => setMode("pair")}>שני ספרים</button>
        <button class="chip" role="radio" aria-checked={mode === "batch"} tabIndex={rovingTabIndex(mode === "batch")} onClick={() => (setMode("batch"), (info.noBatch || single) && setEngine("headings"))} title="אצווה מתאימה לפירושים ('X על Y'); הערות שוליים ותבנית מקשרים זוג אחד בכל פעם">ספרים רבים (אצווה)</button>
        <button class="chip" role="radio" aria-checked={mode === "maxlink"} tabIndex={rovingTabIndex(mode === "maxlink")} onClick={() => setMode("maxlink")} title="כל השיטות המתאימות על כל הספרים שבחרתם, בתוצאה אחת">קישור מרבי</button>
      </div>
      {mode === "maxlink" ? <MaxLinkForm onDone={onDone} onCancel={onCancel} /> : <>
      <label class="field">
        שיטה
        <select value={engine} onChange={(e) => setEngine(e.currentTarget.value as EngineId)}>
          {ENGINES.filter((e) => mode === "pair" || (!e.noBatch && !e.singleBook)).map((e) => (
            <option key={e.id} value={e.id}>{e.title}</option>
          ))}
        </select>
        <span class="muted">{info.description}</span>
      </label>
      {mode === "pair" ? (
        <>
          <div class={`end source${s ? " set" : ""}`}>
            <span class="side-badge source">{info.sourceRole}</span>
            <span>{s ? store.refOf(s).title : `בחרו ספר בחלונית "${store.roles.value.source.name}"`}</span>
          </div>
          {single ? (
            <div class="end target set">
              <span class="side-badge target">{info.targetRole}</span>
              <span>{`${store.books.value.size.toLocaleString("he")} ספרים פתוחים — לא צריך לבחור יעד`}</span>
            </div>
          ) : (
            <div class={`end target${t ? " set" : ""}`}>
              <span class="side-badge target">{info.targetRole}</span>
              <span>{t ? store.refOf(t).title : `בחרו ספר בחלונית "${store.roles.value.target.name}"`}</span>
            </div>
          )}
          <p class="muted role-note">{roleNote(roleKindOf(engine))}</p>
          {multiEligible && (
            <>
              <details class="held more-targets">
                <summary>עוד ספרים שהספר מקושר אליהם (לא חובה){live.length > 0 && ` · נבחרו ${live.length.toLocaleString("he")}`}</summary>
                <BookChecklist label="עוד ספרים מקושרים" selected={live} onChange={setExtra} exclude={[s, t]} />
              </details>
              <div class="filters" style="padding:0" role="radiogroup" aria-label="כמה שיטות" onKeyDown={rovingKeys}>
                {(["one", "several", "auto"] as const).map((m) => (
                  <button key={m} class="chip" role="radio" aria-checked={methods === m} tabIndex={rovingTabIndex(methods === m)} onClick={() => setMethodMode(m)}>
                    {METHOD_MODE[m]}
                  </button>
                ))}
              </div>
              {methods === "several" && (
                <fieldset class="ml-engines">
                  <legend>השיטות שירוצו</legend>
                  {PICKABLE.map((e) => (
                    <label key={e} class="check">
                      <input type="checkbox" checked={ticked.includes(e)} onChange={(ev) => setTicked((p) => (ev.currentTarget.checked ? [...p, e] : p.filter((x) => x !== e)))} />
                      <span>{ENGINES.find((x) => x.id === e)!.title}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              {/* which methods will run, and why: the plan itself (V7 §3.8) */}
              {pairPlan && (
                <ul class="problems" aria-label="מה ירוץ">
                  {pairPlan.steps.length ? (
                    pairPlan.steps.map((st) => (
                      <li key={st.id} class="info">
                        <span><b>{ENGINES.find((x) => x.id === st.engine)?.title}</b>{st.kind === "pair" && ` ← ${st.target.title}`}: {st.why}</span>
                      </li>
                    ))
                  ) : (
                    <li class="warning"><span>אף שיטה לא מתאימה לזוג הזה. בחרו "שיטה אחת", או שיטות אחרות.</span></li>
                  )}
                </ul>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <label class="field">
            הקובץ או המסד שבו נמצאים הפירושים
            <select value={batchSource} onChange={(e) => setBatchSource(e.currentTarget.value)}>
              {sources.map((x) => (
                <option key={x.info.id} value={x.info.id}>{sourceNameText(x.info.label)} ({x.books.length} ספרים)</option>
              ))}
            </select>
            <span class="muted">כל ספר מקושר לספר שבשמו ("… על בראשית" ← בראשית), מבין כל הספרים הפתוחים.</span>
          </label>
          {preview.length > 0 && (
            <details class="held" open={preview.length <= 12}>
              <summary>זוהו {paired} מתוך {preview.length} ספרים</summary>
              <ul class="problems" style="margin-top:6px">
                {preview.map((p) => (
                  <li key={p.source.key} class={p.target ? "info" : "warning"}>
                    <span>{p.source.title} {p.target ? `← ${p.target.title}` : `— ${p.reason}`}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <EssentialOptions engine={engine} values={values} check={check} onChange={onOption} />
      {/* the filter is the run's, on every path (#40 A1): its preview too (#42 C16) — a pair's source, or the commentaries of a batch */}
      <SourceFilterPreviewBox engine={engine} books={mode === "pair" ? (s ? [s] : []) : preview.filter((p) => p.target).map((p) => p.source.key)} options={check.options} />
      {methods !== "one" && multi && <p class="muted" style="margin:0;font-size:var(--fs-sm)">ההגדרות שלמעלה הן של "{info.title}"; השיטות האחרות רצות בהגדרות ברירת המחדל שלהן.</p>}
      {advanced ? (
        <EngineOptions
          engine={engine}
          values={values}
          check={check}
          onChange={onOption}
          onReset={() => setFormValues((all) => ({ ...all, [engine]: defaultFormValues(engine) }))}
        />
      ) : (
        <button class="adv-link" onClick={() => (store.prefs.advanced.value = true)}>הגדרות השיטה (מצב מתקדם)</button>
      )}
      <p class="muted" style="margin:0;font-size:var(--fs-sm)">
        הכלי רק מציע. שום קישור לא נוצר בלי אישור שלכם, וכל אישור אפשר לבטל.
      </p>
      <div class="row">
        <button class="btn filled" disabled={!ready || invalid || !!store.task.value || (mode === "batch" && !paired)} onClick={start} title={invalid ? "יש הגדרה לא תקינה בהגדרות השיטה" : undefined}>
          <Icon name="oz_link_search" size={18} />
          חיפוש התאמות
        </button>
        {onCancel && <button class="btn text" onClick={onCancel}>ביטול</button>}
      </div>
      </>}
    </div>
  );
}

function BatchSummary() {
  const store = useStore();
  const rows = store.suggestions.run.value?.batch;
  if (!rows) return null;
  const failed = store.suggestions.failedBatchBooks();
  return (
    <>
    {failed.length > 0 && (
      <div class="row" style="padding:0 6px 6px">
        <span class="grow muted">{failed.length === 1 ? `ספר אחד לא קושר: ${failed[0]}.` : `${failed.length.toLocaleString("he")} ספרים לא קושרו.`} הסיבה בסיכום לפי ספר.</span>
        <button class="btn outlined" disabled={!!store.task.value} onClick={() => void store.suggestions.rerunFailed()} title="מריץ שוב רק את הספרים שנכשלו או שלא הגיעו אליהם; ההצעות וההחלטות של השאר נשמרות">
          הרצה חוזרת לספרים שנכשלו
        </button>
      </div>
    )}
    <details class="held" style="margin:0 6px 6px">
      <summary>סיכום לפי ספר ({rows.length})</summary>
      <table class="sug-table" style="margin-top:6px" aria-label="סיכום לפי ספר">
        <thead>
          <tr><th>ספר</th><th>הצעות</th><th>ודאיות</th><th>גבוהות</th><th>לבדיקה</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.source.key} title={r.problem ?? (r.target ? `← ${r.target.title}` : "")}>
              <td>{r.source.title}{r.problem && <div class="muted">{r.problem}</div>}</td>
              <td>{r.suggestions.toLocaleString("he")}</td>
              <td>{r.certain.toLocaleString("he")}</td>
              <td>{r.high.toLocaleString("he")}</td>
              <td>{r.review.toLocaleString("he")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
    </>
  );
}

/* ---------------- table ---------------- */

const PAGE = 300;

function TableView() {
  const store = useStore();
  const run = store.suggestions.run.value!;
  const st = store.suggestions.state.value;
  const c = store.suggestions.counts.value;
  const [filter, setFilter] = useState<SuggestionFilter>({ state: "pending" });
  const conf = filter.confidence ?? "all";
  const state = filter.state ?? "all";
  /** one filter changed ("" or "all": that filter off), the list from its first page */
  const narrow = (k: keyof SuggestionFilter, v: string) => (setFilter((f) => ({ ...f, [k]: v === "all" || v === "" ? undefined : v })), setShown(PAGE));
  const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const ordered = store.suggestions.ordered.value;
  const sortOrder = store.suggestions.sortOrder.value;
  const to = (s: Suggestion) => store.suggestions.display(s).to;
  const rows = useMemo(() => ordered.filter((s) => suggestionMatches(s, filter, st.get(s.id)!, to)), [ordered, filter, st]);
  const facets = useMemo(() => suggestionFacets(ordered, to), [ordered]);
  useEffect(() => setSel(new Set()), [filter, run, sortOrder]);
  const decided = [...sel].some((id) => st.get(id) === "approved" || st.get(id) === "rejected");
  // the lines of the shown rows, for the start of each line's text (audit F17)
  useEffect(() => void store.suggestions.loadPreviews(rows.slice(0, shown)), [rows, shown]);
  const certain = c.pending ? store.suggestions.pendingAtLeast("certain").length : 0;
  // the database's links were not read: what is "pending" may exist in the library (review C13)
  const unread = !!run.dbLinksUnread?.length;

  return (
    <>
      {/* the two filter rows share a line where the panel is wide (#41 B23) */}
      <div class="sug-filters">
      <div class="filters">
        {(["all", "certain", "high", "possible", "ambiguous"] as const).map((k) =>
          k === "all" || c[k] ? (
            <button key={k} class={`chip${k !== "all" ? ` conf-${k}` : ""}`} aria-pressed={conf === k} onClick={() => narrow("confidence", k)} title={k === "all" ? undefined : CONFIDENCE_HINT[k]}>
              {k === "all" ? "כל הוודאויות" : CONFIDENCE_LABELS[k]} {k !== "all" && <span class="count">{c[k].toLocaleString("he")}</span>}
            </button>
          ) : null,
        )}
      </div>
      <div class="filters">
        {(["pending", "approved", "rejected", "exists", "all"] as const).map((k) =>
          k === "all" || c[k] ? (
            <button key={k} class="chip" aria-pressed={state === k} onClick={() => narrow("state", k)}>
              {k === "all" ? "הכול" : STATE_LABEL[k]} {k !== "all" && <span class="count">{c[k].toLocaleString("he")}</span>}
            </button>
          ) : null,
        )}
        <SortSelect onChange={() => setShown(PAGE)} />
      </div>
      </div>
      {/* method, target book, connection type: only where the run holds more than one */}
      {(facets.engines.length > 1 || facets.books.length > 1 || facets.types.length > 1) && (
        <div class="filters sug-facets" style="padding-top:0">
          <Facet label="שיטה" all="כל השיטות" value={filter.engine} pairs={facets.engines} name={(e) => ENGINES.find((x) => x.id === e)?.title ?? e} onChange={(v) => narrow("engine", v)} />
          <Facet label={store.roles.value.target.name} all="כל הספרים" value={filter.book} pairs={facets.books} name={(b) => b} onChange={(v) => narrow("book", v)} />
          <Facet label="סוג הקשר" all="כל הסוגים" value={filter.type} pairs={facets.types} name={(t) => typeShown(parseConnectionType(t).type)} onChange={(v) => narrow("type", v)} />
        </div>
      )}
      <div class="row bulk">
        <button class="btn filled" disabled={!certain || unread} onClick={() => store.suggestions.approve(store.suggestions.pendingAtLeast("certain"))} title={unread ? "מושבת: הקישורים שכבר יש במסד לא נקראו (קריאה חוזרת למעלה)" : "מאשר רק הצעות שהכלי בטוח בהן לגמרי"}>
          <Icon name="oz_link_check" size={18} />
          אישור כל הוודאיות ({certain.toLocaleString("he")})
        </button>
        {sel.size > 0 && (
          <>
            <button class="btn tonal" onClick={() => (store.suggestions.approve([...sel]), setSel(new Set()))}>אישור {sel.size}</button>
            <button class="btn text danger" onClick={() => (store.suggestions.reject([...sel]), setSel(new Set()))}>דחייה</button>
            {decided && <button class="btn text" onClick={() => (store.suggestions.reset([...sel]), setSel(new Set()))} title="מבטל את ההחלטה על ההצעות שנבחרו: אישור או דחייה">החזרה להמתנה</button>}
          </>
        )}
        <BulkApprove />
      </div>
      <div class="sug-wrap">
      <table class="sug-table" aria-label="הצעות">
        <thead>
          <tr>
            <th>
              <label class="hit">
                <input type="checkbox" aria-label="בחירת הכול בעמוד" checked={rows.length > 0 && rows.slice(0, shown).every((r) => sel.has(r.id))} onChange={(e) => setSel(e.currentTarget.checked ? new Set(rows.slice(0, shown).map((r) => r.id)) : new Set())} />
              </label>
            </th>
            <th>שורה</th>
            <th>אל</th>
            <th class="col-meta">שיטה</th>
            <th class="col-meta">סוג</th>
            <th>ודאות</th>
            <th><span class="sr-only">החלטה</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, shown).map((s) => (
            <SugRow key={s.id} s={s} state={st.get(s.id)!} showScore={sortOrder === "worst" || sortOrder === "best"} checked={sel.has(s.id)} onCheck={(on) => setSel((p) => { const n = new Set(p); on ? n.add(s.id) : n.delete(s.id); return n; })} />
          ))}
        </tbody>
      </table>
      </div>
      {rows.length > shown && (
        <div style="padding:8px;text-align:center">
          <button class="btn outlined" onClick={() => setShown(shown + PAGE)}>הצגת עוד ({(rows.length - shown).toLocaleString("he")})</button>
        </div>
      )}
      {!rows.length && <p class="empty">אין הצעות שמתאימות לסינון.</p>}
    </>
  );
}

function SugRow({ s, state, checked, onCheck, showScore }: { s: Suggestion; state: SuggestionState; checked: boolean; onCheck: (on: boolean) => void; showScore: boolean }) {
  const store = useStore();
  const end = (l: number, e?: number) => (e !== undefined && e > l ? `${l + 1}–${e + 1}` : `${l + 1}`);
  store.lines.tick.value; // re-render when the previews load
  // read from the user's book (audit F18), with the start of the target line's text (audit F17)
  const v = store.suggestions.display(s);
  const snippet = store.suggestions.snippet(v.to);
  // the target's line number: the place name alone repeats down a chapter of a book without verse headings (issue 12);
  // a cited span belongs to the record's own target, which is the displayed one unless the row is shown reversed
  const place = placeText(v.to, v.reversed ? undefined : s);
  // a merged (max-link) suggestion carries every method that found it
  const engineText = (("engines" in s && Array.isArray(s.engines) ? (s.engines as readonly string[]) : [s.engine]) as readonly string[]).map((e) => ENGINES.find((x) => x.id === e)?.title ?? e).join(" + ");
  const typeText = typeShown(parseConnectionType(s.declaredType).type);
  // on a focused row (V7 §3.11): Enter shows it in the readers; A / R / U decide, as in the one-at-a-time views
  const rowKey = (e: KeyboardEvent, id: string) => {
    const act = DECIDE_KEYS[e.key.toLowerCase()] ?? (e.key === "Enter" || e.key === " " ? "show" : null);
    if (!act) return;
    e.preventDefault();
    if (act === "show") return store.suggestions.show(id);
    // a decided row may leave the filter: the focus goes on to the next one
    const row = e.currentTarget as HTMLElement;
    const next = (row.nextElementSibling ?? row.previousElementSibling) as HTMLElement | null;
    if (act === "approve") store.suggestions.approve([id]);
    else store.suggestions[act]([id]);
    requestAnimationFrame(() => !row.isConnected && next?.isConnected && next.focus());
  };
  return (
    <tr
      class={`st-${state}`}
      tabIndex={0}
      onClick={() => store.suggestions.show(s.id)}
      onKeyDown={(e) => e.target === e.currentTarget && !e.ctrlKey && !e.metaKey && !e.altKey && rowKey(e, s.id)}
      title={[`ציון ${scorePercent(s)}`, ...s.reasons.map((r) => r.text)].join(" · ")}
    >
      <td onClick={(e) => e.stopPropagation()}>
        {/* the label is the hit area: the bare checkbox is 13px (WCAG 2.5.8 asks 24) */}
        <label class="hit">
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.currentTarget.checked)} aria-label={`בחירת ההצעה לשורה ${v.from.line + 1}: ${v.toLabel}, ${place}`} />
        </label>
      </td>
      <td>{(store.suggestions.run.value?.batch || store.suggestions.run.value?.maxlink) && <span class="muted">{v.from.book.title} </span>}{end(v.from.line, v.from.end)}</td>
      <td class="to">
        <div>{v.toLabel}</div>
        <div class="where muted">{place}</div>
        {/* narrow: the method and the type under the target; wide (a container query): their own columns */}
        <div class="meta-inline muted" title={`${engineText} · ${typeText}`}>{engineText} · {typeText}</div>
        {snippet && <div class="snippet muted">{snippet}</div>}
      </td>
      <td class="col-meta">{engineText}</td>
      <td class="col-meta">{typeText}</td>
      <td>
        <span class={`conf conf-${s.confidence}`} title={s.confidence === "none" ? undefined : CONFIDENCE_HINT[s.confidence]}>{CONFIDENCE_LABELS[s.confidence]}</span>
        {/* the numeric score, when the list is sorted by it: inside a level the order is by this number */}
        {showScore && <span class="muted score"> {scorePercent(s)}</span>}
        {s.warnings.length > 0 && <Icon name="fl_warning" size={14} label={s.warnings.map((w) => w.text).join(" ")} />}
        {/* the row's decision, which the eye reads from its colour */}
        {state !== "pending" && <span class="sr-only">, {STATE_LABEL[state]}</span>}
      </td>
      <td onClick={(e) => e.stopPropagation()} class="acts">
        <Decide s={s} state={state} what={`ההצעה לשורה ${end(v.from.line, v.from.end)}`} />
      </td>
    </tr>
  );
}

/** Approve / reject on a table row. `what` names the suggestion: every row has the same two buttons. */
function Decide({ s, state, what }: { s: Suggestion; state: SuggestionState; what: string }) {
  const store = useStore();
  if (state === "exists") return <span class="muted">{STATE_LABEL.exists}</span>;
  /**
   * A decided row leaves the "pending" filter, and its button with it: focus goes on to the same
   * button of the next row, so the keyboard user decides the next one without finding the table again.
   */
  const decide = (e: MouseEvent, act: () => void) => {
    const btn = e.currentTarget as HTMLElement;
    const row = btn.closest("tr");
    const next = (row?.nextElementSibling ?? row?.previousElementSibling) as HTMLElement | null;
    act();
    requestAnimationFrame(() => {
      if (!row || row.isConnected || !next?.isConnected) return;
      (next.querySelector<HTMLElement>(`[data-decide="${btn.dataset.decide}"]`) ?? next).focus();
    });
  };
  return (
    <span class="decide">
      <button class="icon-btn" data-decide="approve" aria-pressed={state === "approved"} onClick={(e) => decide(e, () => (state === "approved" ? store.suggestions.reset([s.id]) : store.suggestions.approve([s.id])))} title="אישור" aria-label={`אישור ${what}`}>
        <Icon name="oz_check" size={18} />
      </button>
      <button class="icon-btn" data-decide="reject" aria-pressed={state === "rejected"} onClick={(e) => decide(e, () => (state === "rejected" ? store.suggestions.reset([s.id]) : store.suggestions.reject([s.id])))} title="דחייה" aria-label={`דחיית ${what}`}>
        <Icon name="oz_cross" size={18} />
      </button>
    </span>
  );
}

/* ---------------- inline / card ---------------- */

/** One suggestion at a time; `standalone` = outside the workspace (the guided flow), where no reader shows its two ends. */
export function StepView({ card, standalone }: { card: boolean; standalone?: boolean }) {
  const store = useStore();
  const run = store.suggestions.run.value!;
  const st = store.suggestions.state.value;
  const list = store.suggestions.ordered.value;
  const curId = store.suggestions.current.value;
  const idx = Math.max(0, list.findIndex((s) => s.id === curId));
  const s = list[idx];

  // the neighbour in the SORTED list (the sort order of the table applies here too)
  const go = (dir: 1 | -1, pendingOnly = false) => {
    const id = store.suggestions.neighbour(dir, pendingOnly);
    if (id) store.suggestions.show(id);
  };
  useEffect(() => {
    if (s) store.suggestions.show(s.id);
  }, []);
  /*
   * The review keys act only when the card ITSELF has the focus (V7 PR3/PR4 review, finding 5), never with a modifier: they were
   * global, so a letter typed while a <summary>, a dialog or a row of another region had the focus decided the shown suggestion —
   * and "ו" takes an approval back with its links (B22). A control inside the card keeps its own keys: Enter on a focused button
   * presses THAT button (UX review #1). Clicking the card's text focuses it (tabIndex).
   */
  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !s) return;
    const k = e.key.toLowerCase();
    if (k === "a" || k === "ש") (e.preventDefault(), store.suggestions.approve([s.id]), go(1, true));
    else if (k === "r" || k === "delete" || k === "ר") (e.preventDefault(), store.suggestions.reject([s.id]), go(1, true));
    else if (k === "u" || k === "ו") (e.preventDefault(), store.suggestions.reset([s.id]));
    else if (k === "n" || k === "מ") (e.preventDefault(), go(1, true));
    else if (k === "arrowleft" || k === "j") (e.preventDefault(), go(1));
    else if (k === "arrowright" || k === "k") (e.preventDefault(), go(-1));
  };
  /** a decision button that the decision disabled or removed would drop the focus to the page, where the keys no longer act: back to the card */
  const keepFocus = (e: MouseEvent) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const card = btn.closest<HTMLElement>(".step-card");
    requestAnimationFrame(() => (!btn.isConnected || btn.disabled) && card?.isConnected && card.focus({ preventScroll: true }));
  };
  if (!s) return <p class="empty">אין הצעות.</p>;
  const state = st.get(s.id)!;

  return (
    <div class="builder step-card" tabIndex={0} role="group" aria-label="ההצעה הנוכחית" aria-keyshortcuts="A R U N" onKeyDown={onKey}>
      <div class="row">
        <button class="icon-btn" onClick={() => go(-1)} disabled={idx === 0} aria-label="הקודמת" title="הקודמת (→)">
          <Icon name="fl_chevron_down" size={18} class="rot-left" />
        </button>
        <span class="grow" style="text-align:center">
          {(idx + 1).toLocaleString("he")} מתוך {list.length.toLocaleString("he")} · <span class={`conf conf-${s.confidence}`}>{CONFIDENCE_LABELS[s.confidence]}</span> <span class="muted">({scorePercent(s)})</span> · {STATE_LABEL[state]}
        </span>
        <button class="icon-btn" onClick={() => go(1)} disabled={idx === list.length - 1} aria-label="הבאה" title="הבאה (←)">
          <Icon name="fl_chevron_down" size={18} class="rot-right" />
        </button>
      </div>
      <SortSelect />
      {card && <CardTexts s={s} />}
      {!card && (
        <div class="end source set">
          <span class="side-badge source">{placeText(s.source)}</span>
          <span>← {s.heRef2} · {placeText(s.target, s)}</span>
        </div>
      )}
      <ul class="problems">
        {s.reasons.map((r) => (
          <li key={r.code} class="info"><Icon name="oz_check" size={16} /><span>{r.text}</span></li>
        ))}
        {s.warnings.map((r) => (
          <li key={r.code} class="warning"><Icon name="fl_warning" size={16} /><span>{r.text}</span></li>
        ))}
      </ul>
      {card && s.alternatives.length > 0 && (
        <details class="held">
          <summary>מועמדים חלופיים ({s.alternatives.length})</summary>
          <ul class="link-list" style="padding:6px 0 0">
            {s.alternatives.map((a, i) => (
              <li key={i} class="link-item" {...activatable(() => store.reveal("target", a.target.book.key, a.target.line))}>
                <span>שורה {a.target.line + 1}{a.target.end !== undefined ? `–${a.target.end + 1}` : ""} · ציון {Math.round(a.score * 100)}</span>
                <span class="muted" style="grid-column:1/-1">{a.reasons.map((r) => r.text).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div class="row">
        <button class="btn filled" onClick={(e) => (store.suggestions.approve([s.id]), go(1, true), keepFocus(e))} disabled={state === "approved" || state === "exists"}>
          <Icon name="oz_check" size={18} />
          אישור <kbd>A</kbd>
        </button>
        <button class="btn outlined" onClick={(e) => (store.suggestions.reject([s.id]), go(1, true), keepFocus(e))} disabled={state === "rejected"}>
          <Icon name="oz_cross" size={18} />
          דחייה <kbd>R</kbd>
        </button>
        {(state === "approved" || state === "rejected") && <button class="btn text" onClick={(e) => (store.suggestions.reset([s.id]), keepFocus(e))}>החזרה להמתנה <kbd>U</kbd></button>}
        <span class="grow" />
        <button class="btn text" onClick={() => go(1, true)}>לממתינה הבאה <kbd>N</kbd></button>
      </div>
      {!standalone && <p class="muted" style="margin:0;font-size:var(--fs-sm)">שני צדי ההצעה מוצגים ומסומנים בחלוניות הספרים.</p>}
    </div>
  );
}

/** One of the table's choice filters (method, target book, type), shown only when the run holds more than one value. */
function Facet<K extends string>({ label, all, value, pairs, name, onChange }: { label: string; all: string; value: K | undefined; pairs: [K, number][]; name: (k: K) => string; onChange: (v: string) => void }) {
  if (pairs.length < 2) return null;
  return (
    <label class="sort-select">
      <span>{label}</span>
      <select aria-label={`סינון לפי ${label}`} value={value ?? ""} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="">{all}</option>
        {pairs.map(([k, n]) => (
          <option key={k} value={k}>{name(k)} ({n.toLocaleString("he")})</option>
        ))}
      </select>
    </label>
  );
}

/** The sort order of the suggestions (issue 8): one choice for the table and the one-at-a-time views. */
function SortSelect({ onChange }: { onChange?: () => void }) {
  const store = useStore();
  return (
    <label class="sort-select">
      <span>מיון</span>
      <select aria-label="מיון ההצעות" value={store.suggestions.sortOrder.value} onChange={(e) => (store.suggestions.setSort(e.currentTarget.value as SuggestionSort), onChange?.())}>
        {SUGGESTION_SORTS.map((o) => (
          <option key={o.id} value={o.id}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

/** The engine's score (0..1) as the percent the reviewer reasons in. */
const scorePercent = (s: Suggestion): string => `${Math.round(s.score * 100)}%`;

/**
 * A line's text for the card, with the words the engine matched marked: underlined and tinted (never colour alone), and
 * announced ("מילים שהותאמו") for a screen reader. A line with no known words is shown as it was.
 */
function LineText({ book, line, span }: { book: string; line: number; span: MatchedSpan | undefined }) {
  const store = useStore();
  store.lines.tick.value;
  const l = store.lines.line(book, line);
  if (!l) return <>…</>;
  const p = splitMatched(l.anchorText, span);
  if (!p) return <>{plainText(l.anchorText)}</>;
  return (
    <>
      {p.clippedBefore && "… "}
      {p.before}
      <span class="sr-only">מילים שהותאמו: </span>
      <mark class="match-hl">{p.match}</mark>
      {p.after}
      {p.clippedAfter && " …"}
    </>
  );
}

function CardTexts({ s }: { s: Suggestion }) {
  return (
    <>
      <div class="end source set">
        <span class="side-badge source">{s.source.book.title} · {placeText(s.source)}</span>
        <span class="snip" style="-webkit-line-clamp:6"><LineText book={s.source.book.key} line={s.source.line} span={s.matched?.source} /></span>
      </div>
      <div class="end target set">
        <span class="side-badge target">{s.heRef2} · {placeText(s.target, s)}</span>
        <span class="snip" style="-webkit-line-clamp:6"><LineText book={s.target.book.key} line={s.target.line} span={s.matched?.target} /></span>
      </div>
      {(s.matched?.source || s.matched?.target) && (
        <p class="muted match-legend">
          <span class="match-hl">מסומן</span> = המילים שהכלי התאים בין שתי השורות
        </p>
      )}
    </>
  );
}
