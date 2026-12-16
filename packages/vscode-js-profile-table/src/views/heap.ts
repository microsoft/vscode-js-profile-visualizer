/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import { mountCallTreeTable } from './callTree';

/** Table view of a heap profile. */
export const mount: ViewMount = mountCallTreeTable;
