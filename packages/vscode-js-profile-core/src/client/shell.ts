/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { IModelClient, IModelLoadProgress } from '../model/protocol';

const phaseLabels: { [K in IModelLoadProgress['phase']]: string } = {
  reading: 'Reading profile…',
  parsing: 'Parsing profile…',
  indexing: 'Indexing…',
  ready: 'Ready',
  error: 'Error',
};

const getShell = () => document.getElementById('shell');

/** Removes the loading shell rendered by the host HTML. Idempotent. */
export const hideShell = () => {
  const shell = getShell();
  if (shell) {
    shell.hidden = true;
  }
};

/** Updates the loading shell, if it's still shown. */
export const setShellProgress = (p: IModelLoadProgress) => {
  const shell = getShell();
  if (!shell || shell.hidden) {
    return;
  }

  const label = shell.querySelector('.label');
  const bar = shell.querySelector<HTMLElement>('.bar > div');
  if (p.phase === 'error') {
    shell.classList.add('error');
    shell.style.pointerEvents = 'auto';
    if (label) {
      label.textContent = `Could not load the profile: ${p.error ?? 'unknown error'}`;
    }
    return;
  }

  if (label) {
    label.textContent = phaseLabels[p.phase];
  }
  if (bar) {
    bar.style.width = p.progress >= 0 ? `${Math.round(p.progress * 100)}%` : '100%';
    bar.style.opacity = p.progress >= 0 ? '1' : '0.5';
  }
};

/**
 * Shows the client's load progress in the shell, and hides the shell once the
 * model is ready. Views that render their own loading UI can call
 * {@link hideShell} earlier.
 */
export const bindShell = (client: IModelClient) => {
  const off = client.onProgress(setShellProgress);
  client.ready.then(
    () => {
      off();
      hideShell();
    },
    () => off(),
  );
};
