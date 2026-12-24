// Imported first by main.tsx so the prototypes are hardened before any
// other module (React, three, Monaco) evaluates. Replaces Tauri's
// `freezePrototype`, whose plain freeze broke Monaco (see hardening.ts).
import { harden_prototypes } from './hardening';

harden_prototypes();
