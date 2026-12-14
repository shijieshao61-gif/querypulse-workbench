// Cross-platform production entry: set NODE_ENV before loading the server module.
process.env.NODE_ENV = 'production';
await import('../server.ts');
