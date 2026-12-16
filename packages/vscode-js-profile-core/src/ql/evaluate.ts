/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { QueryExpr, QueryValue } from '../model/protocol';

/** Reads a property of the item being tested; undefined if it has none. */
export type PropertyGetter = (property: string) => QueryValue | undefined;

const regexCache = new WeakMap<object, RegExp>();
const getRegex = (expr: object, source: string, caseSensitive: boolean) => {
  let re = regexCache.get(expr);
  if (!re) {
    re = new RegExp(source, caseSensitive ? '' : 'i');
    regexCache.set(expr, re);
  }
  return re;
};

const matchText = (
  expr: object,
  haystack: string,
  needle: string,
  regex: boolean,
  caseSensitive: boolean,
) => {
  if (regex) {
    return getRegex(expr, needle, caseSensitive).test(haystack);
  }
  return caseSensitive
    ? haystack.includes(needle)
    : haystack.toLowerCase().includes(needle.toLowerCase());
};

/**
 * Reference JS evaluator for the protocol `QueryExpr`. The model evaluates
 * queries in Rust; this mirrors its semantics for tests and for any
 * client-side filtering of already-loaded data.
 */
export const evaluateQuery = (
  expr: QueryExpr,
  get: PropertyGetter,
  genericText: () => string,
): boolean => {
  switch (expr.type) {
    case 'text':
      return matchText(expr, genericText(), expr.value, expr.regex, expr.caseSensitive);
    case 'and':
      return expr.exprs.every(e => evaluateQuery(e, get, genericText));
    case 'or':
      return expr.exprs.some(e => evaluateQuery(e, get, genericText));
    case 'not':
      return !evaluateQuery(expr.expr, get, genericText);
    case 'compare': {
      const actual = get(expr.property);
      if (actual === undefined) {
        return false;
      }

      if (expr.op === '~') {
        return getRegex(expr, String(expr.value), expr.caseSensitive).test(String(actual));
      }

      let a: QueryValue = actual;
      let b: QueryValue = expr.value;
      if (typeof a === 'string' && typeof b === 'string' && !expr.caseSensitive) {
        a = a.toLowerCase();
        b = b.toLowerCase();
      }

      switch (expr.op) {
        case '=':
          return a === b;
        case '!=':
          return a !== b;
        case '<':
          return a < b;
        case '<=':
          return a <= b;
        case '>':
          return a > b;
        case '>=':
          return a >= b;
      }
    }
  }

  return false;
};
