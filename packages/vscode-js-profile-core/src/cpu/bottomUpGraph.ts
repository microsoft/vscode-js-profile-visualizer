/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Category } from '../common/model';
import { IComputedNode, IGraphNode, ILocation, IProfileModel, walkNodes } from './model';

export class BottomUpNode implements IGraphNode {
  public static root() {
    return new BottomUpNode({
      id: -1,
      category: Category.System,
      selfTime: 0,
      aggregateTime: 0,
      ticks: 0,
      callFrame: {
        functionName: '(root)',
        lineNumber: -1,
        columnNumber: -1,
        scriptId: '0',
        url: '',
      },
    });
  }

  public children: { [id: number]: BottomUpNode } = {};
  public aggregateTime = 0;
  public selfTime = 0;
  public ticks = 0;
  public childrenSize = 0;

  public get id() {
    return this.location.id;
  }

  public get callFrame() {
    return this.location.callFrame;
  }

  public get src() {
    return this.location.src;
  }

  public get category() {
    return this.location.category;
  }

  constructor(
    public readonly location: ILocation,
    public readonly parent?: BottomUpNode,
  ) {}

  public addNode(node: IComputedNode, includeAggregate = true) {
    this.selfTime += node.selfTime;
    if (includeAggregate) {
      this.aggregateTime += node.aggregateTime;
    }
  }

  public toJSON(): IGraphNode {
    return {
      children: this.children,
      childrenSize: this.childrenSize,
      aggregateTime: this.aggregateTime,
      selfTime: this.selfTime,
      ticks: this.ticks,
      id: this.id,
      category: this.category,
      callFrame: this.callFrame,
    };
  }
}

/**
 * Adds `node` to the graph: it goes into the graph node for its own location,
 * then into the graph nodes for each of its callers in turn. Returns the graph
 * nodes it was added to.
 */
const processNode = (
  root: BottomUpNode,
  node: IComputedNode,
  model: IProfileModel,
  onStack: Map<BottomUpNode, number>,
) => {
  const graphNodes: BottomUpNode[] = [];
  let aggregate = root;
  for (let caller: IComputedNode | undefined = node; caller; ) {
    let child = aggregate.children[caller.locationId];
    if (!child) {
      child = new BottomUpNode(model.locations[caller.locationId], aggregate);
      aggregate.childrenSize++;
      aggregate.children[caller.locationId] = child;
    }

    // If an ancestor of this node was already added to the same graph node
    // (a recursive call), its aggregate time already includes this node's.
    const count = onStack.get(child) ?? 0;
    child.addNode(node, count === 0);
    onStack.set(child, count + 1);
    graphNodes.push(child);

    aggregate = child;
    caller = caller.parent ? model.nodes[caller.parent] : undefined;
  }

  return graphNodes;
};

/**
 * Creates a bottom-up graph of the process information
 */
export const createBottomUpGraph = (model: IProfileModel) => {
  const root = BottomUpNode.root();
  const onStack = new Map<BottomUpNode, number>();
  const added: BottomUpNode[][] = [];

  walkNodes(model.nodes, {
    enter: node => {
      added.push(processNode(root, node, model, onStack));
      // Only the top of each call tree counts toward the total time.
      root.addNode(node, node.parent === undefined);
    },
    exit: () => {
      for (const graphNode of added.pop() as BottomUpNode[]) {
        onStack.set(graphNode, (onStack.get(graphNode) as number) - 1);
      }
    },
  });

  return root;
};
