/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { PropertyType, QuerySchema, evaluateQuery, heapSnapshotSchema } from '.';
import { ICompileOptions, LexOutput, ParseError, Token, compile, lex, queryHelp } from './parser';

describe('ql', () => {
  describe('lex', () => {
    const ttable: [string, LexOutput][] = [
      ['hello world', [[Token.Text, 'hello world']]],
      [
        '@hello:world',
        [
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, 'world'],
        ],
      ],
      [
        'test @hello:world',
        [
          [Token.Text, 'test '],
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, 'world'],
        ],
      ],
      [
        '@hello:world test',
        [
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, 'world'],
          [Token.Text, ' test'],
        ],
      ],
      [
        '@hello:"world test"',
        [
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, 'world test'],
        ],
      ],
      [
        '@hello:"esca\\"ped"',
        [
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, 'esca"ped'],
        ],
      ],
      [
        `@hello:'esca\\'ped'`,
        [
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, `esca'ped`],
        ],
      ],
      [
        `@hello:'esca\\\\'ped'`,
        [
          [Token.Column, 'hello'],
          [Token.Operator, ':'],
          [Token.Value, `esca\\`],
          [Token.Text, `ped'`],
        ],
      ],
      [
        '@hello!=world',
        [
          [Token.Column, 'hello'],
          [Token.Operator, '!='],
          [Token.Value, 'world'],
        ],
      ],
      [
        '@hello~=/wor.d/i',
        [
          [Token.Column, 'hello'],
          [Token.Operator, '~='],
          [Token.Value, '/wor.d/i'],
        ],
      ],
    ];

    for (const [input, output] of ttable) {
      it(input, () => {
        expect(lex(input).map(l => [l.token, l.text])).to.deep.equal(output);
      });
    }
  });

  describe('compile', () => {
    const schema: QuerySchema = {
      username: { type: PropertyType.String },
      age: { type: PropertyType.Number },
    };

    it('returns null for an empty query', () => {
      expect(compile(lex(''), schema)).to.equal(null);
      expect(compile(lex('   '), schema)).to.equal(null);
    });

    it('compiles free text', () => {
      expect(compile(lex('foo bar'), schema, { regex: true, caseSensitive: false })).to.deep.equal({
        type: 'text',
        value: 'foo bar',
        regex: true,
        caseSensitive: false,
      });
    });

    it('compiles columns with typed values, joined with text', () => {
      expect(compile(lex('test @age>15 @username:"a b"'), schema)).to.deep.equal({
        type: 'and',
        exprs: [
          { type: 'compare', property: 'age', op: '>', value: 15, caseSensitive: true },
          { type: 'compare', property: 'username', op: '=', value: 'a b', caseSensitive: true },
          { type: 'text', value: 'test', regex: false, caseSensitive: false },
        ],
      });
    });

    it('maps operator aliases', () => {
      expect(compile(lex('@age<>3'), schema)).to.deep.include({ op: '!=' });
      expect(compile(lex('@username!=x'), schema)).to.deep.include({ op: '!=' });
    });

    it('compiles regex comparisons', () => {
      expect(compile(lex('@username~=/^u1/i'), schema)).to.deep.equal({
        type: 'compare',
        property: 'username',
        op: '~',
        value: '^u1',
        caseSensitive: false,
      });
      expect(compile(lex('@username~=^u1'), schema)).to.deep.include({
        value: '^u1',
        caseSensitive: true,
      });
    });

    it('resolves column aliases', () => {
      expect(compile(lex('@object:Foo'), heapSnapshotSchema)).to.deep.include({
        property: 'name',
        value: 'Foo',
      });
    });

    const errors: [string, string][] = [
      ['@age*15', 'Unknown operator'],
      ['@nope=1', 'Unknown column'],
      ['@age>abc', 'Expected a number'],
      ['@username~=/(/', 'Invalid regular expression'],
    ];
    for (const [input, message] of errors) {
      it(`throws for ${input}`, () => {
        expect(() => compile(lex(input), schema)).to.throw(ParseError, message);
      });
    }

    it('has a help string listing columns', () => {
      const help = queryHelp(schema);
      expect(help).to.contain('@username');
      expect(help).to.contain('@age');
    });
  });

  describe('evaluate', () => {
    interface IUser {
      username: string;
      age: number;
    }

    const schema: QuerySchema = {
      username: { type: PropertyType.String },
      age: { type: PropertyType.Number },
    };
    const users: IUser[] = [
      { username: 'u11', age: 10 },
      { username: 'u21', age: 20 },
      { username: 'u12', age: 30 },
      { username: 'u22', age: 40 },
    ];

    const ttable: { input: string; out: string[]; options?: ICompileOptions }[] = [
      { input: '', out: ['u11', 'u21', 'u12', 'u22'] },
      { input: 'userU1', out: [], options: { caseSensitive: true } },
      { input: 'userU1', out: ['u11', 'u12'], options: { caseSensitive: false } },
      { input: 'userU.1', out: [], options: { caseSensitive: true, regex: true } },
      { input: 'userU.1', out: ['u11', 'u21'], options: { caseSensitive: false, regex: true } },
      { input: '@age>15', out: ['u21', 'u12', 'u22'] },
      { input: '@age>15 @age<35', out: ['u21', 'u12'] },
      { input: '@username~=/^U2/i', out: ['u21', 'u22'] },
    ];

    for (const { input, out, options } of ttable) {
      it(input || '(empty)', () => {
        const expr = compile(lex(input), schema, { caseSensitive: true, regex: true, ...options });
        const matched = users
          .filter(
            u =>
              !expr ||
              evaluateQuery(
                expr,
                p => u[p as keyof IUser],
                () => `user${u.username}`,
              ),
          )
          .map(u => u.username);
        expect(matched).to.deep.equal(out);
      });
    }
  });
});
