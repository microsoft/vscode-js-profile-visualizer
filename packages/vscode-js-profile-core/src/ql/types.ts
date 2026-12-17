/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

export enum PropertyType {
  String,
  Number,
}

export interface IPropertyToPrimitiveType {
  [PropertyType.Number]: number;
  [PropertyType.String]: string;
}

/** A column users can filter on with `@column`. */
export interface IColumnDefinition {
  type: PropertyType;
  /** Protocol property name, if different from the column name (an alias). */
  property?: string;
  description?: string;
}

/** The set of `@columns` available for a kind of document. */
export type QuerySchema = { [column: string]: IColumnDefinition };

export interface IBasePropertyDefinition<TNode, TProp extends PropertyType> {
  type: TProp;
  accessor: (node: TNode) => IPropertyToPrimitiveType[TProp];
}

export type StringPropertyDefinition<T> = IBasePropertyDefinition<T, PropertyType.String>;
export type NumberPropertyDefinition<T> = IBasePropertyDefinition<T, PropertyType.Number>;
export type Property<T> = StringPropertyDefinition<T> | NumberPropertyDefinition<T>;
