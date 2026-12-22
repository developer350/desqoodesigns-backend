export interface AuthContext {
  userId: string;
  email?: string;
  role?: string;
  accessToken: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}
