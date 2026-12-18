/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import { formatDistance } from 'vscode-js-profile-core/src/client/format';
import { uniqueDomId } from 'vscode-js-profile-core/src/client/ids';
import { hideShell } from 'vscode-js-profile-core/src/client/shell';
import {
  EdgeType,
  HeapSortBy,
  IModelClient,
  NodeType,
} from 'vscode-js-profile-core/src/model/protocol';
import { ColorClass, IFlameTheme, locationColor, readTheme } from '../flame/colors';
import { createLiveRegion } from '../flame/controls';
import { h, icon, loadError } from '../flame/dom';
import styles from '../flame/flame.css';
import { formatPercent, formatValue } from '../flame/ticks';
import rstyles from '../retainers/retainers.css';
import {
  addRetainers,
  CHILD_LIMIT,
  buildRetainerTree,
  edgeLabel,
  IRetainerTreeNode,
  layoutRetainers,
} from '../retainers/tree';

const DEFAULT_DEPTH = 4;
const MAX_DEPTH = 12;
const MAX_NODES = 400;
const EXPAND_LIMIT = 25;
const ROW = 21;
const MIN_NODE_PX = 3;

const nodeTypeNames: { [K in NodeType]: string } = {
  [NodeType.Hidden]: 'hidden',
  [NodeType.Array]: 'array',
  [NodeType.String]: 'string',
  [NodeType.Object]: 'object',
  [NodeType.Code]: 'code',
  [NodeType.Closure]: 'closure',
  [NodeType.RegExp]: 'regexp',
  [NodeType.Number]: 'number',
  [NodeType.Native]: 'native',
  [NodeType.Synthetic]: 'synthetic',
  [NodeType.ConcatString]: 'concatenated string',
  [NodeType.SliceString]: 'sliced string',
  [NodeType.BigInt]: 'bigint',
  [NodeType.ObjectShape]: 'object shape',
  [NodeType.Other]: 'other',
};

const typeClass = (type: NodeType): ColorClass => {
  switch (type) {
    case NodeType.Object:
    case NodeType.Closure:
    case NodeType.RegExp:
      return ColorClass.User;
    case NodeType.Array:
    case NodeType.String:
    case NodeType.ConcatString:
    case NodeType.SliceString:
    case NodeType.Number:
    case NodeType.BigInt:
      return ColorClass.Module;
    case NodeType.Native:
      return ColorClass.GC;
    default:
      return ColorClass.System;
  }
};

const nodeColor = (theme: IFlameTheme, type: NodeType, index: number) => {
  const [r, g, b] = locationColor(theme, typeClass(type), index);
  return `rgb(${r},${g},${b})`;
};

const distanceText = (d: number) => formatDistance(d, 'unreachable');

const nodeName = (n: { name: string; id: number }) => `${n.name || '(anonymous)'} @${n.id}`;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Index of the node to show. Given by the table view in VS Code; in the
 * playground (no index) the first member of the largest class is used.
 */
const resolveIndex = async (client: IModelClient, consts: Record<string, unknown>) => {
  if (typeof consts.SNAPSHOT_INDEX === 'number') {
    return consts.SNAPSHOT_INDEX;
  }
  const groups = await client.call('heap.getClassGroups', 0, 1, HeapSortBy.RetainedSize);
  const group = groups.rows[0];
  const members =
    group &&
    (await client.call('heap.getClassMembers', group.index, 0, 1, HeapSortBy.RetainedSize));
  if (!members?.rows.length) {
    throw new Error('The snapshot has no objects');
  }
  return members.rows[0].index;
};

/**
 * Retainers of a heap snapshot object, as an icicle: the object at the top,
 * the objects retaining it below. Click selects, double-click focuses a
 * subtree, and leaves can be expanded on demand.
 */
export const mount: ViewMount = (container, client, host, config) => {
  let disposed = false;
  let theme = readTheme();
  let totalSize = 1;
  let depth = DEFAULT_DEPTH;
  let rootIndex: number | undefined;
  let tree: IRetainerTreeNode | undefined;
  let selected: IRetainerTreeNode | undefined;
  let focus: IRetainerTreeNode | undefined;
  let generation = 0;
  let loads = 0;
  const rootHistory: number[] = [];

  const status = h('div', { className: styles.status, 'data-testid': 'status' }, 'Loading…');
  const setStatus = (text: string, isError = false) => {
    status.textContent = text;
    status.classList.toggle(styles.error, isError);
  };

  const title = h('span', { className: rstyles.title, 'data-testid': 'retainers-title' });
  const depthLabel = h('span', { 'data-testid': 'retainers-depth' }, String(depth));
  const setDepth = (d: number) => {
    depth = Math.max(1, Math.min(MAX_DEPTH, d));
    depthLabel.textContent = String(depth);
    load();
  };
  const backButton = h(
    'button',
    {
      className: styles.iconButton,
      title: 'Back to the previous object',
      'aria-label': 'Back',
      disabled: true,
      onClick: () => {
        const prev = rootHistory.pop();
        if (prev !== undefined) {
          rootIndex = prev;
          load();
        }
      },
    },
    icon('arrow-left'),
  );

  const toolbar = h(
    'div',
    { className: styles.toolbar },
    backButton,
    h('span', { className: styles.muted }, 'Retainers of'),
    title,
    h(
      'span',
      { className: rstyles.depth, title: 'Retainer depth to load' },
      'Depth',
      h(
        'button',
        {
          className: styles.iconButton,
          title: 'Less retainer depth',
          'aria-label': 'Less retainer depth',
          'data-testid': 'depth-less',
          onClick: () => setDepth(depth - 1),
        },
        icon('remove'),
      ),
      depthLabel,
      h(
        'button',
        {
          className: styles.iconButton,
          title: 'More retainer depth',
          'aria-label': 'More retainer depth',
          'data-testid': 'depth-more',
          onClick: () => setDepth(depth + 1),
        },
        icon('add'),
      ),
    ),
    h(
      'button',
      {
        className: styles.iconButton,
        title: 'Reset zoom',
        'aria-label': 'Reset zoom',
        onClick: () => {
          focus = undefined;
          render();
        },
      },
      icon('screen-normal'),
    ),
    status,
  );

  const canvas = h('div', { className: rstyles.canvas });
  const icicle = h(
    'div',
    {
      className: rstyles.icicle,
      tabindex: 0,
      role: 'tree',
      'aria-label': 'Retainers',
      'data-testid': 'retainers',
    },
    canvas,
  );
  const details = h('section', { className: styles.details, 'data-testid': 'details' });
  details.hidden = true;
  const live = createLiveRegion();
  const idPrefix = uniqueDomId('retainer');
  const view = h('div', { className: styles.view }, toolbar, icicle, details, live.element);
  container.replaceChildren(view);

  const select = (n: IRetainerTreeNode | undefined) => {
    selected = n;
    if (n) {
      live.announce(
        `${nodeName(n.node)}, retained ${formatValue(n.node.retainedSize, 'bytes')}${
          n.parent ? `, retains ${nodeName(n.parent.node)} via ${edgeLabel(n.node)}` : ''
        }`,
      );
    }
    render();
  };

  const expand = async (n: IRetainerTreeNode) => {
    const gen = generation;
    try {
      const rows = await client.call(
        'heap.getRetainers',
        n.node.index,
        0,
        EXPAND_LIMIT,
        HeapSortBy.Distance,
      );
      if (gen !== generation || disposed) {
        return;
      }
      const added = addRetainers(n, rows.rows);
      setStatus(added ? `Loaded ${added} retainer${added === 1 ? '' : 's'}` : 'No more retainers');
      render();
    } catch (e) {
      setStatus(errorText(e), true);
    }
  };

  const reroot = (index: number) => {
    if (rootIndex !== undefined) {
      rootHistory.push(rootIndex);
    }
    rootIndex = index;
    load();
  };

  const renderDetails = () => {
    const n = selected;
    if (!n) {
      details.hidden = true;
      details.replaceChildren();
      return;
    }
    const node = n.node;
    const path: IRetainerTreeNode[] = [];
    for (let p: IRetainerTreeNode | undefined = n; p; p = p.parent) {
      path.push(p);
    }
    details.hidden = false;
    details.replaceChildren(
      h(
        'div',
        { className: styles.detailsTop },
        h(
          'div',
          { className: styles.detailsHeader },
          h('span', {
            className: styles.swatch,
            style: `background:${nodeColor(theme, node.type, node.index)}`,
          }),
          h(
            'span',
            { className: styles.detailsName, 'data-testid': 'details-name' },
            nodeName(node),
          ),
          h('span', { className: styles.muted }, nodeTypeNames[node.type] ?? ''),
          h('span', { className: styles.spacer }),
          n.expandable
            ? h(
                'button',
                {
                  className: styles.iconButton,
                  title: 'Load the retainers of this object',
                  'data-testid': 'details-expand',
                  onClick: () => expand(n),
                },
                icon('unfold'),
                'Load retainers',
              )
            : null,
          h(
            'button',
            {
              className: styles.iconButton,
              title: 'Zoom to this object (double-click)',
              'aria-label': 'Zoom',
              onClick: () => {
                focus = n;
                render();
              },
            },
            icon('zoom-in'),
          ),
          n.parent
            ? h(
                'button',
                {
                  className: styles.iconButton,
                  title: 'Show the retainers of this object',
                  'data-testid': 'details-reroot',
                  onClick: () => reroot(node.index),
                },
                icon('type-hierarchy-super'),
                'Show its retainers',
              )
            : null,
          h(
            'button',
            {
              className: styles.iconButton,
              title: 'Close',
              'aria-label': 'Close',
              onClick: () => select(undefined),
            },
            icon('close'),
          ),
        ),
        h(
          'div',
          { className: styles.detailsStats },
          h('span', {}, 'Self ', h('strong', {}, formatValue(node.selfSize, 'bytes'))),
          h(
            'span',
            {},
            'Retained ',
            h('strong', {}, formatValue(node.retainedSize, 'bytes')),
            ` (${formatPercent(node.retainedSize, totalSize)})`,
          ),
          h('span', { className: styles.muted }, `Distance ${distanceText(node.distance)}`),
          n.parent
            ? h(
                'span',
                { className: styles.muted },
                `Retains ${nodeName(n.parent.node)} via ${edgeLabel(node)}`,
              )
            : null,
        ),
      ),
      h('div', { className: styles.stackTitle }, 'Retainer path'),
      h(
        'ol',
        { className: `${styles.stack} ${rstyles.path}` },
        ...path.map(p =>
          h(
            'li',
            {
              className: styles.frame,
              'aria-current': p === n ? 'true' : undefined,
              'data-testid': 'path-node',
            },
            h(
              'button',
              { className: styles.frameSelect, onClick: () => select(p) },
              h('span', {
                className: styles.swatch,
                style: `background:${nodeColor(theme, p.node.type, p.node.index)}`,
              }),
              h('span', { className: styles.frameName }, nodeName(p.node)),
              h(
                'span',
                { className: styles.frameLoc },
                p.parent
                  ? `${edgeLabel(p.node)} → ${nodeName(p.parent.node)}`
                  : '(selected object)',
              ),
            ),
          ),
        ),
      ),
    );
  };

  const render = () => {
    if (!tree) {
      canvas.replaceChildren();
      renderDetails();
      return;
    }
    const width = icicle.clientWidth || 800;
    const { nodes, more } = layoutRetainers(tree, focus);
    const items: HTMLElement[] = [];
    let maxDepth = 0;
    const top = (n: IRetainerTreeNode) => n.depth * ROW;
    for (const n of nodes) {
      const px = (n.x1 - n.x0) * width;
      if (px < MIN_NODE_PX) {
        continue;
      }
      maxDepth = Math.max(maxDepth, n.depth + (n.expandable ? 1 : 0));
      const node = n.node;
      const label = n.parent
        ? [h('span', { className: rstyles.edge }, `${edgeLabel(node)} in `), nodeName(node)]
        : [nodeName(node)];
      const el = h(
        'div',
        {
          className: [
            rstyles.node,
            n === selected ? rstyles.selected : '',
            node.edgeType === EdgeType.Weak ? rstyles.weak : '',
          ].join(' '),
          role: 'treeitem',
          'aria-selected': n === selected ? 'true' : 'false',
          'aria-level': n.depth + 1,
          'data-testid': 'retainer',
          'data-index': node.index,
          id: `${idPrefix}-${node.index}-${n.depth}`,
          title: [
            nodeName(node),
            `${nodeTypeNames[node.type] ?? ''} · self ${formatValue(
              node.selfSize,
              'bytes',
            )} · retained ${formatValue(node.retainedSize, 'bytes')} · distance ${distanceText(
              node.distance,
            )}`,
            n.parent ? `retains ${nodeName(n.parent.node)} via ${edgeLabel(node)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          style: `left:${n.x0 * 100}%;width:${(n.x1 - n.x0) * 100}%;top:${top(
            n,
          )}px;background:${nodeColor(theme, node.type, node.index)};color:${theme.boxText}`,
          onClick: () => select(n),
          onDblclick: () => {
            focus = n === focus ? undefined : n;
            render();
          },
        },
        ...label,
        h('span', { className: rstyles.size }, formatValue(node.retainedSize, 'bytes')),
      );
      items.push(el);
      if (n.expandable && px >= 24) {
        items.push(
          h(
            'button',
            {
              className: rstyles.more,
              title: 'Load retainers',
              'data-testid': 'retainer-more',
              style: `left:${n.x0 * 100}%;width:${(n.x1 - n.x0) * 100}%;top:${top(n) + ROW}px`,
              onClick: () => expand(n),
            },
            '+ retainers',
          ),
        );
      }
    }
    for (const m of more) {
      if ((m.x1 - m.x0) * width < 16) {
        continue;
      }
      maxDepth = Math.max(maxDepth, m.depth);
      items.push(
        h(
          'button',
          {
            className: rstyles.more,
            title: `Show ${Math.min(m.hidden, CHILD_LIMIT)} more of ${m.hidden} hidden retainers`,
            'data-testid': 'retainer-hidden',
            'data-depth': m.depth,
            style: `left:${m.x0 * 100}%;width:${(m.x1 - m.x0) * 100}%;top:${m.depth * ROW}px`,
            onClick: () => {
              m.parent.limit += CHILD_LIMIT;
              render();
            },
          },
          `+${m.hidden} more`,
        ),
      );
    }
    canvas.style.height = `${(maxDepth + 1) * ROW + 8}px`;
    canvas.replaceChildren(...items);
    // the tree keeps focus; the selected node is its active descendant
    const active =
      selected &&
      canvas.querySelector(`[id="${idPrefix}-${selected.node.index}-${selected.depth}"]`);
    if (active) {
      icicle.setAttribute('aria-activedescendant', active.id);
    } else {
      icicle.removeAttribute('aria-activedescendant');
    }
    renderDetails();
  };

  // keyboard navigation over the tree
  icicle.addEventListener('keydown', e => {
    const n = selected ?? tree;
    if (!n) {
      return;
    }
    let next: IRetainerTreeNode | undefined;
    const siblings = n.parent?.children ?? [];
    const i = siblings.indexOf(n);
    switch (e.key) {
      case 'ArrowUp':
        next = n.parent;
        break;
      case 'ArrowDown':
        next = n.children[0];
        if (!next && n.expandable) {
          expand(n);
        }
        break;
      case 'ArrowLeft':
        next = siblings[i - 1];
        break;
      case 'ArrowRight':
        next = siblings[i + 1];
        break;
      case 'Enter':
        focus = n === focus ? undefined : n;
        render();
        e.preventDefault();
        return;
      case 'Escape':
        select(undefined);
        e.preventDefault();
        return;
      default:
        return;
    }
    e.preventDefault();
    if (next) {
      select(next);
      icicle.querySelector(`.${rstyles.selected}`)?.scrollIntoView({ block: 'nearest' });
    }
  });

  const ro = new ResizeObserver(() => render());
  ro.observe(icicle);
  const mo = new MutationObserver(() => {
    theme = readTheme();
    render();
  });
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const load = async () => {
    const gen = ++generation;
    setStatus('Loading…');
    try {
      const [index, info] = await Promise.all([
        rootIndex ?? resolveIndex(client, config.consts),
        client.call('heap.getInfo'),
      ]);
      hideShell();
      rootIndex = index;
      totalSize = info.totalSize || 1;
      const graph = await client.call('heap.getRetainerGraph', index, depth, MAX_NODES);
      if (gen !== generation || disposed) {
        return;
      }
      tree = buildRetainerTree(graph, index, depth, graph.length >= MAX_NODES);
      selected = tree;
      focus = undefined;
      backButton.disabled = rootHistory.length === 0;
      if (!tree) {
        title.textContent = '';
        setStatus(`Object ${index} was not found`, true);
      } else {
        title.textContent = nodeName(tree.node);
        title.title = nodeName(tree.node);
        // lets VS Code restore the panel after a reload
        const state = host.getState<Record<string, unknown>>();
        host.setState({
          ...(state && typeof state === 'object' ? state : {}),
          retainers: { uri: config.documentUri, index, name: tree.node.name },
        });
        setStatus(
          `${graph.length} objects${
            graph.length >= MAX_NODES ? ' (capped)' : ''
          }, depth ≤ ${depth}`,
        );
      }
      render();
      loads++;
    } catch (e) {
      hideShell();
      const loadFailed = await client.ready.then(
        () => false,
        () => true,
      );
      if (loadFailed && !disposed) {
        view.replaceChildren(loadError(errorText(e)));
      } else {
        setStatus(errorText(e), true);
      }
    }
  };

  load();

  // test hook: lets e2e tests pick objects from the model, so they don't
  // depend on the contents of the fixture
  const debug = {
    client,
    childLimit: CHILD_LIMIT,
    get rootIndex() {
      return rootIndex;
    },
    /** Number of completed loads (the initial one and re-roots). */
    get loads() {
      return loads;
    },
    reroot,
  };
  const w = window as unknown as { __retainersDebug?: typeof debug };
  w.__retainersDebug = debug;

  return {
    dispose: () => {
      disposed = true;
      ro.disconnect();
      mo.disconnect();
      if (w.__retainersDebug === debug) {
        delete w.__retainersDebug;
      }
    },
  };
};
