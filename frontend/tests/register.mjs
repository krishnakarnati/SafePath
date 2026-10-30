// Match Vite's extensionless TypeScript imports in Node's native test runner.
import { registerHooks } from 'node:module'

// Tests never sign in to a developer's real Supabase project from .env.local (process env wins over
// .env files in Vite). A live client would also keep the test process running.
process.env.VITE_SUPABASE_URL = ''
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = ''

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.')) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  },
})
