import fs from 'node:fs/promises';
import path from 'node:path';

// Vercel serves static files from public/ through its CDN. The source of truth
// stays in web/ so the Docker image, the Node server and Vercel share one UI.
const root = process.cwd();
const publicDir = path.join(root, 'public');

await fs.rm(publicDir, { recursive: true, force: true });
await fs.cp(path.join(root, 'web'), publicDir, { recursive: true });

// Browser-side exports reuse the server's CSV/JSON code instead of duplicating it.
const sharedDir = path.join(publicDir, 'shared');
await fs.mkdir(path.join(sharedDir, 'lib'), { recursive: true });
await fs.copyFile(path.join(root, 'src', 'export.js'), path.join(sharedDir, 'export.js'));
await fs.copyFile(path.join(root, 'src', 'lib', 'text.js'), path.join(sharedDir, 'lib', 'text.js'));

console.log('prepared public/ for Vercel');
