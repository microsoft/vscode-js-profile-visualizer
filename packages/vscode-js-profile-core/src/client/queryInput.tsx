/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { FunctionComponent, h } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { QueryExpr } from '../model/protocol';
import { parseQuery, PropertyType, queryHelp, QuerySchema } from '../ql';
import { placePopover } from './popover';
import styles from './queryInput.css';
import { classes } from './util';

/** User-facing state of a {@link QueryInput}; safe to persist. */
export interface IQueryState {
  text: string;
  regex: boolean;
  caseSensitive: boolean;
}

export const emptyQuery: IQueryState = { text: '', regex: false, caseSensitive: false };

/** Compiles the query state; throws a ParseError if it's invalid. */
export const compileQuery = (state: IQueryState, schema: QuerySchema): QueryExpr | null =>
  parseQuery(state.text, schema, { regex: state.regex, caseSensitive: state.caseSensitive });

export interface IQueryInputProps {
  schema: QuerySchema;
  /** Initial state; the input owns its state afterwards. */
  initialValue: IQueryState;
  /** Called (debounced) with valid queries only. */
  onChange: (value: IQueryState, expr: QueryExpr | null) => void;
  placeholder?: string;
  /** Short text shown at the end of the input, e.g. "12 matches". */
  badge?: string;
  debounceMs?: number;
}

const OptionToggle: FunctionComponent<{
  icon: string;
  label: string;
  checked: boolean;
  testId: string;
  onToggle: () => void;
}> = ({ icon, label, checked, testId, onToggle }) => (
  <button
    type="button"
    className={styles.option}
    title={label}
    aria-label={label}
    aria-pressed={checked}
    data-testid={testId}
    onClick={onToggle}
  >
    <i className={`codicon codicon-${icon}`} aria-hidden="true" />
  </button>
);

let instances = 0;

const QueryHelp: FunctionComponent<{
  id: string;
  schema: QuerySchema;
  anchor: HTMLElement;
  onClose: (refocus: boolean) => void;
}> = ({ id, schema, anchor, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) {
        onClose(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [onClose]);

  // keep the popover within the viewport, also when the window resizes
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    const place = () => {
      el.style.maxHeight = '';
      el.style.width = '';
      const natural = el.getBoundingClientRect();
      const p = placePopover(
        anchor.getBoundingClientRect(),
        { width: natural.width, height: el.scrollHeight },
        { width: document.documentElement.clientWidth, height: window.innerHeight },
      );
      el.style.left = `${p.left}px`;
      el.style.top = `${p.top}px`;
      el.style.width = `${p.width}px`;
      el.style.maxHeight = `${p.maxHeight}px`;
      el.dataset.flipped = String(p.flipped);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  const columns = Object.entries(schema);
  const example = columns.find(([, d]) => d.type === PropertyType.Number)?.[0];
  return (
    <div
      className={styles.help}
      id={id}
      ref={ref}
      role="dialog"
      aria-label="Query syntax"
      tabIndex={-1}
      data-testid="query-help"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose(true);
        }
      }}
    >
      <p>
        Type text to match names and paths, or filter by column with{' '}
        <code>@column&lt;op&gt;value</code>. Combine terms with spaces.
      </p>
      <table>
        <tbody>
          {columns.map(([name, def]) => (
            <tr key={name}>
              <td>
                <code>@{name}</code>
              </td>
              <td>
                {def.description ? `${def.description}, ` : ''}
                {def.type === PropertyType.Number ? 'number' : 'text'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Numbers: <code>= != &lt; &lt;= &gt; &gt;=</code>. Text: <code>= !=</code> and{' '}
        <code>~=</code> for a regex like <code>/^foo/i</code>. Quote values with spaces.
      </p>
      {example && (
        <p>
          Example: <code>@{example}&gt;1000 render</code>
        </p>
      )}
    </div>
  );
};

/**
 * Filter input for the profile query language (#92): free text or
 * `@column` comparisons, with match-case and regex toggles and a syntax
 * help popover. Compiles to the protocol AST, which the model evaluates.
 */
export const QueryInput: FunctionComponent<IQueryInputProps> = ({
  schema,
  initialValue,
  onChange,
  placeholder = 'Filter',
  badge,
  debounceMs = 150,
}) => {
  const [state, setState] = useState(initialValue);
  const [error, setError] = useState<string | undefined>();
  const [showHelp, setShowHelp] = useState(false);
  const helpButton = useRef<HTMLButtonElement>(null);
  const ids = useMemo(() => {
    const n = ++instances;
    return { error: `query-error-${n}`, help: `query-help-${n}` };
  }, []);
  const help = useMemo(() => queryHelp(schema), [schema]);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const latest = useRef({ onChange, schema });
  latest.current = { onChange, schema };

  useEffect(() => () => clearTimeout(timer.current), []);

  const update = (next: IQueryState, immediate = false) => {
    setState(next);
    clearTimeout(timer.current);
    const run = () => {
      let expr: QueryExpr | null;
      try {
        expr = compileQuery(next, latest.current.schema);
      } catch (e) {
        setError((e as Error).message);
        return;
      }
      setError(undefined);
      latest.current.onChange(next, expr);
    };
    if (immediate) {
      run();
    } else {
      timer.current = setTimeout(run, debounceMs);
    }
  };

  return (
    <div
      className={styles.wrapper}
      onKeyDown={e => {
        if (e.key === 'Escape' && showHelp) {
          e.stopPropagation();
          setShowHelp(false);
          helpButton.current?.focus();
        }
      }}
    >
      <div className={classes(styles.box, error && styles.invalid)}>
        <input
          type="text"
          spellCheck={false}
          className={styles.input}
          value={state.text}
          placeholder={placeholder}
          title={error ?? help}
          aria-label={placeholder}
          aria-invalid={!!error}
          aria-describedby={error ? ids.error : undefined}
          data-testid="filter"
          onInput={e => update({ ...state, text: (e.target as HTMLInputElement).value })}
          onKeyDown={e => {
            if (e.key === 'Escape' && state.text) {
              e.preventDefault();
              e.stopPropagation();
              update({ ...state, text: '' }, true);
            } else if (e.key === 'Enter') {
              update(state, true);
            }
          }}
        />
        {badge && !error && (
          <span className={styles.badge} data-testid="filter-badge" aria-hidden="true">
            {badge}
          </span>
        )}
        <OptionToggle
          icon="case-sensitive"
          label="Match Case"
          testId="filter-case"
          checked={state.caseSensitive}
          onToggle={() => update({ ...state, caseSensitive: !state.caseSensitive }, true)}
        />
        <OptionToggle
          icon="regex"
          label="Use Regular Expression"
          testId="filter-regex"
          checked={state.regex}
          onToggle={() => update({ ...state, regex: !state.regex }, true)}
        />
        <button
          type="button"
          className={styles.option}
          title="Query syntax help"
          aria-label="Query syntax help"
          aria-expanded={showHelp}
          aria-haspopup="dialog"
          aria-controls={showHelp ? ids.help : undefined}
          data-testid="filter-help"
          ref={helpButton}
          onClick={() => setShowHelp(!showHelp)}
        >
          <i className="codicon codicon-question" aria-hidden="true" />
        </button>
      </div>
      {error && (
        <div className={styles.error} role="alert" id={ids.error} data-testid="filter-error">
          {error}
        </div>
      )}
      {/* announces match counts to screen readers as the filter changes */}
      <span className={styles.srOnly} role="status" aria-live="polite" data-testid="filter-live">
        {!error && state.text ? badge ?? '' : ''}
      </span>
      {showHelp && helpButton.current && (
        <QueryHelp
          id={ids.help}
          schema={schema}
          anchor={helpButton.current}
          onClose={refocus => {
            setShowHelp(false);
            if (refocus) {
              helpButton.current?.focus();
            }
          }}
        />
      )}
    </div>
  );
};
