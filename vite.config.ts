import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base './' makes the build work on any GitHub Pages subpath
// (https://<user>.github.io/<repo>/) without hardcoding the repo name.
export default defineConfig({
  base: './',
  plugins: [react()],
})
