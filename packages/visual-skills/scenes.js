/**
 * ClickVideo v4 Visual Skills Dispatcher (Backward-Compatible Thin Layer).
 * Delegates all 20 built-in preset skills to their independent modular `scenes/<id>/scene.js`.
 */

import { createScene as heroTitle } from './scenes/hero-title/scene.js';
import { createScene as rankingBoard } from './scenes/ranking-board/scene.js';
import { createScene as githubRepoShowcase } from './scenes/github-repo-showcase/scene.js';
import { createScene as codeMagicMove } from './scenes/code-magic-move/scene.js';
import { createScene as terminalReplay } from './scenes/terminal-replay/scene.js';
import { createScene as metricCounter } from './scenes/metric-counter/scene.js';
import { createScene as device3dStage } from './scenes/device-3d-stage/scene.js';
import { createScene as splitCompare } from './scenes/split-compare/scene.js';
import { createScene as newsEditorial } from './scenes/news-editorial/scene.js';
import { createScene as outroCta } from './scenes/outro-cta/scene.js';
import { createScene as bentoFeatureGrid } from './scenes/bento-feature-grid/scene.js';
import { createScene as flowArchitecture } from './scenes/flow-architecture/scene.js';
import { createScene as problemSolutionSplit } from './scenes/problem-solution-split/scene.js';
import { createScene as kineticQuoteCard } from './scenes/kinetic-quote-card/scene.js';
import { createScene as productSpotlightCard } from './scenes/product-spotlight-card/scene.js';
import { createScene as chapterDivider } from './scenes/chapter-divider/scene.js';
import { createScene as chartStory } from './scenes/chart-story/scene.js';
import { createScene as timelineRoadmap } from './scenes/timeline-roadmap/scene.js';
import { createScene as kineticHeadlineReel } from './scenes/kinetic-headline-reel/scene.js';
import { createScene as uiCalloutTour } from './scenes/ui-callout-tour/scene.js';

const REGISTRY = {
  'hero-title': heroTitle,
  'ranking-board': rankingBoard,
  'github-repo-showcase': githubRepoShowcase,
  'code-magic-move': codeMagicMove,
  'terminal-replay': terminalReplay,
  'metric-counter': metricCounter,
  'device-3d-stage': device3dStage,
  'split-compare': splitCompare,
  'news-editorial': newsEditorial,
  'outro-cta': outroCta,
  'bento-feature-grid': bentoFeatureGrid,
  'flow-architecture': flowArchitecture,
  'problem-solution-split': problemSolutionSplit,
  'kinetic-quote-card': kineticQuoteCard,
  'product-spotlight-card': productSpotlightCard,
  'chapter-divider': chapterDivider,
  'chart-story': chartStory,
  'timeline-roadmap': timelineRoadmap,
  'kinetic-headline-reel': kineticHeadlineReel,
  'ui-callout-tour': uiCalloutTour,
};

export const BUILTIN_SCENE_IDS = Object.freeze(Object.keys(REGISTRY));

export function createPresetScene(kind) {
  const factory = REGISTRY[kind];
  if (!factory) throw new Error(`Unknown visual skill: ${kind}`);
  return factory();
}
