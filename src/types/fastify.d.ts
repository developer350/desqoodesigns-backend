import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.js';

export interface AuthContext {
  userId: string;
  email?: string;
  role?: string;
  accessToken: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
    supabase?: SupabaseClient<Database>;
  }
}
