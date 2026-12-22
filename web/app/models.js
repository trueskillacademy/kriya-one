// The Claude models the model menus offer: asked of the server when a menu opens (GET /api/master/models: Claude Code's
// own /model list, server/claudemodels.ts), so a model released while the page is open shows without a reload.
import { api } from '/ui/app/api.js';
import { S } from '/ui/app/state.js';

export async function loadModels() {
  const r = await api('/api/master/models');
  if (S.config && Array.isArray(r.models)) S.config.modelChoices = r.models;
}
