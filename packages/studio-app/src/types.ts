export type SceneType = 'capture-step' | 'code-scene' | 'video-clip';
export interface InputPayload { typedText: string; masked: boolean; charDelayMs: number; renderMode: 'style-typewriter' | 'micro-clip'; edited?: boolean; microFrames?: { src: string; timeMs: number }[]; [key: string]: any }
export type TransitionType = 'cut' | 'crossfade' | 'zoom-push' | 'slide-wipe' | 'glow-dissolve' | 'zoom-through' | 'iris' | 'whip-pan' | 'slats' | 'grid' | 'push' | 'ink-wipe' | 'glitch-cut';
export type TransitionSfxType = 'auto' | 'none' | 'soft-whoosh' | 'subtle-pop' | 'swell' | 'bloom' | 'glide' | 'harp' | 'hatRoll' | 'glitch' | 'impact' | 'softImpact';
export type GroundVariant = 'auto' | 'primary' | 'alt' | 'contrast' | 'accent';
export type EnergyLevel = 'intro' | 'lead' | 'deep-dive' | 'climax' | 'outro';
export interface SceneTransition { type: TransitionType; durationMs?: number; easing?: 'smooth' | 'spring' | 'linear'; sfx?: TransitionSfxType; direction?: 'left' | 'right' | 'up' | 'down' }
export interface BrandOverride { enabled: boolean; accent?: string; secondaryAccent?: string; primary?: string; surface?: string; logoSrc?: string; brandName?: string; watermarkCorner?: string }
export interface ScoreConfig { enabled: boolean; preset?: string; key?: string; bpm?: number; intensity?: number; seed?: number; chapterArc?: boolean; transitionSfxMode?: 'musical-restrained' | 'musical-full' | 'legacy' | 'none'; maxImpacts?: number; baseVolume?: number; duckingDb?: number }
export interface StyleSkill { id: string; name: string; tagline?: string; source?: 'builtin' | 'user'; bestFor?: string[]; grounds: Record<string, { bg: string; surface: string; ink: string; muted: string; accent: string; line: string }>; music?: { key?: string; bpm?: number; mood?: string }; [key: string]: any }
export interface VisualScene { id: string; type: SceneType; durationMs: number; holdMs?: number | null; startMs?: number; label?: string; kind?: string;
  entry?: string; src?: string; skillId?: string; props?: Record<string, any>; theme?: string; input?: InputPayload | null; transition?: SceneTransition | null;
  groundVariant?: GroundVariant; energyLevel?: EnergyLevel; chapterId?: string; chapterTitle?: string; audioLeadMs?: number; audioTailMs?: number;
  frame?: { before?: string; after?: string; viewport?: { width: number; height: number } }; target?: any; nRect?: any; regions?: any[]; [key: string]: any }
export interface CameraBlock { id: string; source: 'auto' | 'manual'; startMs: number; endMs: number; keyframes: { timeMs: number; fx: number; fy: number; scale: number; easing?: string }[]; [key: string]: any }
export interface MediaTrack { id: string; src: string; sceneId?: string; blockId?: string; startMs?: number; endMs?: number; durationMs?: number; trimStartMs?: number; offsetMs?: number;
  volume?: number; baseVolume?: number; duckingDb?: number; mask?: string; layout?: any; cues?: { id: string; atMs: number; wordIndex?: number; word?: string }[]; [key: string]: any }
export interface CaptionCue { id: string; startMs: number; endMs: number; text: string; words: { word: string; startMs: number; endMs: number; emphasis?: boolean }[]; sceneId?: string; voiceoverId?: string }
export interface ScriptBlock { id: string; sceneId: string; text: string; cueNote?: string; voiceoverId?: string; dubbingStatus?: string; takeId?: string; takes?: any[]; resolvedCues?: { id: string; atMs: number; wordIndex?: number; word?: string }[] }
export interface StoryBrief { topic?: string; audience?: 'general-public' | 'tech-curious' | 'engineer'; tone?: string; maxOnScreenChars?: number; jargonPolicy?: string; artDirection?: string; analogyMap?: { term: string; analogy: string; showTermOnScreen?: boolean }[]; facts?: { claim: string; source?: string; schematic?: boolean }[] }
export interface Project { id: string; projectId: string; revision: number; updatedBy: string; updatedAt: number; title: string; description: string;
  brief?: StoryBrief;
  canvas: { width: number; height: number; fps: number; aspectRatio: string; theme: string; brandOverride?: BrandOverride }; director: any;
  tracks: { visual: VisualScene[]; camera: CameraBlock[]; webcam: MediaTrack[]; captions: CaptionCue[]; audio: { voiceovers: MediaTrack[]; bgm: MediaTrack[]; sfx: MediaTrack[]; score?: ScoreConfig } };
  script: { blocks: ScriptBlock[]; teleprompter: any; gapBetweenBlocksMs: number; pacingMode: string }; steps: VisualScene[]; coverRef?: string; [key: string]: any }
export interface ProjectRow { projectId: string; title: string; projectPath: string; revision: number; updatedAt: number; durationMs: number; sceneCount: number }
export interface VisualSkill { id: string; name: string; description: string; durationMs: number; source?: 'builtin' | 'user'; category?: string; tags?: string[]; cuesHint?: string[]; propsSchema: { properties: Record<string, any>; required?: string[] }; [key: string]: any }
export interface BgmTrack { id: string; name: string; source: 'builtin' | 'user'; durationMs: number; mood?: string; bpm?: number | null; beatOffsetMs?: number; path?: string; fileName?: string }
export type Selection = { track: 'visual' | 'camera' | 'webcam' | 'captions' | 'voiceovers' | 'bgm'; id: string } | null;
export interface BridgeEvent { type: string; projectId?: string; revision?: number; updatedBy?: string; tool?: string; jobId?: string; mode?: string; blockId?: string; [key: string]: any }
export interface RenderJob { id: string; projectId: string; kind: string; status: 'queued' | 'running' | 'complete' | 'failed' | 'cancelled'; progress?: any; result?: any; error?: string }
export interface Runtime { port: number; token: string; workspaceDir?: string; instanceId?: string }
declare global { interface Window { __TAURI__?: { core: { invoke<T = any>(command: string, args?: Record<string, any>): Promise<T> }; event: { listen(name: string, handler: (event: any) => void): Promise<() => void> } } } }
