// The release the site offers: which version, when it came out, and how big
// each desktop download is. release.json holds the numbers, and
// `npm run release-data -- v0.5.1` rewrites it from the GitHub release, so a
// new version is one command rather than a hunt through index.html.
//
// vite.config.ts fills the pages' {{…}} tokens from this, and
// scripts/release-data.ts uses the same list to check a release has every
// file the page links to.

export const REPO = 'danielbchurchill/legato';

/** Each download the page offers, and what desktop.yml names its file. */
export const ASSET_FILES = {
  'mac-arm64': (version: string) => `legato_${version}_aarch64.dmg`,
  'mac-x64': (version: string) => `legato_${version}_x64.dmg`,
  'windows-x64': (version: string) => `legato_${version}_x64-setup.exe`,
  'linux-x64-appimage': (version: string) => `legato_${version}_amd64.AppImage`,
  'linux-x64-deb': (version: string) => `legato_${version}_amd64.deb`,
  'linux-arm64-appimage': (version: string) => `legato_${version}_aarch64.AppImage`,
  'linux-arm64-deb': (version: string) => `legato_${version}_arm64.deb`,
} as const;

export type AssetKey = keyof typeof ASSET_FILES;

export const ASSET_KEYS = Object.keys(ASSET_FILES) as AssetKey[];

export interface ReleaseData {
  /** Without the v: "0.5.0". */
  version: string;
  /** The day GitHub published it, in UTC: "2026-11-29". */
  published: string;
  bytes: Record<AssetKey, number>;
}

export function isAssetKey(key: string): key is AssetKey {
  return Object.hasOwn(ASSET_FILES, key);
}

export function assetUrl(release: ReleaseData, key: AssetKey): string {
  return `https://github.com/${REPO}/releases/download/v${release.version}/${ASSET_FILES[key](release.version)}`;
}
