import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base works on any static host.
// envPrefix: only public client vars are exposed. NEXT_PUBLIC_ is what the Vercel Supabase
// integration creates; secrets like SUPABASE_SERVICE_ROLE_KEY have no prefix and stay server side.
export default defineConfig({
  base: './',
  envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
          supabase: ['@supabase/supabase-js'],
        },
      },
    },
  },
});
