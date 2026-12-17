/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { PropertyType } from './types';

export type CompareOp = '=' | '!=' | '<' | '<=' | '>' | '>=' | '~';

/**
 * Operators users can type after a `@column`, mapped to the protocol
 * `QueryExpr` comparison they compile to.
 */
export const operators: { [K in PropertyType]: { [token: string]: CompareOp } } = {
  [PropertyType.Number]: {
    ':': '=',
    '=': '=',
    '>': '>',
    '<': '<',
    '<=': '<=',
    '>=': '>=',
    '<>': '!=',
    '!=': '!=',
  },
  [PropertyType.String]: {
    ':': '=',
    '=': '=',
    '!=': '!=',
    '<>': '!=',
    '~=': '~',
  },
};
