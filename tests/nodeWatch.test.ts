import { describe, expect, it } from 'vitest';
import { nodeChanged } from '../server/nodeWatch.ts';

const here = process.execPath; // 確かにあるファイル
describe('nodeChanged', () => {
  it('動いている node があり、PATH の node も同じなら何もしない', () => {
    expect(nodeChanged(here, here, here)).toBeNull();
  });
  it('動いている node が無くなったら知らせる', () => {
    expect(nodeChanged('/nonexistent/node', '/nonexistent/node', null)).toMatch(/無くなりました/);
  });
  it('PATH の node が新しい版に変わったら知らせる', () => {
    expect(nodeChanged(here, here, '/opt/homebrew/Cellar/node/99.0.0/bin/node')).toMatch(/変わりました/);
  });
  it('別の node で動かしているときは、PATH の node が違っても何もしない', () => {
    expect(nodeChanged(here, '/usr/local/bin/node', '/opt/homebrew/Cellar/node/99.0.0/bin/node')).toBeNull();
  });
});
