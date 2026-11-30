// Rewrites release.json from a GitHub release:
//
//   npm run release-data -- v0.5.1
//
// It reads the public API, so it needs no token. It fails, and leaves
// release.json alone, if the release is a draft or is missing any file the
// download section links to: a draft has no public download addresses, and
// desktop.yml attaches its files over several minutes.

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ASSET_FILES, ASSET_KEYS, REPO, type AssetKey, type ReleaseData } from '../release-assets.ts';

interface GithubRelease {
  draft: boolean;
  published_at: string | null;
  assets: Array<{ name: string; size: number }>;
}

const tag = process.argv[2];
if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  console.error('Give the release tag, for example: npm run release-data -- v0.5.1');
  process.exit(1);
}
const version = tag.slice(1);

const response = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${tag}`, {
  headers: { accept: 'application/vnd.github+json', 'user-agent': 'legato-site-release-data' },
});
if (!response.ok) {
  console.error(`GitHub answered ${response.status} for ${tag}. A draft release isn't public yet, and neither is a tag with no release.`);
  process.exit(1);
}
const release = (await response.json()) as GithubRelease;
if (release.draft || !release.published_at) {
  console.error(`${tag} is still a draft, so its downloads have no public address yet.`);
  process.exit(1);
}

const sizes = new Map(release.assets.map((asset) => [asset.name, asset.size]));
const missing = ASSET_KEYS.filter((key) => !sizes.has(ASSET_FILES[key](version)));
if (missing.length > 0) {
  console.error(`${tag} has no ${missing.map((key) => ASSET_FILES[key](version)).join(', ')}. Wait for desktop.yml to finish, then run this again.`);
  process.exit(1);
}

const data: ReleaseData = {
  version,
  published: release.published_at.slice(0, 10),
  bytes: Object.fromEntries(ASSET_KEYS.map((key) => [key, sizes.get(ASSET_FILES[key](version))])) as Record<AssetKey, number>,
};

writeFileSync(resolve(import.meta.dirname, '../release.json'), `${JSON.stringify(data, null, 2)}\n`);
console.log(`release.json now describes ${tag}, published ${data.published}. Update the "what's new" card in index.html by hand.`);
