const STORAGE_KEY = 'hgame.webasset.drama-selection.v1';
const TABS = new Set(['storyboard', 'scenes', 'characters', 'props', 'source']);

export function readDramaSelection(storage) {
  const selection = { projectId: '', tab: 'storyboard', chapters: Object.create(null) };
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage).getItem(STORAGE_KEY));
    if (typeof saved?.projectId === 'string') selection.projectId = saved.projectId;
    if (TABS.has(saved?.tab)) selection.tab = saved.tab;
    for (const [projectId, chapterId] of Object.entries(saved?.chapters ?? {})) {
      if (Number.isSafeInteger(chapterId) && chapterId > 0) selection.chapters[projectId] = chapterId;
    }
  } catch {
    // A blocked store or an invalid saved value leaves the defaults available.
  }
  return selection;
}

export function writeDramaSelection(selection, storage) {
  try {
    (storage ?? globalThis.localStorage).setItem(STORAGE_KEY, JSON.stringify(selection));
  } catch {
    // The current page can still navigate when browser storage is unavailable.
  }
}

export function restoreDramaChapter(chapters, previousId) {
  const match = chapters.find((chapter) => Number(chapter.chapter_id) === previousId);
  const chapterId = (match ?? chapters[0])?.chapter_id;
  return chapterId == null ? null : Number(chapterId);
}
