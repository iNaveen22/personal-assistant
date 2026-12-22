import { serve } from '@hono/node-server';
import app from './app.js';
const port = Number(process.env.PORT) || 3000;
const hostname = '0.0.0.0';
serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`Server is running on http://${info.address}:${info.port}`);
});
