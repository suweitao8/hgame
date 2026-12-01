import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spokenText } from './drama-shot-timing.mjs';

const projectFiles = ['project.json', 'characters.json', 'chapters.json', 'glossary.json', 'scenes.json', 'props.json'];
const textFields = new Set([
  'name', 'title', 'summary', 'desc', 'role', 'origin', 'aliases', 'notes', 'characters_present',
  'locations_present', 'factions_present', 'visual', 'endVisual', 'motionAction', 'directing', 'dialogue',
  'speaker', 'prompt', 'shotPrompt', 'motionPrompt', 'generationPrompt', 'stylePrompt', 'negativePrompt',
  'note', 'mood', 'lighting', 'vfxCue', 'sfx', 'bgm', 'arc', 'text', 'subtitle',
]);
const sourceDirs = new Map([['chapters', '.md'], ['storyboards', '.json'], ['design', '.md']]);
const parse = (text) => JSON.parse(text.replace(/^\uFEFF/u, ''));
const digest = (text) => createHash('sha256').update(text).digest('hex');
const escapeRegex = (text) => text.replace(/[.*+?^$()|[\]\\{}]/gu, '\\$&');

function replacer(terms) {
  const matches = new Map(terms);
  for (const target of terms.values()) {
    if (terms.has(target) && terms.get(target) !== target) {
      throw new Error('A replacement target is also a source term: ' + target);
    }
    matches.set(target, target);
  }
  const keys = [...matches.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return (value) => value;
  const pattern = new RegExp('(?:https?://[^\\s<>"）)]+|(?<=\\]\\()[^\\s)]+)|' + keys.map(escapeRegex).join('|'), 'gu');
  return (value) => value.replace(pattern, (match) => matches.get(match) ?? match);
}

function compilation(characters, rules) {
  if (!Array.isArray(rules?.characters) || !rules.characters.length) {
    throw new Error('A non-empty characters array is required');
  }
  const owners = new Map();
  for (const ch of characters) {
    for (const text of [ch.name, ...(ch.aliases || [])]) {
      if (!owners.has(text)) owners.set(text, new Set());
      owners.get(text).add(ch.id);
    }
  }
  const terms = new Map();
  const chosen = new Map();
  const claimed = new Map();
  const claim = (text, id) => {
    const other = [...(owners.get(text) || []), claimed.get(text)].find((owner) => owner && owner !== id);
    if (other) throw new Error('Ambiguous cast term ' + text + ' belongs to ' + other);
    claimed.set(text, id);
  };
  for (const entry of rules.characters) {
    const { id, from, name } = entry;
    const current = characters.find((ch) => ch.id === id);
    if (!current || chosen.has(id) || typeof from !== 'string' || !from.trim() ||
        typeof name !== 'string' || !name.trim() || ![from, name].includes(current.name)) {
      throw new Error('Invalid cast rule for ' + id);
    }
    chosen.set(id, name);
    for (const [oldText, newText] of [[from, name], ...Object.entries(entry.terms || {})]) {
      if (!oldText.trim() || typeof newText !== 'string' || !newText.trim()) {
        throw new Error('Empty cast replacement for ' + id);
      }
      claim(oldText, id);
      claim(newText, id);
      if (oldText === newText) continue;
      if (terms.has(oldText) && terms.get(oldText) !== newText) {
        throw new Error('Conflicting cast replacements for ' + oldText);
      }
      terms.set(oldText, newText);
    }
  }
  return { terms, chosen };
}

function collectPhrases(terms, entries) {
  const phrases = new Map(terms);
  for (const [from, to] of Object.entries(entries || {})) {
    if (!from.trim() || typeof to !== 'string' || !to.trim() || phrases.has(from)) {
      throw new Error('Invalid or duplicate phrase ' + from);
    }
    if (from !== to) phrases.set(from, to);
  }
  return phrases;
}

export function createCastSeedReplacer(characters, rules) {
  const { terms, chosen } = compilation(characters, rules);
  if (characters.some((ch) => chosen.has(ch.id) && ch.name !== chosen.get(ch.id))) return (value) => value;
  return replacer(collectPhrases(terms, rules.phrases));
}

function rewriteFields(value, replace, key) {
  if (Array.isArray(value)) return value.map((item) => rewriteFields(item, replace, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([field, item]) => [
      field, field === 'speechCheck' ? item : rewriteFields(item, replace, field),
    ]));
  }
  return typeof value === 'string' && textFields.has(key) ? replace(value) : value;
}

function isSourceFile(file) {
  if (projectFiles.includes(file)) return true;
  const [directory, name, extra] = file.split('/');
  return !extra && /^[^\\/:]+$/u.test(name || '') && name !== '.' && name !== '..' &&
    sourceDirs.has(directory) && name.endsWith(sourceDirs.get(directory));
}

function scanSources(dir) {
  const files = projectFiles.filter((file) => fs.existsSync(path.join(dir, file)));
  for (const [directory, extension] of sourceDirs) {
    const location = path.join(dir, directory);
    if (!fs.existsSync(location)) continue;
    for (const item of fs.readdirSync(location, { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith(extension)) files.push(directory + '/' + item.name);
    }
  }
  return files.sort();
}

export function planCastLocalization(projectDir, rules) {
  const dir = path.resolve(projectDir);
  const sources = scanSources(dir);
  const chars = parse(fs.readFileSync(path.join(dir, 'characters.json'), 'utf8'));
  const { terms, chosen } = compilation(chars, rules);
  const phrases = collectPhrases(terms, rules.phrases);
  const chapterRules = new Map();
  for (const [name, entries] of Object.entries(rules.chapters || {})) {
    if (!sources.includes('chapters/' + name)) throw new Error('Unknown chapter ' + name);
    const merged = new Map(phrases);
    for (const [from, to] of Object.entries(entries)) {
      if (!from.trim() || typeof to !== 'string' || !to.trim() || merged.has(from)) {
        throw new Error('Invalid or duplicate phrase in ' + name + ': ' + from);
      }
      if (from !== to) merged.set(from, to);
    }
    chapterRules.set('chapters/' + name, replacer(merged));
  }
  const replace = replacer(phrases);
  const chapterIndex = sources.includes('chapters.json')
    ? parse(fs.readFileSync(path.join(dir, 'chapters.json'), 'utf8'))
    : [];
  const chapterSources = new Map(chapterIndex.map((chapter) => [Number(chapter.chapter_id), chapter.file]));
  const chapterReplacer = (chapterId, sourceFile) => {
    const fallback = 'chapters/' + String(chapterId).padStart(3, '0') + '.md';
    const source = sourceFile || chapterSources.get(Number(chapterId)) || fallback;
    return chapterRules.get(source.replaceAll('\\', '/')) || replace;
  };
  const files = new Map();
  const speechChanges = [];
  for (const file of sources) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    let after;
    if (file.endsWith('.md')) {
      after = (chapterRules.get(file) || replace)(source);
    } else {
      const before = parse(source);
      const isStoryboard = file.startsWith('storyboards/');
      const chapterReplace = isStoryboard
        ? chapterReplacer(before.chapterId ?? path.basename(file, '.json'))
        : replace;
      const data = file === 'chapters.json'
        ? before.map((chapter) => rewriteFields(chapter, chapterReplacer(chapter.chapter_id, chapter.file)))
        : rewriteFields(before, chapterReplace);
      if (file === 'characters.json') {
        for (const ch of data) {
          if (!chosen.has(ch.id)) continue;
          ch.name = chosen.get(ch.id);
          if (Array.isArray(ch.aliases)) ch.aliases = [...new Set(ch.aliases)].filter((alias) => alias !== ch.name);
        }
      }
      if (isStoryboard) {
        for (const [index, shot] of (data.shots || []).entries()) {
          const old = before.shots[index];
          if (old.audioType === 'silent' || (!old.videoUrl && !old.audioUrl) ||
              spokenText(old.dialogue) === spokenText(shot.dialogue)) continue;
          speechChanges.push({
            file, shotId: shot.id, from: old.dialogue, to: shot.dialogue,
            videoUrl: old.videoUrl || '', audioUrl: old.audioUrl || '',
          });
          if (shot.speechCheck) shot.speechCheck = { ...shot.speechCheck, status: 'review' };
        }
      }
      if (JSON.stringify(before) === JSON.stringify(data)) continue;
      const newline = source.includes('\r\n') ? '\r\n' : '\n';
      after = (source.startsWith('\uFEFF') ? '\uFEFF' : '') +
        JSON.stringify(data, null, 2).replaceAll('\n', newline) + newline;
    }
    if (source !== after) files.set(file, { before: source, after });
  }
  return { dir, files, speechChanges };
}

function atomicWrite(file, { before, after }, reason) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, after, { flag: 'wx' });
    if (fs.readFileSync(file, 'utf8') !== before) throw new Error(file + ' ' + reason);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function verifySources(dir, files, reason) {
  for (const [file, change] of files) {
    if (!isSourceFile(file) || fs.readFileSync(path.join(dir, file), 'utf8') !== change.before) {
      throw new Error(file + ' ' + reason);
    }
  }
}

function writeChanges(dir, files, reason) {
  const written = [];
  try {
    for (const [file, change] of files) {
      atomicWrite(path.join(dir, file), change, reason);
      written.push([file, change]);
    }
  } catch (error) {
    for (const [file, change] of written.reverse()) {
      const target = path.join(dir, file);
      if (fs.readFileSync(target, 'utf8') === change.after) {
        atomicWrite(target, { before: change.after, after: change.before }, reason);
      }
    }
    throw error;
  }
}

export function applyCastLocalization({ dir, files, speechChanges }) {
  if (!files.size) return null;
  const reason = 'changed since preview';
  verifySources(dir, files, reason);
  const name = 'cast-localization-' + new Date().toISOString().replace(/[:.]/gu, '-') + '-' + randomUUID().slice(0, 8);
  const backupDir = path.join(dir, '.backups', name);
  for (const [file, change] of files) {
    const backup = path.join(backupDir, 'original', file);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, change.before, { flag: 'wx' });
  }
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({
    files: [...files].map(([file, change]) => ({ file, before: digest(change.before), after: digest(change.after) })),
    speechChanges,
  }, null, 2) + '\n', { flag: 'wx' });
  writeChanges(dir, files, reason);
  return name;
}

export function restoreCastLocalization(projectDir, backup) {
  if (!/^cast-localization-[\da-z-]+$/iu.test(backup)) throw new Error('Invalid cast backup name');
  const dir = path.resolve(projectDir);
  const backupDir = path.join(dir, '.backups', backup);
  const manifest = parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  const files = new Map();
  for (const entry of manifest.files) {
    if (!isSourceFile(entry.file)) throw new Error('Invalid file in cast backup');
    const before = fs.readFileSync(path.join(dir, entry.file), 'utf8');
    const after = fs.readFileSync(path.join(backupDir, 'original', entry.file), 'utf8');
    const currentDigest = digest(before);
    if (digest(after) !== entry.before) throw new Error(entry.file + ' backup checksum mismatch');
    if (currentDigest === entry.before) continue;
    if (currentDigest !== entry.after) throw new Error(entry.file + ' changed since localization');
    files.set(entry.file, { before, after });
  }
  writeChanges(dir, files, 'changed since localization');
  return files.size;
}
