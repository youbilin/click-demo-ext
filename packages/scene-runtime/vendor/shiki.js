import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import javascript from '@shikijs/langs/javascript';
import typescript from '@shikijs/langs/typescript';
import json from '@shikijs/langs/json';
import bash from '@shikijs/langs/bash';
import python from '@shikijs/langs/python';
import dark from '@shikijs/themes/github-dark';
import light from '@shikijs/themes/github-light';
let singleton;
export function getHighlighter() {
  return singleton ||= createHighlighterCore({ themes: [dark, light], langs: [javascript, typescript, json, bash, python], engine: createJavaScriptRegexEngine() });
}
