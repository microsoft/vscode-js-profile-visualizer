/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { Color } from 'vscode-webview-tools';
import { observeColors } from 'vscode-webview-tools';

// esbuild can't inline const enums declared in .d.ts files, so spell out the values
const ColorKey = {
  SideBarBackground: 'sideBar-background' as Color,
  SideBarForeground: 'sideBar-foreground' as Color,
  Foreground: 'foreground' as Color,
  TreeIndentGuidesStroke: 'tree-indentGuidesStroke' as Color,
  ChartsRed: 'charts-red' as Color,
  ChartsYellow: 'charts-yellow' as Color,
  ChartsBlue: 'charts-blue' as Color,
  ChartsOrange: 'charts-orange' as Color,
  ChartsPurple: 'charts-purple' as Color,
  ChartsGreen: 'charts-green' as Color,
};
import { Metric } from './baseMetric';
import { createMetrics } from './metrics';
import { ISettings, MessageType, getSteps } from './protocol';
import { IVscodeApi } from './vscodeApi';

export class Settings {
  private changeListeners: (() => void)[] = [];

  public value: ISettings = {
    pollInterval: 1000,
    viewDuration: 30_000,
    zoomLevel: 0,
    enabledMetrics: [],
    splitCharts: false,
    easing: true,
  };

  public colors!: {
    background: string;
    border: string;
    foreground: string;
    graphs: string[];
  };

  public allMetrics = createMetrics();

  public get enabledMetrics() {
    return this.value.enabledMetrics.map(i => this.allMetrics[i]).filter(Boolean);
  }

  public steps = 0;

  constructor(private readonly api: IVscodeApi) {
    this.update(this.value);

    observeColors(c => {
      this.colors = {
        background: c[ColorKey.SideBarBackground],
        foreground: c[ColorKey.SideBarForeground] || c[ColorKey.Foreground],
        border: c[ColorKey.TreeIndentGuidesStroke],
        graphs: [
          c[ColorKey.ChartsRed],
          c[ColorKey.ChartsYellow],
          c[ColorKey.ChartsBlue],
          c[ColorKey.ChartsOrange],
          c[ColorKey.ChartsPurple],
          c[ColorKey.ChartsGreen],
        ],
      };
      this.fireChange();
    });
  }

  public metricColor(metric: Metric) {
    const colors = this.colors.graphs;
    return colors[this.allMetrics.indexOf(metric) % colors.length];
  }

  public onChange(listener: () => void) {
    this.changeListeners.push(listener);
    return () => (this.changeListeners = this.changeListeners.filter(c => c !== listener));
  }

  public setEnabledMetrics(metrics: ReadonlyArray<Metric>) {
    if (
      metrics.length === this.enabledMetrics.length &&
      !metrics.some(m => !this.enabledMetrics.includes(m))
    ) {
      return;
    }

    this.api.postMessage({
      type: MessageType.SetEnabledMetrics,
      keys: metrics.map(m => this.allMetrics.indexOf(m)),
    });

    this.fireChange();
  }

  public toggleMetric(metric: Metric) {
    const enabledMetrics = this.enabledMetrics.includes(metric)
      ? this.enabledMetrics.filter(e => e !== metric)
      : this.enabledMetrics.concat(metric);

    this.setEnabledMetrics(enabledMetrics);
  }

  public update(newValue: ISettings) {
    this.value = newValue;
    this.steps = getSteps(newValue);
    this.fireChange();
  }

  private fireChange() {
    for (const l of this.changeListeners) {
      l();
    }
  }
}
