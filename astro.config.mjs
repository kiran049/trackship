// @ts-check
import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';
import tailwindcss from '@tailwindcss/vite';
import { liveFeed } from './server/dev.ts';

export default defineConfig({
  integrations: [preact(), liveFeed()],
  vite: { plugins: [tailwindcss()] },
});
