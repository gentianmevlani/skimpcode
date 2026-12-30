// Loads the engine onto globalThis.GEN, in the order its own player does.
// creative-motion.ts reads this list too, to load the same files into its hidden window: one import a line.
import './core.js';
import './m3d.js';
import './stage.js';
import './layers/truchet.js';
import './layers/depth.js';
import './layers/swarm.js';
import './layers/field.js';
import './layers/contour.js';
import './layers/tree.js';
import './layers/julia.js';
import './layers/type.js';
import './layers/tunnel.js';
import './layers/reaction.js';
import './layers/harmonograph.js';
import './layers/halftone.js';
import './layers/stack.js';
import './layers/dust.js';
