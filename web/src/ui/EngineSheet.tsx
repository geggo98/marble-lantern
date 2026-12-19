// Engine and strength: a modal bottom sheet on a phone, a dialog on a wide screen (design-notes.md, section 9, P1 and P2).
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EngineId } from '../engines/engine';
import type { EngineChoice } from '../engines/registry';
import { isNetEngine } from '../engines/engine';
import { evaluateSelection } from '../engines/net/selection';
import type { Sims } from '../engines/warnings';
import { DEFAULT_VARIANT } from '../game/variant';
import type { Variant } from '../game/variant';
import type { PlayStyle } from '../concessions/profile';
import { CLASSIC_ABOVE_NODES } from '../adaptive/profile-for-rating';
import { targetWinRate } from '../adaptive/game-type';
import type { StrengthChoice } from '../strength/choice';
import type { StrengthView } from '../strength/manager';
import type { StrengthMode } from '../strength/settings';
import { SLIDER_MAX, SLIDER_MIN, goalText, positionText, styleName } from '../strength/labels';
import { NetSelectionStore, useNetSelection } from '../app/net-selection';
import { MODEL_GROUP, ModelGroup, SimsGroup } from './NetGroups';
import { NetWarnings, ReasonDetails, reasonText } from './net-warnings';
import { DialogLanguageRow } from './LanguageToggle';
import { Icon, Tag } from './primitives';
import { DEFAULT_LEVEL, NODE_LEVELS, levelKey, runtimeTag } from './Panels';
import { useT } from './texts';
import type { TextKey } from './texts';

/**
 * Speeds in nodes per second for the "time per move" estimate. Origin: the scout measurements in node with 800,000 nodes
 * (C++ Wasm 1.85 M, TeaVM Wasm GC 0.94 M, TeaVM JS 0.26 M) and the JVM run of the Hilla spike (about 1.4 M).
 * They are estimates of this machine class, not promises; the line says "about".
 */
const NODES_PER_SECOND: Record<string, number> = { wasm: 1_850_000, 'wasm-gc': 940_000, js: 260_000, server: 1_400_000 };

/** Positions closer than this to a preset count as that preset, so that a thumb at 2.0000001 steps by one preset. */
const PRESET_EPSILON = 1e-6;

/**
 * The preset a slider key goes to from the thumb position `value`: ArrowLeft, ArrowDown and PageDown the next preset below, ArrowRight,
 * ArrowUp and PageUp the next one above (a position between two presets goes to the one in the pressed direction; an exact preset steps
 * by one), Home the first and End the last. Null for every other key. Always a preset from 0 to SLIDER_MAX.
 *
 * The track of the adaptive slider reaches left of preset 0 (positions down to SLIDER_MIN: the error-budget rungs, named "Beginner−"), but
 * a manual level is one of the presets 0 to SLIDER_MAX (the drag handler clamps to them as well). That zone has no manual level, so from
 * there the decreasing keys stay at the weakest preset 0 and the increasing keys go to 0, the first preset above the position: the
 * direction never flips (a decreasing key never gives more than an increasing key from the same position).
 */
export function presetByKey(key: string, value: number): number | null {
  const clamp = (v: number): number => Math.max(0, Math.min(SLIDER_MAX, v));
  switch (key) {
    case 'ArrowLeft': case 'ArrowDown': case 'PageDown': return value <= PRESET_EPSILON ? 0 : clamp(Math.ceil(value - PRESET_EPSILON) - 1);
    case 'ArrowRight': case 'ArrowUp': case 'PageUp': return clamp(Math.floor(value + PRESET_EPSILON) + 1);
    case 'Home': return 0;
    case 'End': return SLIDER_MAX;
    default: return null;
  }
}

export function estimateMs(runtime: string, nodes: number): number {
  return Math.max(1, Math.round((nodes / (NODES_PER_SECOND[runtime] ?? 1_000_000)) * 1000));
}

export interface SheetProps {
  choices: readonly EngineChoice[];
  currentId: EngineId | null;
  level: number;
  /** `net` is given for a net engine only: the model and the simulations of the groups below. */
  onApply: (engine: EngineId, level: number, net?: { modelId?: string | null; sims: Sims }) => void;
  /** The selection of the net engines (model, simulations, WebGPU probe). Without it the sheet keeps a private one. */
  netStore?: NetSelectionStore | undefined;
  /** The variant of the game: only the models that may play it are offered. */
  variant?: Variant | undefined;
  /**
   * Adaptive strength and play style (docs/web-ui.md, "Adaptive strength"). Absent: the sheet is the plain one, `onApply` gets the level.
   * Present: the sheet shows the mode switch, the style and the guest switch, and Apply goes to `strength.onApply` with the choice.
   */
  strength?: { view: StrengthView; onApply: (engine: EngineId, choice: StrengthChoice, net?: { modelId?: string | null; sims: Sims }) => void } | undefined;
  /** Where the focus goes when the sheet opens: the engine list (default) or the model group (the buttons "choose a model" of the engine card). */
  initialFocus?: 'engines' | 'model';
  onClose: () => void;
}

const kb = (bytes: number, n: (v: number) => string): string => `${n(Math.round(bytes / 1000))} KB`;
/** Gzip size to show: the typical download when the manifest has one (net engines), else the sum of all files. */
export const gzipShown = (info: { binaryGzipBytes: number; downloadGzipBytes?: number }): number => info.downloadGzipBytes ?? info.binaryGzipBytes;

export function EngineSheet(props: SheetProps): React.JSX.Element {
  const { t, n, language } = useT();
  const first = props.choices.find((c) => c.info.id === props.currentId && c.available) ?? props.choices.find((c) => c.available);
  /** The engine the session starts with: the first available one in registry order (ADR 0003). */
  const defaultId = props.choices.find((c) => c.available)?.info.id ?? null;
  const [engine, setEngine] = useState<EngineId | null>(first?.info.id ?? null);
  const [level, setLevel] = useState(props.level < NODE_LEVELS.length ? props.level : DEFAULT_LEVEL);
  const sv = props.strength?.view;
  const [mode, setMode] = useState<StrengthMode>(sv?.settings.mode ?? 'manual');
  const [style, setStyle] = useState<PlayStyle>(sv?.settings.style ?? 'classic');
  const [guest, setGuest] = useState(sv?.settings.guest ?? false);
  /** The slider switched the sheet from Adaptive to Manual: said once in a live region, for assistive technology. */
  const [manualAnnounced, setManualAnnounced] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const fallbackStore = useMemo(() => props.netStore ?? new NetSelectionStore({ storage: null }), [props.netStore]);
  const variant = props.variant ?? DEFAULT_VARIANT;
  const net = useNetSelection(fallbackStore, variant);
  // undefined: the person has not touched the model list in this sheet, the stored choice stays (and with it the automatic pick).
  const [modelChoice, setModelChoice] = useState<string | null | undefined>(undefined);
  const [sims, setSims] = useState<Sims>(net.selection.sims);
  // The browser is asked about WebGPU only when the WebGPU row is selected, not when the sheet opens (the probe caches).
  useEffect(() => {
    if (engine === 'net-webgpu') void net.probeWebGpu();
  }, [engine]); // eslint-disable-line react-hooks/exhaustive-deps -- probeWebGpu is stable
  const opener = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);

  useEffect(() => {
    const modelInputs = props.initialFocus === 'model' ? dialogRef.current?.querySelectorAll<HTMLElement>(`[data-net-group="${MODEL_GROUP}"] input`) : undefined;
    const inModels = modelInputs ? (Array.from(modelInputs).find((i) => (i as HTMLInputElement).checked) ?? modelInputs[0]) : null;
    (inModels ?? dialogRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]'))?.focus();
    const back = opener.current;
    return () => {
      if (back instanceof HTMLElement) back.focus(); // focus returns to the button that opened the sheet
    };
  }, []);

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (event.key === 'Tab') {
      // keep focus inside the modal
      const items = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input, [role="radio"]:not([aria-disabled="true"])') ?? [],
      ).filter((el) => el.tabIndex >= 0);
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (!firstEl || !lastEl) return;
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    }
  };

  // A warning of the net row that was just selected may lie below the fold on a phone: bring it into view (not when the sheet opens).
  const firstEngine = useRef(true);
  useEffect(() => {
    if (firstEngine.current) {
      firstEngine.current = false;
      return;
    }
    if (engine !== null && isNetEngine(engine)) dialogRef.current?.querySelector<HTMLElement>('[data-net-warning-live]')?.scrollIntoView?.({ block: 'nearest' });
  }, [engine]);

  const group = (legendKey: TextKey, choices: EngineChoice[]): React.JSX.Element | null => {
    if (choices.length === 0) return null;
    const enabled = choices.filter((c) => c.available);
    const move = (from: EngineChoice, step: 1 | -1): void => {
      const i = enabled.indexOf(from);
      const next = enabled[(i + step + enabled.length) % enabled.length];
      if (!next) return;
      setEngine(next.info.id);
      dialogRef.current?.querySelector<HTMLElement>(`[data-engine="${next.info.id}"]`)?.focus();
    };
    const tabbable = enabled.find((c) => c.info.id === engine) ?? enabled[0];
    return (
      <fieldset className="ml-fieldset" role="radiogroup" aria-labelledby={`legend-${legendKey}`}>
        <legend className="ml-kicker" id={`legend-${legendKey}`}>{t(legendKey)}</legend>
        {choices.map((c) => {
          const id = c.info.id;
          const checked = id === engine;
          return (
            <div
              key={id}
              className="ml-option"
              role="radio"
              data-engine={id}
              aria-checked={checked}
              {...(c.available ? {} : { 'aria-disabled': true as const })}
              tabIndex={c === tabbable ? 0 : -1}
              onClick={() => c.available && setEngine(id)}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  if (c.available) setEngine(id);
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  move(c, 1);
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  move(c, -1);
                }
              }}
            >
              <span className="ml-option__radio" aria-hidden="true" />
              <div className="ml-option__main">
                <span className="ml-option__name">{t(c.info.labelKey as TextKey)}</span>
                <span className="ml-option__meta">
                  <Tag>{c.info.language}</Tag>
                  <Tag>{runtimeTag(c.info.runtime)}</Tag>
                  {c.info.runtime === 'server' ? (
                    <span>{t('on_server')}</span>
                  ) : (
                    c.info.binaryBytes > 0 && (
                      <span>
                        {kb(c.info.binaryBytes, n)}
                        {gzipShown(c.info) > 0 ? ` · ${kb(gzipShown(c.info), n)} gzip` : ''}
                      </span>
                    )
                  )}
                  {id === defaultId && <Tag solid>{t('default')}</Tag>}
                </span>
                {id === 'net-webgpu' && c.available && checked && (
                  <p className="ml-option__reason" data-webgpu-status={net.availability.webgpu === null ? 'checking' : net.availability.webgpu ? 'available' : 'unavailable'}>
                    <Icon name={net.availability.webgpu === null ? 'wait' : net.availability.webgpu ? 'check' : 'alert'} />
                    <span>
                      {net.availability.webgpu === null
                        ? t('net.webgpu.checking')
                        : net.availability.webgpu
                          ? t('net.webgpu.available')
                          : t('net.webgpu.unavailable', { reason: reasonText(net.availability.webgpuReason ?? 'unknown', t) })}
                      <ReasonDetails detail={net.availability.webgpu === false ? net.availability.webgpuDetail : undefined} />
                    </span>
                  </p>
                )}
                {!c.available && (
                  <p className="ml-option__reason">
                    <Icon name="alert" />
                    <span>{t(c.reason === 'not-shipped' ? 'reason_not_shipped' : c.reason === 'variant' ? 'reason_variant' : 'reason_unsupported')}</span>
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </fieldset>
    );
  };

  const chosen = props.choices.find((c) => c.info.id === engine);
  const nodes = NODE_LEVELS[level] ?? NODE_LEVELS[DEFAULT_LEVEL];
  const fill = `${(level / (NODE_LEVELS.length - 1)) * 100}%`;
  const isNet = engine !== null && isNetEngine(engine);
  // no adaptive strength and no style: a net engine, and an engine that cannot score moves (a server engine, `info.analyses === false`)
  const plain = isNet || chosen?.info.analyses === false;
  const evaluation = evaluateSelection(
    { engine: engine ?? 'cpp-wasm', modelId: modelChoice === undefined ? net.selection.modelId : modelChoice, sims },
    variant,
    net.availability,
    net.models,
    net.lastModel,
  );
  // The model list shows the model that will play, also when the app picked it.
  const shownModel = modelChoice === undefined ? evaluation.modelId : modelChoice;
  const focusModels = (): void => {
    const target = dialogRef.current?.querySelector<HTMLElement>(`[data-net-group="${MODEL_GROUP}"] input:checked`) ?? dialogRef.current?.querySelector<HTMLElement>(`[data-net-group="${MODEL_GROUP}"] input`);
    target?.focus();
    target?.scrollIntoView?.({ block: 'nearest' });
  };
  const browser = props.choices.filter((c) => c.info.runtime !== 'server');
  const server = props.choices.filter((c) => c.info.runtime === 'server');

  /** The strength section with the mode switch, the slider that shows the adaptive position, the style and the guest switch. */
  const strengthBlock = (): React.JSX.Element => {
    const view = sv!;
    const adaptive = mode === 'adaptive' && !plain;
    const position = Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, view.next.levelPosition));
    const value = adaptive ? position : level;
    const fillPct = `${((value - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100}%`;
    const goal = goalText(targetWinRate(view.type));
    const modes: StrengthMode[] = ['adaptive', 'manual'];
    const styles: PlayStyle[] = ['classic', 'considerate', 'cooperative'];
    const tickLeft = (pos: number): string => `${((pos - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100}%`;
    const manualNodes = NODE_LEVELS[level] ?? NODE_LEVELS[DEFAULT_LEVEL] ?? 0;
    return (
      <div className="ml-strength" data-strength-mode={plain ? 'manual' : mode} data-strength-style={style}>
        <p className="ml-kicker" id="ml-strength-label">{t('strength')}</p>
        <div className="ml-seg ml-seg--touch" role="group" aria-label={t('strength_mode')} data-strength-switch="mode">
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              className="ml-seg__opt"
              aria-pressed={(plain ? 'manual' : mode) === m}
              data-strength-mode-option={m}
              disabled={plain}
              onClick={() => {
                if (m === mode) return;
                // adaptive -> manual: carry on at the preset nearest to the adaptive position
                if (m === 'manual') setLevel(Math.max(0, Math.min(SLIDER_MAX, Math.round(position))));
                setManualAnnounced(false);
                setMode(m);
              }}
            >
              {t(m === 'adaptive' ? 'strength_mode_adaptive' : 'strength_mode_manual')}
            </button>
          ))}
        </div>
        {plain && (
          <p className="ml-hint" data-strength-net-hint>
            <Icon name="alert" />
            <span>{t('strength_net_hint')}</span>
          </p>
        )}
        {/* A net engine has no node budget. An engine that cannot score moves (a server engine) keeps the manual slider, but gets no play style and no adaptive strength. */}
        {!isNet && (
          <>
            <div className="ml-strength__readout">
              {adaptive ? (
                <span className="ml-strength__level" data-testid="strength-readout">{t('strength_readout_adaptive', { position: positionText(position, t, language) })}</span>
              ) : (
                <>
                  <span className="ml-strength__level">{t(levelKey(level))}</span>
                  <span className="ml-strength__nodes">
                    {n(manualNodes)} <small>{t('nodes_per_move')}</small>
                  </span>
                </>
              )}
            </div>
            <input
              className="ml-slider"
              type="range"
              min={SLIDER_MIN}
              max={SLIDER_MAX}
              step={adaptive ? 'any' : 1}
              value={value}
              style={{ ['--ml-slider-fill' as string]: fillPct }}
              aria-labelledby="ml-strength-label"
              aria-valuetext={adaptive ? positionText(position, t, language) : `${t(levelKey(level))}, ${n(manualNodes)}`}
              data-strength-slider
              onKeyDown={(e) => {
                // the keyboard steps from the thumb to the previous or next PRESET in the pressed direction; rounding would turn ArrowLeft at
                // 1.635 into 2, a step up (the browser's own step of 'any' would move by a fraction of a preset)
                const target = presetByKey(e.key, value);
                if (target === null) return;
                e.preventDefault();
                if (mode !== 'manual') setManualAnnounced(true);
                setMode('manual');
                setLevel(target);
              }}
              onChange={(e) => {
                // dragging takes the strength by hand: manual, at the preset nearest to where the thumb was let go (presets 0 to 4 only)
                if (mode !== 'manual') setManualAnnounced(true);
                setMode('manual');
                setLevel(Math.max(0, Math.min(SLIDER_MAX, Math.round(Number(e.target.value)))));
              }}
            />
            <p className="ml-visually-hidden" role="status" aria-live="polite" data-strength-announce>{manualAnnounced ? t('strength_manual_switched') : ''}</p>
            <div className="ml-strength__ticks ml-strength__ticks--ext ml-data" aria-hidden="true">
              <span style={{ left: tickLeft(Math.log(50 / NODE_LEVELS[0]) / Math.log(NODE_LEVELS[1] / NODE_LEVELS[0])) }}>50</span>
              {NODE_LEVELS.map((v, i) => (
                <span key={v} style={{ left: tickLeft(i) }} {...(!adaptive && i === level ? { 'aria-current': true } : {})}>
                  {v >= 1000 ? `${v / 1000}k` : v}
                </span>
              ))}
            </div>
            {adaptive && (
              <div className="ml-strength__adaptive" data-strength-adaptive>
                <p className="ml-hint"><Icon name="tune" /><span>{t(view.type.startsWith('3p') ? 'strength_adaptive_hint_3' : 'strength_adaptive_hint_2')}</span></p>
                <p className="ml-strength__elo ml-data" data-testid="strength-elo">
                  {view.spread === null ? t('strength_elo', { rating: n(Math.round(view.rating)) }) : t('strength_elo_spread', { rating: n(Math.round(view.rating)), spread: n(view.spread) })}
                </p>
                {view.clamped && <p className="ml-hint" role="status" data-strength-clamp={view.clamped}><Icon name="alert" /><span>{t(view.clamped === 'weakest' ? 'strength_clamp_weakest' : 'strength_clamp_strongest', { goal })}</span></p>}
                {!view.calibrated && <p className="ml-hint" data-strength-uncalibrated><Icon name="alert" /><span>{t('strength_uncalibrated')}</span></p>}
                {view.rough && <p className="ml-hint" data-strength-rough><Icon name="alert" /><span>{t('strength_rough')}</span></p>}
              </div>
            )}
            {!plain && (
              <>
                <div className="ml-seg ml-seg--touch" role="group" aria-label={t('strength_style')} data-strength-switch="style">
                  {styles.map((st) => (
                    <button key={st} type="button" className="ml-seg__opt" aria-pressed={style === st} data-strength-style-option={st} onClick={() => setStyle(st)}>
                      {styleName(st, t)}
                    </button>
                  ))}
                </div>
                <p className="ml-hint"><Icon name="tune" /><span>{t('strength_style_hint')}</span></p>
                {style !== 'classic' && !adaptive && (NODE_LEVELS[level] ?? 0) > CLASSIC_ABOVE_NODES && (
                  <p className="ml-hint" data-strength-style-capped><Icon name="alert" /><span>{t('strength_style_capped')}</span></p>
                )}
              </>
            )}
            {adaptive && (
              <label className="ml-strength__guest">
                <input type="checkbox" checked={guest} data-strength-guest onChange={(e) => setGuest(e.target.checked)} />
                <span>{t('strength_guest')}</span>
                <small>{t('strength_guest_hint')}</small>
              </label>
            )}
            <p className="ml-hint">
              <Icon name="tune" />
              <span>
                {t('strength_hint')}{' '}
                <span className="ml-data">≈ {chosen ? n(estimateMs(chosen.info.runtime, adaptive ? view.next.profile.nodes : manualNodes)) : '–'} ms</span>
              </span>
            </p>
          </>
        )}
      </div>
    );
  };

  return createPortal(
    <div className="ml-overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <section
        ref={dialogRef}
        className="ml-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ml-sheet-title"
        onKeyDown={onKeyDown}
      >
        <div className="ml-sheet__grip" aria-hidden="true" />
        <div className="ml-sheet__head">
          <h2 className="ml-sheet__title" id="ml-sheet-title">{t('engine_title')}</h2>
          <button type="button" className="ml-btn ml-btn--quiet ml-btn--icon" aria-label={t('close')} onClick={props.onClose}>
            <Icon name="close" />
          </button>
        </div>
        {group('engines_browser', browser)}
        {group('engines_server', server)}
        {/* A live region must exist before its text changes: the wrapper stays for every engine, its content changes. */}
        <NetWarnings warnings={isNet ? evaluation.warnings : []} live onAction={{ 'choose-model': focusModels, 'choose-other': focusModels }} />
        {isNet && (
          <>
            <ModelGroup variant={variant} all={net.models} models={evaluation.compatibleModels} modelId={shownModel} sims={sims} onChange={setModelChoice} />
            <SimsGroup sims={sims} backend={engine === 'net-webgpu' ? 'webgpu' : 'wasm'} onChange={setSims} />
          </>
        )}
        {!isNet && !sv && <div className="ml-strength">
          <p className="ml-kicker" id="ml-strength-label">{t('strength')}</p>
          <div className="ml-strength__readout">
            <span className="ml-strength__level">{t(levelKey(level))}</span>
            <span className="ml-strength__nodes">
              {n(nodes ?? 0)} <small>{t('nodes_per_move')}</small>
            </span>
          </div>
          <input
            className="ml-slider"
            type="range"
            min={0}
            max={NODE_LEVELS.length - 1}
            step={1}
            value={level}
            style={{ ['--ml-slider-fill' as string]: fill }}
            aria-labelledby="ml-strength-label"
            aria-valuetext={`${t(levelKey(level))}, ${n(nodes ?? 0)}`}
            onChange={(e) => setLevel(Number(e.target.value))}
          />
          <div className="ml-strength__ticks ml-data" aria-hidden="true">
            {NODE_LEVELS.map((v, i) => (
              <span key={v} {...(i === level ? { 'aria-current': true } : {})}>
                {v >= 1000 ? `${v / 1000}k` : v}
              </span>
            ))}
          </div>
          <p className="ml-hint">
            <Icon name="tune" />
            <span>
              {t('strength_hint')}{' '}
              <span className="ml-data">≈ {chosen ? n(estimateMs(chosen.info.runtime, nodes ?? 0)) : '–'} ms</span>
            </span>
          </p>
        </div>}
        {sv && strengthBlock()}
        <div className="ml-sheet__actions">
          <button type="button" className="ml-btn" onClick={props.onClose}>{t('cancel')}</button>
          <button
            type="button"
            className="ml-btn ml-btn--primary"
            disabled={engine === null}
            onClick={() => {
              if (!engine) return;
              const net = isNetEngine(engine) ? { ...(modelChoice === undefined ? {} : { modelId: modelChoice }), sims } : undefined;
              if (props.strength) {
                const choice: StrengthChoice = mode === 'adaptive' ? { mode, style, guest } : { mode, level, style, guest };
                if (net) props.strength.onApply(engine, choice, net);
                else props.strength.onApply(engine, choice);
              } else if (net) props.onApply(engine, level, net);
              else props.onApply(engine, level);
            }}
          >
            {t('apply')}
          </button>
        </div>
        <DialogLanguageRow />
      </section>
    </div>,
    document.body,
  );
}
