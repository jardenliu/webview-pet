/** Debug: print monitor geometry, pet size, and pose. */
import { PetApp } from '../dist/index.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const app = new PetApp({});
const pet = app.createPet({
  id: 'dbg',
  name: 'dbg',
  size: 420,
  assetsDir: join(here, '..', 'examples', 'assets'),
  animations: { idle: ['待机呼吸'] },
  position: { corner: 'bottom-right', marginX: 32, marginY: 32 },
});
await app.start();

console.log('[dbg] monitors:', JSON.stringify(app.getMonitors(), null, 2));
console.log('[dbg] size:', pet.getSize(), 'pose:', pet.getPose());
setTimeout(() => {
  app.quit();
  process.exit(0);
}, 1500);
