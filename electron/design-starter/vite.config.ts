import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { skimpSourceLocPlugin } from './vite-plugin-source-loc';

export default defineConfig({
  plugins: [skimpSourceLocPlugin(), tailwindcss(), react()],
  resolve: { alias: { '@': '/src' } },
});
