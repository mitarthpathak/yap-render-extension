/**
 * SignEngine — framework-agnostic port of components/avatar/AvatarPlayer.tsx.
 *
 * The React component owned a Three.js scene, a bone-delta animation queue and a
 * small "loading | ready | signing" state machine. This class is the same logic
 * with the React bits removed: give it a <canvas> and callbacks, drive it with
 * enqueue()/stop()/reset(). Both the Next.js app and the browser extension can
 * import it. The animation tables (animations/Words, animations/Alphabets),
 * textToGloss and glossDictionary are reused verbatim from the app.
 */

import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/addons/loaders/GLTFLoader.js';
import * as words from './animations/words.js';
import * as alphabets from './animations/alphabets.js';
import { defaultPose } from './animations/defaultPose.js';
import { textToGloss } from './textToGloss.js';

const wordAnimations = words;
const alphabetAnimations = alphabets;

export class SignEngine {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} [options]
   * @param {'default'|'human'} [options.model]
   * @param {number} [options.speed]
   * @param {{default:string, human:string}} [options.modelUrls]
   * @param {(state:'loading'|'ready'|'signing') => void} [options.onState]
   * @param {(token:string, meta:{supported:boolean}) => void} [options.onToken]
   * @param {(word:string) => void} [options.onFingerspell]
   * @param {(tokens:string[]) => void} [options.onGloss]
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.model = options.model || 'default';
    this.speed = options.speed ?? 1;
    this.modelUrls = options.modelUrls || {
      default: '/models/ybot.glb',
      human: '/models/brunette.glb',
    };
    this.onState = options.onState || (() => {});
    this.onToken = options.onToken || (() => {});
    this.onFingerspell = options.onFingerspell || (() => {});
    this.onGloss = options.onGloss || (() => {});

    this.runtime = { animations: [], characters: [], pending: true, model: this.model, avatar: undefined };
    this._ready = false;
    this._disposed = false;
    this._pendingPhrase = null;
    this._animationFrame = 0;
    this._resizeObserver = null;

    this._buildScene();
    this._loadModel();
    this._startLoop();
  }

  _buildScene() {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(31, 1, 0.1, 1000);
    camera.position.set(0, 0.62, 3);
    // Opaque canvas: an alpha canvas composited by a Document Picture-in-Picture
    // window's separate compositor flickers to black between presents, and the
    // per-frame alpha blend isn't free. The CSS opacity slider still works on an
    // opaque canvas. No shadow map — there's no surface to catch a shadow, so it
    // only cost frame time.
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(self.devicePixelRatio || 1, 1.5));
    renderer.setClearColor(0x0e0f13, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    scene.add(new THREE.HemisphereLight('#fff9ed', '#8f9e82', 2.4));
    const keyLight = new THREE.DirectionalLight('#ffffff', 3.6);
    keyLight.position.set(3, 5, 4);
    scene.add(keyLight);
    const rimLight = new THREE.PointLight('#ef714f', 15, 8);
    rimLight.position.set(-2.8, 2, 2);
    scene.add(rimLight);

    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;

    let lastW = 0;
    let lastH = 0;
    const resize = () => {
      const host = this.canvas.parentElement || this.canvas;
      const width = host.clientWidth || this.canvas.width || 1;
      const height = host.clientHeight || this.canvas.height || 1;
      if (!width || !height) return;
      if (width === lastW && height === lastH) return; // no-op: avoid a needless drawing-buffer realloc (flickers)
      lastW = width;
      lastH = height;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    this._resize = resize;
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(resize);
      this._resizeObserver.observe(this.canvas.parentElement || this.canvas);
    }
    resize();
  }

  _loadModel() {
    const runtime = this.runtime;
    runtime.animations = [];
    runtime.characters = [];
    runtime.pending = true;
    runtime.avatar = undefined;
    runtime.model = this.model;
    this._ready = false;
    this.onState('loading');

    const loader = new GLTFLoader();
    const modelPath = this.model === 'human' ? this.modelUrls.human : this.modelUrls.default;
    loader.load(
      modelPath,
      (gltf) => {
        if (this._disposed) return;
        const avatar = gltf.scene;
        avatar.traverse((child) => { child.frustumCulled = false; });
        runtime.avatar = avatar;
        avatar.position.y = -0.85;
        this.scene.add(avatar);
        captureRestQuaternions(avatar, this.model);
        resetAvatar(runtime, this.model);
        this._ready = true;
        const queued = this._pendingPhrase;
        if (queued) {
          this._pendingPhrase = null;
          this._enqueue(queued.text, queued.append);
          this.onState('signing');
        } else {
          this.onState('ready');
        }
      },
      undefined,
      () => this.onState('ready'),
    );
  }

  _startLoop() {
    let nextFrameAt = 0;
    let wasSigning = false;
    let lastNow = 0;
    const scratchEuler = new THREE.Euler();
    const scratchQuat = new THREE.Quaternion();
    const animate = (now) => {
      this._animationFrame = requestAnimationFrame(animate);
      // Frame-rate independent: a PiP window can throttle rAF well below 60 fps,
      // and a per-frame step would then play every gesture in slow motion.
      const dt = lastNow ? Math.min(now - lastNow, 100) : 16.7;
      lastNow = now;
      const runtime = this.runtime;
      const queue = runtime.animations;
      if (runtime.avatar && queue.length && now >= nextFrameAt) {
        wasSigning = true;
        const frame = queue[0];
        const step = 0.028 * this.speed * (dt / 16.7);
        for (let index = 0; index < frame.length; ) {
          const [boneName, , axis, target, direction] = frame[index];
          const bone = getAvatarBone(runtime.avatar, boneName);
          if (!bone) {
            frame.splice(index, 1);
            continue;
          }
          const userData = bone.userData;
          const delta = userData.delta ?? (userData.delta = { x: 0, y: 0, z: 0 });
          const [resolvedTarget, resolvedDirection] = resolveInstructionForModel(boneName, axis, target, direction, this.model);
          const value = delta[axis];
          const inProgress = resolvedDirection === '+' ? value < resolvedTarget : value > resolvedTarget;
          if (inProgress) {
            delta[axis] = resolvedDirection === '+' ? Math.min(value + step, resolvedTarget) : Math.max(value - step, resolvedTarget);
            scratchQuat.setFromEuler(scratchEuler.set(delta.x, delta.y, delta.z));
            const gestureRest = userData.gestureRestQuaternion || userData.restQuaternion;
            if (gestureRest) bone.quaternion.copy(gestureRest).multiply(scratchQuat);
            else bone.quaternion.copy(scratchQuat);
            index += 1;
          } else {
            frame.splice(index, 1);
          }
        }
        if (!frame.length) {
          queue.shift();
          nextFrameAt = now + 240 / this.speed;
        }
      }
      if (wasSigning && !queue.length) {
        wasSigning = false;
        this.onState('ready');
      }
      this.renderer.render(this.scene, this.camera);
    };
    this._animationFrame = requestAnimationFrame(animate);
  }

  /** Port of AvatarPlayer's enqueuePhrase: text -> gloss -> word / fingerspell. */
  _enqueue(input, append = false) {
    const runtime = this.runtime;
    // Live mode appends; if the backlog is already long the avatar is way behind
    // the speaker, so drop it and start from the newest phrase — being current
    // beats being complete.
    if (!append || runtime.animations.length > 48) runtime.animations = [];
    const { tokens } = textToGloss(input);
    this.onGloss(tokens);
    for (const token of tokens) {
      const word = token.toUpperCase();
      const wordAnimation = wordAnimations[word];
      if (wordAnimation) {
        this.onToken(token, { supported: true });
        wordAnimation(runtime);
        continue;
      }
      this.onToken(token, { supported: false });
      this.onFingerspell(token);
      for (const letter of word) alphabetAnimations[letter]?.(runtime);
    }
  }

  enqueue(text, { append = false } = {}) {
    if (!text || !text.trim()) return;
    if (!this._ready) {
      this._pendingPhrase = { text, append };
      this.onState('loading');
      return;
    }
    this._enqueue(text, append);
    this.onState('signing');
  }

  stop() {
    this._pendingPhrase = null;
    this.runtime.animations = [];
    this.onState('ready');
  }

  reset() {
    this._pendingPhrase = null;
    if (this._ready) resetAvatar(this.runtime, this.model);
    this.onState('ready');
  }

  setSpeed(speed) {
    this.speed = speed;
  }

  setModel(model) {
    if (model === this.model) return;
    this.model = model;
    if (this.runtime.avatar) {
      this.scene.remove(this.runtime.avatar);
      this.runtime.avatar = undefined;
    }
    this._loadModel();
  }

  resize() {
    this._resize?.();
  }

  dispose() {
    this._disposed = true;
    this._ready = false;
    cancelAnimationFrame(this._animationFrame);
    this._resizeObserver?.disconnect();
    this.renderer?.dispose();
  }
}

// --- helpers copied from AvatarPlayer.tsx (types stripped) -------------------

function getAvatarBone(avatar, boneName) {
  // The per-frame loop resolves the same handful of bones every tick; without a
  // cache each call walks the whole scene graph (getObjectByName + a traverse
  // fallback), which is the bulk of the CPU cost while signing.
  const cache = avatar.userData.boneCache || (avatar.userData.boneCache = new Map());
  if (cache.has(boneName)) return cache.get(boneName);

  const compact = boneName.replace(/^mixamorig:?/, '');
  const candidates = [boneName, `mixamorig:${compact}`, compact];
  let resolved;
  for (const candidate of candidates) {
    resolved = avatar.getObjectByName(candidate);
    if (resolved) break;
  }
  if (!resolved) {
    avatar.traverse((child) => {
      if (resolved || child.type !== 'Bone') return;
      const normalized = child.name.split('|').pop()?.replace(/^mixamorig:?/, '');
      if (normalized === compact) resolved = child;
    });
  }
  cache.set(boneName, resolved);
  return resolved || undefined;
}

function captureRestQuaternions(avatar, model) {
  avatar.traverse((child) => {
    if (child.type !== 'Bone') return;
    const userData = child.userData;
    userData.restQuaternion = child.quaternion.clone();
    const compactName = child.name.replace(/^mixamorig:?/, '');
    const isHumanWrist = model === 'human' && (compactName === 'LeftHand' || compactName === 'RightHand');
    if (isHumanWrist) {
      const inwardTilt = compactName === 'LeftHand' ? Math.PI / 2 : -Math.PI / 2;
      const wristCorrection = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.14, 0, inwardTilt));
      userData.gestureRestQuaternion = userData.restQuaternion.clone().multiply(wristCorrection);
    } else {
      userData.gestureRestQuaternion = userData.restQuaternion.clone();
    }
    userData.restPosition = child.position.clone();
    userData.restScale = child.scale.clone();
  });
}

function resetAvatar(runtime, model) {
  const avatar = runtime.avatar;
  if (!avatar) return;

  runtime.animations = [];
  runtime.characters = [];
  avatar.traverse((child) => {
    if (child.type !== 'Bone') return;
    const userData = child.userData;
    if (userData.gestureRestQuaternion) child.quaternion.copy(userData.gestureRestQuaternion);
    if (userData.restPosition) child.position.copy(userData.restPosition);
    if (userData.restScale) child.scale.copy(userData.restScale);
    userData.delta = { x: 0, y: 0, z: 0 };
  });

  defaultPose(runtime);
  for (const frame of runtime.animations) {
    for (const [boneName, , axis, target, direction] of frame) {
      const bone = getAvatarBone(avatar, boneName);
      if (!bone) continue;
      const userData = bone.userData;
      const delta = userData.delta ?? (userData.delta = { x: 0, y: 0, z: 0 });
      const [resolvedTarget] = resolveInstructionForModel(boneName, axis, target, direction, model);
      delta[axis] = resolvedTarget;
      const deltaQuaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(delta.x, delta.y, delta.z));
      const gestureRest = userData.gestureRestQuaternion || userData.restQuaternion;
      bone.quaternion.copy(gestureRest ? gestureRest.clone().multiply(deltaQuaternion) : deltaQuaternion);
    }
  }
  runtime.animations = [];
  runtime.characters = [];
}

function resolveInstructionForModel(boneName, axis, target, direction, model) {
  if (model !== 'human') return [target, direction];
  const isHumanUpperArm = axis === 'z' && /(?:LeftArm|RightArm)$/.test(boneName);
  const isHumanForearm = axis === 'x' && /(?:LeftForeArm|RightForeArm)$/.test(boneName);
  const needsMirror = isHumanUpperArm || isHumanForearm;
  return needsMirror ? [-target, direction === '+' ? '-' : '+'] : [target, direction];
}
