import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { ASSET_FILES, assetUrl, isAssetKey, type ReleaseData } from './release-assets.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// The pages name the current release through {{…}} tokens, filled here from
// release.json, so the version, its date and every download link change in
// one place:
//
//   {{version}}      0.5.0
//   {{date}}         29 November
//   {{date-short}}   29 nov 2026
//   {{url:KEY}}      the download's address on the GitHub release
//   {{file:KEY}}     its file name
//   {{size:KEY}}     its size, as "75 mb"
//
// KEY is one of release-assets.ts's. A token this doesn't know stops the
// build, so a typo can't reach the page as literal braces.
function releaseTokens(): Plugin {
  const read = () => JSON.parse(readFileSync(resolve(import.meta.dirname, 'release.json'), 'utf8')) as ReleaseData;

  return {
    name: 'legato-release-tokens',
    transformIndexHtml: {
      order: 'pre',
      handler(html, context) {
        // Read per page, so the dev server picks up an edited release.json.
        const release = read();
        const [year, month, day] = release.published.split('-').map(Number);
        const plain: Record<string, string> = {
          version: release.version,
          date: `${day} ${MONTHS[month - 1]}`,
          'date-short': `${day} ${MONTHS[month - 1].slice(0, 3).toLowerCase()} ${year}`,
        };

        return html.replace(/\{\{([a-z-]+)(?::([a-z0-9-]+))?\}\}/g, (token, name: string, key: string | undefined) => {
          if (key === undefined && Object.hasOwn(plain, name)) return plain[name];
          if (key !== undefined && isAssetKey(key)) {
            if (name === 'url') return assetUrl(release, key);
            if (name === 'file') return ASSET_FILES[key](release.version);
            if (name === 'size') return `${Math.round(release.bytes[key] / 1e6)} mb`;
          }
          throw new Error(`${context.filename}: unknown release token ${token}. vite.config.ts lists the ones there are.`);
        });
      },
    },
  };
}

// One entry per page. Vite only builds index.html unless told otherwise,
// and Cloudflare Pages serves dist/privacy.html at /privacy, so each other
// page is just another HTML entry sharing the same stylesheet.
export default defineConfig({
  plugins: [releaseTokens()],
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        testing: resolve(import.meta.dirname, 'testing.html'),
        privacy: resolve(import.meta.dirname, 'privacy.html'),
        terms: resolve(import.meta.dirname, 'terms.html'),
      },
    },
  },
});
