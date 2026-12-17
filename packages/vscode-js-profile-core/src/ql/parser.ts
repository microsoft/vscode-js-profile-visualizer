/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { QueryExpr } from '../model/protocol';
import { operators } from './operators';
import { PropertyType, QuerySchema } from './types';

export class ParseError extends Error {
  constructor(
    message: string,
    public readonly index: number,
  ) {
    super(message);
  }
}

export const enum Token {
  Text,
  Column,
  Operator,
  Value,
}

const enum Chars {
  StartColumn = '@',
  SingleQuote = "'",
  DoubleQuote = '"',
  Escape = '\\',
  Space = ' ',
}

const operatorTokens = new Set(Object.values(operators).flatMap(v => Object.keys(v)));
const operatorChars = new Set([...operatorTokens].flatMap(t => [...t]));

export interface ILexed {
  token: Token;
  text: string;
  start: number;
  length: number;
}

export type LexOutput = [Token, string][];

export const lex = (expr: string) => {
  const tokens: ILexed[] = [];

  let i = 0;
  const eat = (token: Token, test: (char: string, i: number) => boolean): ILexed => {
    let text = '';
    const start = i;
    while (i < expr.length) {
      const char = expr[i];
      if (char === Chars.Escape) {
        text += expr[++i];
        i++;
        continue;
      }

      if (!test(char, i)) {
        break;
      }

      text += char;
      i++;
    }

    return { token, text, start, length: i - start };
  };

  let state = Token.Text;
  if (expr[0] === Chars.StartColumn) {
    state = Token.Column;
    i++;
  }

  while (i < expr.length) {
    const char = expr[i];
    switch (state) {
      case Token.Text:
        const nextCol = expr.indexOf(Chars.Space + Chars.StartColumn, i);
        if (nextCol === -1) {
          tokens.push(eat(Token.Text, () => true));
        } else {
          tokens.push(eat(Token.Text, (_, i) => i <= nextCol));
          i++;
          state = Token.Column; // either starting a column or at end of str
        }
        break;
      case Token.Column:
        tokens.push(eat(Token.Column, c => c >= 'A' && c <= 'z'));
        state = Token.Operator;
        break;
      case Token.Operator:
        tokens.push(eat(Token.Operator, c => operatorChars.has(c)));
        state = Token.Value;
        break;
      case Token.Value:
        const endWithSpace = char !== Chars.DoubleQuote && char !== Chars.SingleQuote;
        if (!endWithSpace) {
          i++;
        }

        tokens.push(eat(Token.Value, c => (endWithSpace ? c !== Chars.Space : c !== char)));
        state = Token.Text;
        if (!endWithSpace) {
          i++;
        }
        break;
      default:
        throw new Error(`Illegal state ${state}`);
    }
  }

  return tokens;
};

export interface ICompileOptions {
  /** Whether free text is a regular expression. */
  regex?: boolean;
  /** Whether free text matches case-sensitively. */
  caseSensitive?: boolean;
}

const checkRegex = (source: string, flags: string, index: number) => {
  try {
    new RegExp(source, flags);
  } catch (e) {
    throw new ParseError(`Invalid regular expression: ${(e as Error).message}`, index);
  }
};

/**
 * Compiles lexed tokens into the protocol query AST, evaluated by the model.
 * Returns null for an empty query. Throws a {@link ParseError} on invalid input.
 */
export const compile = (
  lexed: ILexed[],
  schema: QuerySchema,
  { regex = false, caseSensitive = false }: ICompileOptions = {},
): QueryExpr | null => {
  const exprs: QueryExpr[] = [];
  const text: string[] = [];
  for (let i = 0; i < lexed.length; i++) {
    const token = lexed[i];
    switch (token.token) {
      case Token.Column:
        const column = schema[token.text];
        if (!column || !Object.prototype.hasOwnProperty.call(schema, token.text)) {
          const available = Object.keys(schema)
            .map(c => `@${c}`)
            .join(', ');
          throw new ParseError(`Unknown column @${token.text}, have: ${available}`, token.start);
        }

        const op = lexed[++i];
        if (op?.token !== Token.Operator) {
          throw new ParseError(`Missing operator for column @${token.text}`, token.start);
        }

        const compareOp = operators[column.type][op.text];
        if (!compareOp) {
          throw new ParseError(
            `Unknown operator for @${token.text}, have: ${Object.keys(operators[column.type]).join(
              ', ',
            )}`,
            op.start,
          );
        }

        const value = lexed[++i];
        if (value?.token !== Token.Value) {
          throw new ParseError(`Missing operand for column @${token.text}`, token.start);
        }

        const property = column.property ?? token.text;
        if (column.type === PropertyType.Number) {
          const n = Number(value.text);
          if (value.text.trim() === '' || isNaN(n)) {
            throw new ParseError(`Expected a number for @${token.text}`, value.start);
          }
          exprs.push({ type: 'compare', property, op: compareOp, value: n, caseSensitive: true });
        } else if (compareOp === '~') {
          // accepts either /pattern/flags or a bare pattern
          const m = /^\/(.+)\/([a-z]*)$/.exec(value.text);
          const source = m ? m[1] : value.text;
          const flags = m ? m[2] : '';
          checkRegex(source, flags, value.start);
          exprs.push({
            type: 'compare',
            property,
            op: '~',
            value: source,
            caseSensitive: !flags.includes('i'),
          });
        } else {
          exprs.push({
            type: 'compare',
            property,
            op: compareOp,
            value: value.text,
            caseSensitive: true,
          });
        }
        break;
      case Token.Text:
        text.push(token.text.trim());
        break;
      default:
        throw new Error(`Illegal token ${token.token}`);
    }
  }

  const joinedText = text.join(' ').trim();
  if (joinedText) {
    if (regex) {
      checkRegex(joinedText, caseSensitive ? '' : 'i', 0);
    }
    exprs.push({ type: 'text', value: joinedText, regex, caseSensitive });
  }

  if (exprs.length === 0) {
    return null;
  }

  return exprs.length === 1 ? exprs[0] : { type: 'and', exprs };
};

/** Parses a query string into the protocol AST. See {@link compile}. */
export const parseQuery = (input: string, schema: QuerySchema, options?: ICompileOptions) =>
  compile(lex(input), schema, options);

/** A hint describing the query syntax, for placeholders and tooltips (#92). */
export const queryHelp = (schema: QuerySchema) => {
  const columns = Object.entries(schema)
    .map(([name, def]) => (def.description ? `@${name} (${def.description})` : `@${name}`))
    .join(', ');
  const example = Object.entries(schema).find(([, d]) => d.type === PropertyType.Number)?.[0];
  return (
    'Filter by text, or by column with @column<op>value. ' +
    `Columns: ${columns}. ` +
    'Operators: = != < <= > >= for numbers; = != ~= (regex, e.g. /^foo/i) for text. ' +
    'Quote values with spaces. ' +
    (example ? `Example: @${example}>1000 render` : '')
  ).trim();
};
