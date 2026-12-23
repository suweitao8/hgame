import { mountProjectSwitch } from './project-switch.mjs';
const root = '/api/hgame/shared/';
const label = document.querySelector('#current-project');
export const project = label.textContent.trim();
mountProjectSwitch(label, project);
const read = async (name, fallback) => {
  try {
    const res = await fetch(root + name, {cache:'no-cache'});
    if (res.ok) return await res.json();
  } catch { /* Individual workspaces report their own load errors. */ }
  return fallback;
};
export const categoriesReady = read('categories.json',{});
export const sharedReady = read('index.json',null);
export function projectKey(key) {
  return key + '.' + project;
}
