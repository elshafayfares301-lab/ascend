import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    base: './',
    build: {
        outDir: 'dist',
        assetsInlineLimit: 100000000,
        cssCodeSplit: false,
        target: 'es2015',
        rollupOptions: {
            output: {
                format: 'iife',
                inlineDynamicImports: true,
                entryFileNames: 'app.js',
                assetFileNames: (info) => (info.name && info.name.slice(-4) === '.css' ? 'app.css' : 'assets/[name][extname]'),
            },
        },
    },
});
