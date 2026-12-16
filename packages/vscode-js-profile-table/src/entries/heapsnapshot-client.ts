/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { bootstrapWebview } from 'vscode-js-profile-core/src/client/bootstrap';
import { mount } from '../views/heapsnapshot';

bootstrapWebview(mount);
