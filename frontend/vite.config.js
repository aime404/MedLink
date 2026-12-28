import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.{js,jsx}'],
    setupFiles: './src/test/setup.js',
    css: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'src/components/common/PortalWelcomeHeader.jsx',
        'src/components/common/StatCard.jsx',
        'src/components/common/SectionCard.jsx',
        'src/components/common/ClinicalAlertPanel.jsx',
        'src/components/common/LoadingSpinner.jsx',
        'src/components/common/EmptyState.jsx',
        'src/components/common/ErrorState.jsx',
        'src/layouts/AdminSidebar.jsx',
        'src/routes/ProtectedRoute.jsx',
        'src/pages/LoginPage.jsx',
        'src/pages/DoctorWorkstationPage.jsx',
        'src/pages/TriageQueuePage.jsx',
        'src/pages/AppointmentsPage.jsx',
        'src/pages/DiagnosticOrderPage.jsx',
        'src/pages/PharmacyPage.jsx',
        'src/pages/PatientPortalPage.jsx',
      ],
    },
  },
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/react-router') ||
            id.includes('node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (
            id.includes('node_modules/recharts') ||
            id.includes('node_modules/d3-') ||
            id.includes('node_modules/victory-vendor') ||
            id.includes('node_modules/decimal.js-light')
          ) {
            return 'charts-vendor';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'icons-vendor';
          }
          if (id.includes('node_modules/axios')) {
            return 'http-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
