import path from 'node:path';

// Limit the inherited test server to the exact source project. In particular,
// packaged playtests and sibling fixtures must use their own served files.
export function studioOrigin(gameDir) {
  const { HGAME_STUDIO_ORIGIN: origin, HGAME_STUDIO_ROOT: root } = process.env;
  if (!origin || !root || path.relative(root, gameDir)) return null;
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
    throw new Error('Expected a loopback project studio origin');
  }
  return origin;
}
