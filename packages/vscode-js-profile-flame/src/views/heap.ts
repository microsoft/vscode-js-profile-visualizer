/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import { mountFlameChart } from './callTree';

/** Flame graph of a heap profile. */
export const mount: ViewMount = mountFlameChart;
