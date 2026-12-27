// The dialog that stands before a game: "Do you want to begin?", "Continue this game?" for a game link, and the error
// for a link that does not work. A modal dialog: focus moves in, Tab stays inside, focus returns to where it was.
// Escape, a click on the backdrop beside the panel and the "keep" button close the dialog only when a game is already running
// (`onCancel`); otherwise there is nothing to go back to.
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Side } from '../game/board-state';
import { DEFAULT_VARIANT, campsOf, moveLimit, rowsOf } from '../game/variant';
import { defaultStartPly } from '../game/continuation';
import type { BoardRows, JumpRule, Player, Variant } from '../game/variant';
import type { GameMode, StartChoice } from '../app/start-choice';
import { RULES, changedRules, choiceMoveLimit, resetRules, ruleApplies, summaryItems, variantOfChoice, variantWithRule } from '../app/start-rules';
import type { RuleDef } from '../app/start-rules';
import { sideToMove } from '../game/board-state';
import { useNetSelection } from '../app/net-selection';
import type { NetSelectionStore } from '../app/net-selection';
import { evaluateSelection } from '../engines/net/selection';
import type { SelectionEvaluation } from '../engines/net/selection';
import { listDefinitions } from '../engines/registry';
import { NetWarnings } from './net-warnings';
import { StepControl } from './StepControl';
import { hrefFor } from './Chrome';
import { Icon } from './primitives';
import { DialogLanguageRow } from './LanguageToggle';
import { useT } from './texts';
import type { TextKey } from './texts';
import { useDialog } from './useDialog';
import './start-dialog.css';

export type StartDialogModel =
  | {
      kind: 'begin';
      /** What the dialog shows first: the last choice of this person, or the default. */
      initial: StartChoice;
      /** `humanBegins` answers "Do you want to begin?"; it counts for the two-player mode only. */
      onStart: (choice: StartChoice, humanBegins: boolean) => void;
      /** The selection of the net engines: when the selected net engine or model cannot play the variant chosen here, the dialog says so. */
      net?: NetSelectionStore;
      /*
       * The ways out of the dialog (design variant A, approved on 2026-12-27). The dialog itself offers "Info" and "Benchmark"; the parts that differ per build come in as slots,
       * because this file is eager in every build and must import neither `online-shell/` nor `online-link/`.
       */
      /** Below the game mode: the row to the online lobby (network build). */
      onlineRow?: React.ReactNode;
      /** At the end: the link to the network version (offline build with its address). */
      appLink?: React.ReactNode;
      /** At the end, after "Benchmark": the privacy notice (network build). */
      privacyLink?: React.ReactNode;
      /** A plain click on one of the links of this dialog, before the browser follows it; `external` for a link that leaves the app. */
      onFollowLink?: (external: boolean) => void;
    }
  | {
      kind: 'link';
      ply: number;
      /** The jump rule of the linked game when it is not the standard one: the dialog names it. */
      jump?: JumpRule | undefined;
      sideToMove: Side;
      /** The side that the link names as the human's, if it does; this one gets the first focus. */
      preferred?: Side | undefined;
      /** The two-player buttons "Continue as the side on move" and "... the other side"; absent for a link of three players, which has no such seating. With `steps` the second argument is the chosen ply. */
      onContinueAs?: ((humanSide: Side, ply: number) => void) | undefined;
      /**
       * The step control: the history of the link, so that the player chooses the ply to continue from (UI spec, "StartDialog in the eager shell"). Absent for a link of three players and where no step control is wanted:
       * the dialog is then as before.
       */
      steps?: { moves: readonly number[] } | undefined;
      /** "Two players on this device"; with `steps` the argument is the chosen ply. */
      onTwoPlayers?: ((ply: number) => void) | undefined;
      /**
       * The online part: a render prop that gets the chosen ply and returns the parts that the dialog places (UI spec, "StartDialog in the eager shell", item 2). It imports nothing of the online mode; an offline
       * build and a tier that has not loaded pass none. `source` stands above the position, `notice` between the position and the choices, `challenge` after "Two players on this device".
       */
      online?: ((ply: number) => OnlineParts) | undefined;
      onNew: () => void;
      /** The variant of the linked game and the selection of the net engines: the dialog warns when the selected net or model cannot play it. */
      variant?: Variant | undefined;
      net?: NetSelectionStore | undefined;
    }
  | { kind: 'broken'; reason: 'moves' | 'link'; onNew: () => void };

export interface OnlineParts {
  source?: React.ReactNode;
  notice?: React.ReactNode;
  challenge?: React.ReactNode;
}

export interface StartDialogProps {
  model: StartDialogModel;
  /** Present when a game is running: Escape, a click on the backdrop and the "keep" button close the dialog and leave that game alone. */
  onCancel?: (() => void) | undefined;
}

/** The ply that the step control starts at: the length of the history, one less when that position has an outcome (the game spec, "Continuing a position"); the length of the link without the control. */
function defaultPly(model: StartDialogModel): number {
  if (model.kind !== 'link') return 0;
  return model.steps ? defaultStartPly({ moves: model.steps.moves, variant: model.variant ?? DEFAULT_VARIANT }) : model.ply;
}

/**
 * The choice is state of the begin dialog and is read once, from `model.initial`. The key makes the dialog of another kind (link, broken) and the begin
 * dialog different instances: App turns the first into the second without unmounting, and the state would keep the link fallback (4 rows), which
 * "Start" then saved as a choice.
 */
export function StartDialog(props: StartDialogProps): React.JSX.Element {
  return <StartDialogBody key={props.model.kind} {...props} />;
}

function StartDialogBody({ model, onCancel }: StartDialogProps): React.JSX.Element {
  const { t } = useT();
  const { ref, onKeyDown } = useDialog<HTMLElement>({ onEscape: onCancel, focusKey: model.kind });

  const pressedInPanel = useRef(false);
  // the ply that the step control shows: the default of the history, and again the default when another link takes the dialog (the moves are another array)
  const stepMoves = model.kind === 'link' ? model.steps?.moves ?? null : null;
  const [pick, setPick] = useState<{ moves: readonly number[] | null; ply: number }>(() => ({ moves: stepMoves, ply: defaultPly(model) }));
  let ply = pick.ply;
  if (pick.moves !== stepMoves) {
    ply = defaultPly(model);
    setPick({ moves: stepMoves, ply });
  }
  const setPick2 = (next: number): void => setPick({ moves: stepMoves, ply: next });
  const [choice, setChoice] = useState<StartChoice>(() => (model.kind === 'begin' ? model.initial : DEFAULT_CHOICE_FALLBACK));
  const titleId = 'ml-start-title';
  const bodyId = 'ml-start-body';
  let title: string;
  let body: React.JSX.Element;
  let actions: React.JSX.Element;
  /** The begin dialog keeps "keep my game" and the language row below its sticky actions; the other dialogs end with the language row. */
  let tail: React.JSX.Element | null = null;

  if (model.kind === 'begin') {
    title = t('start_title');
    body = <p id={bodyId}>{t('start_lead')}</p>;
    actions = <BeginActions choice={choice} onStart={model.onStart} />;
    tail = (
      <div className="ml-start__tail">
        {onCancel && (
          <button type="button" className="ml-btn ml-btn--quiet" data-choice="begin-keep" onClick={onCancel}>
            {t('link_keep')}
          </button>
        )}
        <DialogLanguageRow />
        {model.appLink}
        <nav className="ml-start__more" aria-label={t('start_more_label')}>
          <a href={hrefFor('bench')}>{t('nav_bench')}</a>
          {model.privacyLink}
        </nav>
      </div>
    );
  } else if (model.kind === 'link') {
    title = t('link_title');
    const parts = model.online?.(ply);
    const steps = model.steps !== undefined;
    body = (
      <>
        {parts?.source}
        <p id={bodyId}>{t('link_info', { ply: model.ply, limit: moveLimit(model.variant ?? DEFAULT_VARIANT) })}</p>
        {model.jump === 'long' && <p data-testid="link-variant">{t('link_variant', { jump: t('start_jump_long') })}</p>}
        {model.variant && campsOf(model.variant) !== 'closed' && (
          <p data-testid="link-camps">{t('link_camps', { rule: t(CAMPS_LABEL[campsOf(model.variant)]) })}</p>
        )}
        {model.variant && <p data-testid="link-rows">{t('link_rows', { rows: rowsOf(model.variant) })}</p>}
        {model.steps && <StepControl moves={model.steps.moves} variant={model.variant ?? DEFAULT_VARIANT} ply={ply} onPly={setPick2} />}
        {parts?.notice}
        {model.onContinueAs && !steps && <p className="ml-hint">{t('link_as_hint')}</p>}
      </>
    );
    // with the step control the side on move is the one of the chosen ply; without it, the one of the link
    const toMove: Side = steps ? sideToMove(ply) : model.sideToMove;
    const other: Side = toMove === 0 ? 1 : 0;
    const focusSide: Side = model.preferred ?? toMove;
    const onContinueAs = model.onContinueAs;
    const asButton = (side: Side, choice: string): React.JSX.Element => (
      <button
        type="button"
        className={side === focusSide ? 'ml-btn ml-btn--primary' : 'ml-btn'}
        data-choice={choice}
        {...(side === focusSide ? { 'data-autofocus': true } : {})}
        onClick={() => onContinueAs?.(side, ply)}
      >
        {t(choice === 'link-side-to-move' ? 'link_as_mover' : 'link_as_other')}
      </button>
    );
    const engineButtons = (
      <>
        {onContinueAs && asButton(toMove, 'link-side-to-move')}
        {onContinueAs && asButton(other, 'link-other-side')}
      </>
    );
    const newAndKeep = (
      <>
        <button type="button" className="ml-btn" data-choice="link-new" onClick={model.onNew}>
          {t('link_new')}
        </button>
        {onCancel && (
          <button type="button" className="ml-btn ml-btn--quiet" data-choice="link-keep" onClick={onCancel}>
            {t('link_keep')}
          </button>
        )}
      </>
    );
    actions = steps ? (
      <>
        <div className="ml-start__group-choices">
          {engineButtons}
          {onContinueAs && <p className="ml-hint">{t('link_as_hint')}</p>}
        </div>
        {(model.onTwoPlayers || parts?.challenge) && (
          <div className="ml-start__group-choices">
            {model.onTwoPlayers && (
              <button type="button" className="ml-btn" data-choice="link-two" onClick={() => model.onTwoPlayers?.(ply)}>
                {t('link_two_players')}
              </button>
            )}
            {parts?.challenge}
          </div>
        )}
        {newAndKeep}
      </>
    ) : (
      <>
        {engineButtons}
        {parts?.challenge && <div className="ml-start__group-choices">{parts.challenge}</div>}
        {newAndKeep}
      </>
    );
  } else {
    title = t('bad_link_title');
    body = <p id={bodyId}>{t(model.reason === 'moves' ? 'bad_link_moves' : 'bad_link_body')}</p>;
    actions = (
      <>
        <button type="button" className="ml-btn ml-btn--primary" data-autofocus data-choice="broken-new" onClick={model.onNew}>
          {t('bad_link_new')}
        </button>
        {onCancel && (
          <button type="button" className="ml-btn ml-btn--quiet" data-choice="link-keep" onClick={onCancel}>
            {t('link_keep')}
          </button>
        )}
      </>
    );
  }

  return createPortal(
    // A press that starts and ends on the backdrop cancels; one that starts in the panel (a text selection dragged out) does not.
    <div
      className="ml-overlay ml-overlay--start"
      data-testid="start-backdrop"
      onPointerDown={(e) => {
        pressedInPanel.current = e.target !== e.currentTarget;
      }}
      onClick={(e) => {
        const fromBackdrop = !pressedInPanel.current && e.target === e.currentTarget;
        pressedInPanel.current = false;
        if (fromBackdrop && onCancel) onCancel();
      }}
    >
      <section
        ref={ref}
        className="ml-sheet ml-start"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-dialog={model.kind}
        onKeyDown={onKeyDown}
        onClick={(e) => {
          if (model.kind !== 'begin') return;
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // opens elsewhere: this page stays as it is
          const href = (e.target as Element).closest('a')?.getAttribute('href');
          if (href) model.onFollowLink?.(!href.startsWith('#'));
        }}
      >
        <div className="ml-sheet__head ml-start__head">
          <h2 className="ml-sheet__title" id={titleId}>{title}</h2>
          {model.kind === 'begin' && (
            <a className="ml-btn ml-btn--quiet ml-start__info" href={hrefFor('about')}>
              <Icon name="info" />
              <span>{t('nav_about')}</span>
            </a>
          )}
        </div>
        {body}
        {model.kind === 'begin' && <BeginChoices choice={choice} onChange={setChoice} net={model.net} onlineRow={model.onlineRow} />}
        {model.kind === 'begin' && model.net && <StartNetWarning store={model.net} variant={variantOfChoice(choice)} />}
        {model.kind === 'link' && model.net && model.variant && <StartNetWarning store={model.net} variant={model.variant} />}
        <div className="ml-start__actions" {...(model.kind === 'begin' && choice.mode === 'two' ? { 'data-two': '' } : {})}>{actions}</div>
        {tail ?? <DialogLanguageRow />}
      </section>
    </div>,
    document.body,
  );
}

/**
 * The warnings of the selected net engine for the variant of the game that is about to start (the choice above, or the link); starting
 * stays possible (the engine plays random moves). The store names the engine that plays (App resets it to the loaded one).
 */
function StartNetWarning({ store, variant }: { store: NetSelectionStore; variant: Variant }): React.JSX.Element {
  const { evaluation } = useNetSelection(store, variant);
  return <NetWarnings warnings={evaluation.warnings} live />;
}

// Only the dialogs of a link and of a broken link use this; they never read the size from it (the game of a link has its own size, 4 rows without t=).
const DEFAULT_CHOICE_FALLBACK: StartChoice = { jump: 'adjacent', camps: 'closed', rows: 4, ranking: 'first', mode: 'two', humanSeat: 0, engineSeat: 2 };

/** The short name of each foreign-corner rule (the labels of the radio group). */
const CAMPS_LABEL = { closed: 'start_camps_closed', 'pass-through': 'start_camps_pass', open: 'start_camps_open' } as const;

interface Option<T> {
  value: T;
  label: string;
  hint?: string;
  choice: string;
}

/** What an option of a rule shows when an engine cannot play it: `warn` (a selected net engine would move at random) or `unavailable` (no engine of this build plays it). */
type OptionState = 'warn' | 'unavailable';

/** A radio group that looks like a row of buttons (`seg`) or a list (`list`). Native radios: arrow keys, one tab stop, and the group is announced. */
function Radios<T extends string | number>(props: {
  legend: string;
  name: string;
  value: T;
  options: readonly Option<T>[];
  layout: 'seg' | 'list';
  onChange: (value: T) => void;
  /** A rule of the panel: the default option carries the tag "default", and the legend says "changed" while the value differs from it. */
  defaultValue?: T;
  /** The state of an option an engine cannot play; the reason line below the group is `reasonId`. */
  stateOf?: (value: T) => OptionState | undefined;
  reason?: string;
  reasonId?: string;
}): React.JSX.Element {
  const { t } = useT();
  const selectedHint = props.options.find((o) => o.value === props.value)?.hint;
  const changed = props.defaultValue !== undefined && props.value !== props.defaultValue;
  return (
    <fieldset className="ml-fieldset ml-start__group">
      <legend className="ml-kicker">
        {props.legend}
        {changed && <span className="ml-start__changed">{t('rules_changed_tag')}</span>}
      </legend>
      <div className={props.layout === 'seg' ? 'ml-start__seg' : 'ml-start__list'}>
        {props.options.map((o) => {
          const state = props.stateOf?.(o.value);
          const unavailable = state === 'unavailable';
          return (
            <label
              key={o.value}
              className="ml-start__opt"
              {...(o.value === props.value ? { 'data-checked': '' } : {})}
              {...(state === 'unavailable' ? { 'data-unavailable': '' } : {})}
              {...(state === 'warn' ? { 'data-engine-warn': '' } : {})}
            >
              <input
                type="radio"
                name={props.name}
                value={o.value}
                checked={o.value === props.value}
                data-choice={o.choice}
                // aria-disabled, not disabled: a disabled radio leaves the arrow-key sequence, and the reason would stay unreachable.
                {...(unavailable ? { 'aria-disabled': true } : {})}
                {...(state && props.reasonId ? { 'aria-describedby': props.reasonId } : {})}
                onChange={() => {
                  if (!unavailable) props.onChange(o.value);
                }}
              />
              <span className="ml-start__label">
                {state === 'warn' && <Icon name="alert" />}
                <span className="ml-start__text">{o.label}</span>
              </span>
              {props.defaultValue !== undefined && o.value === props.defaultValue && <span className="ml-start__default">{t('rules_default_tag')}</span>}
            </label>
          );
        })}
      </div>
      {selectedHint && <p className="ml-start__desc">{selectedHint}</p>}
      {props.reason && (
        <p className="ml-start__reason" id={props.reasonId} data-rule-reason="">
          {props.reason}
        </p>
      )}
    </fieldset>
  );
}

function BeginChoices({ choice, onChange, net, onlineRow }: { choice: StartChoice; onChange: (c: StartChoice) => void; net: NetSelectionStore | undefined; onlineRow: React.ReactNode }): React.JSX.Element {
  const { t } = useT();
  const seats = (name: string): Option<Player>[] =>
    ([0, 1, 2] as const).map((seat) => ({ value: seat, label: t(`start_seat_${seat + 1}` as 'start_seat_1'), choice: `${name}-${seat + 1}` }));
  return (
    <div className="ml-start__choices">
      <Radios<BoardRows>
        legend={t('start_rows_legend')}
        name="ml-rows"
        value={choice.rows}
        layout="seg"
        options={[
          { value: 4, label: t('start_rows_4'), hint: t('start_rows_4_hint'), choice: 'rows-4' },
          { value: 5, label: t('start_rows_5'), hint: t('start_rows_5_hint'), choice: 'rows-5' },
        ]}
        onChange={(rows) => onChange({ ...choice, rows })}
      />
      <Radios<GameMode>
        legend={t('start_mode_legend')}
        name="ml-mode"
        value={choice.mode}
        layout="list"
        options={[
          { value: 'two', label: t('start_mode_two'), choice: 'mode-two' },
          { value: 'hotseat', label: t('start_mode_hotseat'), choice: 'mode-hotseat' },
          { value: 'engines', label: t('start_mode_engines'), choice: 'mode-engines' },
        ]}
        onChange={(mode) => onChange({ ...choice, mode })}
      />
      {choice.mode === 'engines' && (
        <Radios<Player>
          legend={t('start_seat_you_legend')}
          name="ml-human-seat"
          value={choice.humanSeat}
          layout="seg"
          options={seats('human-seat')}
          onChange={(humanSeat) => onChange({ ...choice, humanSeat })}
        />
      )}
      {choice.mode === 'hotseat' && (
        <Radios<Player>
          legend={t('start_seat_engine_legend')}
          name="ml-engine-seat"
          value={choice.engineSeat}
          layout="seg"
          options={seats('engine-seat')}
          onChange={(engineSeat) => onChange({ ...choice, engineSeat })}
        />
      )}
      {choice.mode !== 'two' && <p className="ml-hint">{t('start_seat_hint')}</p>}
      {onlineRow}
      {net ? <NetRulesPanel choice={choice} onChange={onChange} store={net} /> : <RulesPanel choice={choice} onChange={onChange} stateOf={engineStateOf} />}
    </div>
  );
}

/** The state an option of a rule has: `unavailable` when no engine registered in this build declares that it plays the variant. Without any engine (tests, boot) every option is available. */
type StateOf = (choice: StartChoice, rule: RuleDef, value: string) => OptionState | undefined;

const engineStateOf: StateOf = (choice, rule, value) => {
  const engines = listDefinitions();
  if (engines.length === 0) return undefined;
  const variant = variantWithRule(choice, rule, value);
  return engines.some((e) => !e.supportsVariant || e.supportsVariant(variant)) ? undefined : 'unavailable';
};

/**
 * The panel with the selection of the net engines read: an option is marked `warn` when the selected net engine or model warns about the
 * variant with that value, but not about the variant with the default of that rule (the option is the cause). The same function as
 * the warning below the panel (evaluateSelection), once per option.
 */
function NetRulesPanel({ choice, onChange, store }: { choice: StartChoice; onChange: (c: StartChoice) => void; store: NetSelectionStore }): React.JSX.Element {
  const { selection, availability, lastModel, models } = useNetSelection(store, variantOfChoice(choice));
  const evaluate = (rule: RuleDef, value: string): SelectionEvaluation =>
    evaluateSelection(selection, variantWithRule(choice, rule, value), availability, models, lastModel);
  // `usable` false is the notice "the engine moves at random" of the play screen (netNoticeKind); a CPU instead of the GPU is no warning here.
  const randomMoves = (rule: RuleDef, value: string): boolean => !evaluate(rule, value).usable;
  const stateOf: StateOf = (c, rule, value) => {
    const unavailable = engineStateOf(c, rule, value);
    if (unavailable) return unavailable;
    return value !== rule.default && randomMoves(rule, value) && !randomMoves(rule, rule.default) ? 'warn' : undefined;
  };
  // The cause is the one the engine sheet and the warning below the panel name (resolveModel decides it): nothing chosen and no model fits
  // ("no-model"), or a model the person chose that cannot play it ("model-variant-mismatch").
  const warnReason = (rule: RuleDef, value: string): TextKey => {
    const cause = evaluate(rule, value).warnings.find((w) => w.code === 'no-model' || w.code === 'model-variant-mismatch')?.code;
    return cause === 'no-model' ? 'rules_reason_net_no_model' : cause === 'model-variant-mismatch' ? 'rules_reason_net_mismatch' : 'rules_reason_selected_engine';
  };
  return <RulesPanel choice={choice} onChange={onChange} stateOf={stateOf} warnReason={warnReason} />;
}

/** The text of a rule's current value for the summary line. */
const valueText = (rule: RuleDef, choice: StartChoice, t: (k: TextKey) => string): string =>
  t(rule.options.find((o) => o.value === choice[rule.field])!.label as TextKey);

/**
 * The collapsed panel of the rules (docs/web-ui.md, "Rules panel"): the editable rules from the table in start-rules.ts, then the rules of
 * the engine that no browser engine takes a value for, as text. The summary names the rules that differ from the default.
 */
function RulesPanel({ choice, onChange, stateOf, warnReason }: { choice: StartChoice; onChange: (c: StartChoice) => void; stateOf: StateOf; warnReason?: (rule: RuleDef, value: string) => TextKey }): React.JSX.Element {
  const { t } = useT();
  const id = useId();
  const nowId = `${id}-now`;
  const changed = changedRules(choice);
  const [resetDone, setResetDone] = useState(false);
  // Every changed rule is named, wrapped over as many lines as it needs; only beyond SUMMARY_MAX_ITEMS the rest is counted ("+2 more").
  const { shown, more } = summaryItems(changed);
  const summary =
    changed.length === 0
      ? t('rules_summary_default')
      : shown.map((r) => t('rules_summary_item', { rule: t(r.legend as TextKey), value: valueText(r, choice, t) })).join(' · ');
  const three = choice.mode !== 'two';
  const editable = (family: RuleDef['family']): React.JSX.Element[] =>
    RULES.filter((r) => r.family === family && ruleApplies(r, choice)).map((r) => {
      const reasonId = `${id}-${r.id}-reason`;
      const selectedState = stateOf(choice, r, choice[r.field]);
      const noEngine = r.options.find((o) => stateOf(choice, r, o.value) === 'unavailable');
      const reason =
        noEngine && (selectedState !== 'warn')
          ? t('rules_reason_no_engine', { value: t(noEngine.label as TextKey) })
          : selectedState === 'warn'
            ? t(warnReason ? warnReason(r, choice[r.field]) : 'rules_reason_selected_engine')
            : undefined;
      return (
        <Radios<string>
          key={r.id}
          legend={t(r.legend as TextKey)}
          name={`ml-${r.id}`}
          value={choice[r.field]}
          defaultValue={r.default}
          layout="seg"
          options={r.options.map((o) => ({ value: o.value, label: t(o.label as TextKey), hint: t(o.hint as TextKey), choice: o.choice }))}
          onChange={(value) => onChange({ ...choice, [r.field]: value } as StartChoice)}
          stateOf={(value) => stateOf(choice, r, value)}
          {...(reason ? { reason, reasonId } : {})}
        />
      );
    });
  const fixed = (rows: { key: string; legend: string; value: string; hint?: string }[]): React.JSX.Element => (
    <dl className="ml-rules__fixed" aria-label={t('rules_fixed_label')}>
      {rows.map((r) => (
        <FixedRule key={r.key} ruleKey={r.key} id={`${id}-fixed-${r.key}`} legend={r.legend} value={r.value} hint={r.hint} />
      ))}
    </dl>
  );
  const movesId = `${id}-moves`;
  const endId = `${id}-end`;
  return (
    <details
      className="ml-rules"
      data-rules-panel=""
      onToggle={(e) => {
        // Opened by the person: bring the panel to the top of the sheet. The initial render is closed and sends no event.
        const el = e.currentTarget;
        if (el.open && typeof el.scrollIntoView === 'function') {
          const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
          el.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
        }
      }}
    >
      <summary aria-describedby={nowId} data-rules-summary="">
        <span className="ml-rules__chev" aria-hidden="true" />
        <span className="ml-rules__title">{t('rules_title')}</span>
        {changed.length > 0 && (
          <span className="ml-rules__count" data-rules-count="">
            {t(changed.length === 1 ? 'rules_changed_count_one' : 'rules_changed_count_other', { n: changed.length })}
          </span>
        )}
        <span className="ml-rules__now" id={nowId} data-rules-now="" {...(changed.length > 0 ? { 'data-changed': '' } : {})}>
          {summary}
          {more > 0 && <span data-rules-more="">{` · ${t('rules_summary_more', { n: more })}`}</span>}
        </span>
      </summary>
      <div className="ml-rules__body">
        <section className="ml-rules__family" aria-labelledby={movesId}>
          <h3 id={movesId}>{t('rules_family_moves')}</h3>
          {editable('moves')}
          {fixed([
            { key: 'leave', legend: t('rules_leave_legend'), value: t('rules_leave_forbidden'), hint: t('rules_leave_forbidden_hint') },
            { key: 'suicide', legend: t('rules_suicide_legend'), value: t('rules_suicide_illegal'), hint: t('rules_suicide_illegal_hint') },
          ])}
        </section>
        <section className="ml-rules__family" aria-labelledby={endId}>
          <h3 id={endId}>{t('rules_family_end')}</h3>
          {editable('end')}
          {fixed([
            ...(three ? [] : [{ key: 'ranking', legend: t('rules_ranking_legend'), value: t('rules_ranking_first'), hint: t('rules_reason_three_only') }]),
            { key: 'limit', legend: t('rules_limit_legend'), value: t('rules_limit_value', { n: choiceMoveLimit(choice) }), hint: t('rules_limit_hint') },
            { key: 'draw', legend: t('rules_draw_legend'), value: t('rules_draw_distance'), hint: t('rules_draw_distance_hint') },
            { key: 'repetition', legend: t('rules_repetition_legend'), value: t('rules_repetition_none'), hint: t('rules_repetition_none_hint') },
            { key: 'blockade', legend: t('rules_blockade_legend'), value: t('rules_blockade_fills'), hint: t('rules_blockade_fills_hint') },
          ])}
        </section>
        <div className="ml-rules__foot">
          <button
            type="button"
            className="ml-btn ml-btn--quiet"
            data-choice="rules-reset"
            aria-disabled={changed.length === 0}
            onClick={() => {
              if (changed.length === 0) return;
              onChange(resetRules(choice));
              setResetDone(true);
            }}
          >
            {t('rules_reset')}
          </button>
          <p className="ml-rules__done" role="status" aria-live="polite">
            {resetDone && changed.length === 0 ? t('rules_reset_done') : ''}
          </p>
        </div>
      </div>
    </details>
  );
}

/**
 * A rule that no browser engine takes a value for: one compact row (rule, value). The long explanation appears on demand, behind a
 * button (aria-expanded) that the keyboard reaches like any other; collapsed, it takes no room, so the editable rules stay prominent.
 */
function FixedRule(props: { id: string; ruleKey: string; legend: string; value: string; hint?: string | undefined }): React.JSX.Element {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const hintId = `${props.id}-hint`;
  return (
    <div data-fixed-rule={props.ruleKey} {...(open ? { 'data-open': '' } : {})}>
      <dt>{props.legend}</dt>
      <dd>{props.value}</dd>
      {props.hint && (
        <>
          <button
            type="button"
            className="ml-rules__more"
            aria-expanded={open}
            aria-controls={hintId}
            aria-label={t('rules_hint_toggle', { rule: props.legend })}
            onClick={() => setOpen(!open)}
          >
            <Icon name="info" />
          </button>
          <small id={hintId} hidden={!open}>
            {props.hint}
          </small>
        </>
      )}
    </div>
  );
}

/** Two players: the old question "Do you want to begin?" answers the seat. Three players: one button, the seats are chosen above. */
function BeginActions({ choice, onStart }: { choice: StartChoice; onStart: (c: StartChoice, humanBegins: boolean) => void }): React.JSX.Element {
  const { t } = useT();
  if (choice.mode !== 'two') {
    return (
      <button type="button" className="ml-btn ml-btn--primary" data-autofocus data-choice="begin-start" onClick={() => onStart(choice, true)}>
        {t('start_go')}
      </button>
    );
  }
  return (
    <>
      <p className="ml-start__question">{t('start_begin_q')}</p>
      <button type="button" className="ml-btn ml-btn--primary" data-autofocus data-choice="begin-yes" onClick={() => onStart(choice, true)}>
        {t('start_yes')}
      </button>
      <button type="button" className="ml-btn" data-choice="begin-no" onClick={() => onStart(choice, false)}>
        {t('start_no')}
      </button>
    </>
  );
}
